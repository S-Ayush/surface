/**
 * The operation executor (SPEC-003 §6): every state change and every query from the web
 * client, the HTTP API and MCP runs through `execute()` (CLAUDE.md rule 1).
 *
 *  1–2  look up the operation (internal ones only for users outside production, `systemOnly`
 *       ones only for the system actor)
 *  3    API-key scope (session-only, permissions, allowDestructive; before the input is read) → FORBIDDEN
 *  4    rate limit                            → RATE_LIMITED
 *  5    validate input                        → INVALID_INPUT
 *  6    BEGIN (read-only for queries); claim a `clientMutationId` or replay its result
 *  7    resolve references                    → NOT_FOUND | INVALID_INPUT
 *  8    permission                            → FORBIDDEN
 *  9    handler
 *  10   checks (automations, invariants), then output validation
 *  11   repo flush + outbox (mutations)
 *  12   COMMIT (retrying serialization failures and deadlocks, E5)
 *  13   result, projected to `fields` (§7.2)
 *  14   log + metrics
 *
 * Sync clients (`executeSynced`, SPEC-002 §4.4) run the same steps in one read-write transaction
 * that first locks their `client_mutations` row: a seq already processed replays its stored
 * result, and a rejected mutation rolls back to a savepoint and is recorded as rejected, so the
 * client's queue moves on.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { canNotify, type Actor } from '@surface/domain';
import {
  mutationIssueSchema,
  type MutationIssue,
  type MutationResult,
} from '@surface/sync-protocol';
import {
  evaluatePermission,
  shapeOutput,
  type AnyOperation,
  type OperationRegistry,
} from '@surface/operations';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import type { Logger } from 'pino';
import type { Registry } from 'prom-client';
import type { z } from 'zod';
import { deleteUserSessions } from '../auth/store.js';
import type { Pool } from '../db/pool.js';
import { eventOutbox } from '../db/schema/index.js';
import { uuidv7 } from '../db/uuidv7.js';
import { queryHelpers, type DomainEvent, type Handler, type HandlerContext } from './context.js';
import {
  createOnlyProblem,
  createOnlyView,
  ErrorStage,
  errorFor,
  fieldsProblemFor,
} from './create-only.js';
import {
  INTERNAL_MESSAGE,
  RespaceNeeded,
  SurfaceError,
  type ErrorIssue,
  type OperationError,
} from './errors.js';
import {
  accessToRecord,
  checkClientMutationId,
  checkReplayable,
  claim,
  idempotencyOwner,
  record,
  replayAccess,
  storedOutput,
} from './idempotency.js';
import {
  accessChangedAnswer,
  decideRepeat,
  inputHashOf,
  inputReusedError,
  type AccessChangedAnswer,
} from './idempotency-rules.js';
import { keyScopeProblem, narrowToKeyTeams, refOutsideKeyTeams } from './key-scope.js';
import { loggableError } from './log-error.js';
import { attachSkipped, restoreSkipped } from './skipped.js';
import {
  skipsAfterHandler,
  createSkipChannel,
  wellFormedText,
  withIssueRefs,
  type SkipEntry,
} from './skips.js';
import { audit, type AuditLine } from '../auth/audit.js';
import {
  entryOfLine,
  insertAuditEntries,
  withContentTeams,
  operationEntries,
  poolAuditWriter,
  sourceOfActor,
  type AuditEntry,
  type AuditWriter,
} from '../audit/store.js';
import { cryptoJitter } from '../issues/numbering.js';
import {
  noMetrics,
  noRetryMetrics,
  noSyncMetrics,
  operationMetrics,
  retryMetrics,
  syncMetrics,
  type OperationMetrics,
  type RetryCause,
  type RetryMetrics,
  type SyncMetrics,
} from './metrics.js';
import { unlimited, type RateDecision, type RateLimiter } from './rate-limit.js';
import {
  elementGroup,
  refNotFound,
  refPlan,
  resolveElementRefs,
  resolveRefs,
  scopeTeamOf,
  valueAt,
} from './refs/resolve.js';
import { explainMovedIssue } from '../handlers/issues/moved-ref.js';
import {
  claimSeq,
  FOREIGN_CLIENT_MESSAGE,
  recordResult,
  visibleHead,
} from '../sync/client-mutations.js';
import { memberGroups } from '../sync/groups.js';
import { serverSyncRegistry } from '../sync/registry.js';
import { syncRepo, type RepoFactory, type RowChange, type TransactionRepo } from '../sync/repo.js';
import { nearestNames } from './suggest.js';
import { inTransaction, isRetryable, jitterBackoff, postgresCode } from './transaction.js';
import type { BlobStore } from '../files/blob-store.js';
import { NO_EMAIL, type EmailOutbox } from '../jobs/email.js';
import { NO_AUTOMATIONS, type AutomationOutbox } from '../jobs/automation-queue.js';
import { NO_NOTIFICATIONS, type NotificationOutbox } from '../jobs/notification-queue.js';
import { NO_PREVIEWS, type PreviewOutbox } from '../jobs/preview-queue.js';
import { handlerLinks } from '../mail/link-tokens.js';
import { pgFileTx } from '../files/bytes.js';
import type { AttemptStore } from '../auth/attempts.js';
import type { SystemService } from '../handlers/system/service.js';

const NO_ATTEMPT_STORE: AttemptStore = {
  reserve: () => Promise.reject(new Error('ctx.attempts needs the executor’s attempts store')),
  succeeded: () => Promise.reject(new Error('ctx.attempts needs the executor’s attempts store')),
};

const noSystemService = () => Promise.reject(new Error('ctx.system needs the executor’s system'));
const NO_SYSTEM_SERVICE: SystemService = {
  on: () => ({
    read: noSystemService,
    emailConfigured: false,
    recipient: noSystemService,
    countTestEmail: noSystemService,
  }),
};

/** Step 10: automations and invariant checks, run after the handler inside the transaction. */
export type PostHandlerCheck = (state: {
  readonly op: AnyOperation;
  readonly actor: Actor;
  readonly tx: NodePgDatabase;
  readonly repo: TransactionRepo;
  readonly changes: readonly RowChange[];
  readonly events: readonly DomainEvent[];
}) => Promise<void>;

export interface ExecutorDeps {
  readonly pool: Pool;
  readonly registry: OperationRegistry;
  readonly handlers: readonly Handler[];
  readonly log: Logger;
  /** Internal operations are callable (by user actors) only when this is true: dev and test. */
  readonly allowInternal: boolean;
  readonly metrics?: Registry;
  readonly rateLimiter?: RateLimiter;
  readonly repoFactory?: RepoFactory;
  readonly checks?: readonly PostHandlerCheck[];
  /** Extra attempts after a serialization failure or deadlock (E5). Default 3. */
  readonly retries?: number;
  readonly backoff?: (attempt: number) => number;
  readonly clock?: () => Date;
  /** Where `ctx.enqueueEmail` queues email. Default: no SMTP, nothing is queued. */
  readonly email?: EmailOutbox;
  /** Where `ctx.enqueuePreview` queues previews (SPEC-014 §4.4). Default: nothing is queued. */
  readonly previews?: PreviewOutbox;
  /** Where `ctx.enqueueIssueAutomation` queues (SPEC-030 §4.3). Default: nothing is queued. */
  readonly automations?: AutomationOutbox;
  /** Where step 11 queues the events that can notify (SPEC-040 §5.2). Default: nothing. */
  readonly notifications?: NotificationOutbox;
  /**
   * The uploads volume, for `ctx.blobs` (SPEC-014 §4.3's copy). Without it, a handler that
   * checks bytes fails (`INTERNAL`).
   */
  readonly blobs?: Pick<BlobStore, 'stat'>;
  /**
   * Closes the sockets of sessions an operation ended, on every replica (`sessionCloser`).
   * Called only after the commit that deleted them.
   */
  readonly closeSessions?: (sessionIds: readonly string[]) => void;
  /**
   * The models this server's sync connections receive (`SyncRegistry.models`), for confirming a
   * synced mutation that changed nothing (`visibleHead`). Default: the production models.
   */
  readonly syncedModels?: readonly string[];
  /**
   * `SURFACE_URL`, for the links handlers issue (`ctx.links`) and absolute URLs in outputs
   * (`ctx.publicUrl`). Without it, a handler that needs one fails.
   */
  readonly publicUrl?: string;
  /** `MCP_ENABLED`, for `ctx.mcpAvailable`. Default: false. */
  readonly mcpAvailable?: boolean;
  /** For `ctx.system` (`system.*`). Without it, using it fails. */
  readonly system?: SystemService;
  /** The sign-in lockout's store, for `ctx.attempts`. Without it, using it fails. */
  readonly attempts?: AttemptStore;
  /**
   * The groups a client's open sockets receive on this replica (`SyncHub.connectionGroups`): home
   * groups plus the teams it follows (SPEC-011 §5.7). A no-op mutation is confirmed at the newest
   * row in them. Without a socket here, the groups of a socket that names no `teams` (the user's
   * member teams, `memberGroups`).
   */
  readonly connectionGroups?: (userId: string, clientId: string) => readonly string[] | undefined;
  /**
   * The manual order's key limit (SPEC-020 §4.3 item 6): 128 unless a test injects a smaller one.
   * Not configuration: no environment variable.
   */
  readonly orderKeyMaxLength?: number;
  /** `ctx.order.jitter()`. Default: `jitterFrom` of a `crypto` random integer. */
  readonly orderJitter?: () => string;
  /** `ctx.order.random(bound)`, an integer in `[0, bound)`. Default: `crypto.randomInt`. */
  readonly orderRandom?: (bound: number) => number;
  /**
   * Inserts an operation's audit entries in its transaction (SPEC-071 §4.4). Tests pass a fake.
   */
  readonly writeAudit?: (tx: NodePgDatabase, entries: readonly AuditEntry[]) => Promise<void>;
  /** Stores refusals and query entries, outside the operation’s transaction. Default: the pool. */
  readonly writeAlone?: AuditWriter;
}

interface TransactionOutcome {
  readonly result: unknown;
  readonly lastSyncId: number | undefined;
  readonly replayed?: true;
  /** A replay whose stored result must not be shown (SPEC-061 §4.7). `result` is empty. */
  readonly accessChanged?: true;
  /** When the sync lock was taken, if it was: it is held until the commit. */
  readonly lockedAt?: number;
  /** Sessions the handler ended, whose sockets close once this commits. */
  readonly endedSessions?: readonly string[];
  /** Audit lines the handler recorded, written once this commits. */
  readonly audits?: readonly AuditLine[];
}

/** Where a sync client's mutation comes from (SPEC-002 §4.4); `seq` is per `clientId`. */
export interface SyncOrigin {
  readonly clientId: string;
  readonly seq: number;
  /** The client's address, for the audit log. */
  readonly ip?: string;
  /** As the mutation says it (SPEC-041 §4.5). */
  readonly docVersion?: number | undefined;
}

export type SyncedOutcome =
  /** The mutation's result, also when it was rejected; `replayed` when it was stored before. */
  | { readonly kind: 'result'; readonly result: MutationResult; readonly replayed?: true }
  /** The seq is past the last one processed plus one: the client resends from `lastSeq + 1`. */
  | { readonly kind: 'gap'; readonly lastSeq: number }
  /** Nothing was recorded, and the request fails as a whole (rate limit, a foreign client, a fault). */
  | { readonly kind: 'refused'; readonly error: OperationError };

export interface ExecuteOptions {
  /** Ties the result, the log line and any error together; the HTTP request id when there is one. */
  readonly correlationId?: string;
  /** Dot-paths that project the result (SPEC-003 §7.2); checked before any work is done. */
  readonly fields?: readonly string[];
  /**
   * API and MCP mutations: a repeat within 24 h returns the stored result without running
   * again (SPEC-003 §9, AC-8). Ignored for queries and for actors without a user.
   */
  readonly clientMutationId?: string;
  /** The client's address, for the audit log (SPEC-071 §4.4). Jobs have none. */
  readonly ip?: string;
  /** The `DOC_SCHEMA_VERSION` a signed-in app sent with the request (SPEC-041 §4.5). */
  readonly clientDocVersion?: number | undefined;
}

export type ExecuteResult =
  | {
      readonly ok: true;
      readonly result: unknown;
      readonly lastSyncId?: number;
      /** E8: a deprecated operation still runs and says what replaces it. */
      readonly deprecation?: { readonly replacedBy: string };
      /** The stored result of an earlier call with the same `clientMutationId`. */
      readonly replayed?: true;
      readonly resultOmitted?: never;
    }
  /** A replay after the caller's access has shrunk: nothing of the stored result. */
  | AccessChangedAnswer
  | { readonly ok: false; readonly error: OperationError };

export interface Executor {
  /**
   * Operations the actor may call: internal ones only where allowed, never `systemOnly` ones,
   * and only what an API key's scope permits (`GET /api/ops`, SPEC-003 §9).
   */
  operations(actor: Actor): AnyOperation[];
  /**
   * Takes one call from the actor's query limit without running an operation (SPEC-061 §4.4):
   * `search_operations` counts against the same limit as a query. MCP code never uses the limiter
   * directly. Session users and the system actor are never limited (SPEC-003 §9).
   */
  takeQuery(actor: Actor): RateDecision;
  execute(
    opName: string,
    rawInput: unknown,
    actor: Actor,
    options?: ExecuteOptions,
  ): Promise<ExecuteResult>;
  /**
   * One mutation from a sync client, exactly once per `(clientId, seq)` (SPEC-002 §4.4). Rejected
   * mutations are recorded as such and returned as results, not as `refused`.
   */
  executeSynced(
    opName: string,
    rawInput: unknown,
    actor: Actor,
    origin: SyncOrigin,
    options?: Pick<ExecuteOptions, 'correlationId'>,
  ): Promise<SyncedOutcome>;
}

/** Steps 3–5 passed: what the transaction runs. */
/** What `logFields` reads once a call has ended: set as the call gets that far. */
export interface LogSeen {
  parsed?: { readonly input: unknown };
  output?: unknown;
}

const LOG_FIELD_KEYS = ['queryLength', 'resultCount'] as const;

/** The definition's log fields, or undefined. A hook that throws is reported without its error. */
export function logFieldsOf(
  def: AnyOperation | undefined,
  seen: LogSeen,
  ok: boolean,
  log: Logger,
): Record<string, number | boolean> | undefined {
  if (def?.logFields === undefined || seen.parsed === undefined) return undefined;
  try {
    const answered: object = def.logFields(seen.parsed.input, ok ? seen.output : undefined);
    const fields: Record<string, number | boolean> = {};
    for (const key of LOG_FIELD_KEYS) {
      const value: unknown = Reflect.get(answered, key);
      if (typeof value === 'number' || typeof value === 'boolean') fields[key] = value;
    }
    return fields;
  } catch {
    // Not the error itself: it could hold input.
    log.warn({ op: def.name }, 'logFields failed');
    return undefined;
  }
}

interface Prepared {
  readonly input: unknown;
  readonly handler: Handler;
  readonly viewer: Actor;
}

/** Where a call came from, and where its refusals wait for the transaction to end. */
interface CallOrigin {
  readonly clientId?: string;
  readonly seq?: number;
  readonly ip?: string | undefined;
  readonly docVersion?: number | undefined;
  readonly refusals: AuditLine[];
}

/** Steps 7–11 done, inside the transaction. */
interface Applied {
  readonly output: unknown;
  readonly lastSyncId: number | undefined;
  readonly lockedAt?: number;
  readonly endedSessions?: readonly string[];
  readonly audits?: readonly AuditLine[];
  /** The checked skip list of an operation with `skips`; the sync result stores it (no refs). */
  readonly skipped?: SkipEntry[];
}

/** What waits for the commit, carried from `apply` to `afterCommit`. */
function postCommit(applied: Applied): Pick<Applied, 'lockedAt' | 'endedSessions' | 'audits'> {
  return {
    ...(applied.lockedAt === undefined ? {} : { lockedAt: applied.lockedAt }),
    ...(applied.endedSessions === undefined ? {} : { endedSessions: applied.endedSessions }),
    ...(applied.audits === undefined ? {} : { audits: applied.audits }),
  };
}

/** An executor built without an uploads volume (tests): checking bytes is a bug there. */
const NO_BLOBS: Pick<BlobStore, 'stat'> = {
  stat: () => Promise.reject(new Error('This executor was built without an uploads volume.')),
};

export function createExecutor(deps: ExecutorDeps): Executor {
  const handlers = handlerMap(deps.registry, deps.handlers);
  const metrics: OperationMetrics = deps.metrics ? operationMetrics(deps.metrics) : noMetrics;
  const syncLock: SyncMetrics = deps.metrics ? syncMetrics(deps.metrics) : noSyncMetrics;
  const rateLimiter = deps.rateLimiter ?? unlimited;
  const repoFactory = deps.repoFactory ?? syncRepo;
  const checks = deps.checks ?? [];
  const clock = deps.clock ?? (() => new Date());
  const email = deps.email ?? NO_EMAIL;
  const previews = deps.previews ?? NO_PREVIEWS;
  const automations = deps.automations ?? NO_AUTOMATIONS;
  const notifications = deps.notifications ?? NO_NOTIFICATIONS;
  const blobs = deps.blobs ?? NO_BLOBS;
  // SPEC-022 §6.2 item 5. The respace rerun counts through `onRetryCause`.
  const retryCounter: RetryMetrics = deps.metrics ? retryMetrics(deps.metrics) : noRetryMetrics;
  const transactionOptions = {
    retries: deps.retries ?? 3,
    backoff: deps.backoff ?? jitterBackoff,
    onRetryCause: (cause: RetryCause) => retryCounter.count(cause),
  };
  const orderJitter = deps.orderJitter ?? cryptoJitter;
  const orderRandom = deps.orderRandom ?? ((bound: number) => randomInt(bound));
  let defaultModels: readonly string[] | undefined;
  const syncedModels = (): readonly string[] =>
    deps.syncedModels ??
    (defaultModels ??= serverSyncRegistry({}).models.map((model) => model.name));

  const writeAudit = deps.writeAudit ?? insertAuditEntries;
  const writeAlone = deps.writeAlone ?? poolAuditWriter(deps.pool);

  /** After the transaction, committed or not. A failure is logged and changes nothing. */
  async function storeRefusals(origin: CallOrigin, actor: Actor, log: Logger): Promise<void> {
    if (origin.refusals.length === 0) return;
    try {
      const source = sourceOfActor(actor, { ip: origin.ip, now: clock(), log });
      const entries = origin.refusals.flatMap((line) => entryOfLine(line, source) ?? []);
      if (entries.length > 0) await writeAlone(entries);
    } catch (error) {
      log.error({ err: loggableError(error) }, 'could not store audit entries');
    }
  }

  // A `systemOnly` op exists for the system actor alone, in every environment (SPEC-003 §6 step 2).
  const callable = (def: AnyOperation, actor: Actor) =>
    def.systemOnly === true
      ? actor.kind === 'system'
      : !def.internal || (deps.allowInternal && actor.kind === 'user');

  /**
   * What the actor may know exists: callable, and for a key, allowed by its scope. Catalogs
   * (`operations(actor)`) and "did you mean" suggestions both use it, so a key is never told the
   * name of an operation it can't run (SPEC-060 §5.2, SPEC-003 §6 step 1).
   */
  const knownTo = (op: AnyOperation, actor: Actor) =>
    callable(op, actor) &&
    keyScopeProblem(op, actor) === undefined &&
    createOnlyProblem(op, actor) === undefined;

  /** Steps 3–5: nothing here touches the database. `beforeInput` is step 4, the rate limit. */
  function prepare(
    def: AnyOperation,
    rawInput: unknown,
    actor: Actor,
    fields: readonly string[] | undefined,
    beforeInput: () => void,
  ): Prepared {
    // 3. Key scope
    const scopeProblem = keyScopeProblem(def, actor) ?? createOnlyProblem(def, actor);
    if (scopeProblem) throw new SurfaceError('FORBIDDEN', scopeProblem);

    // 4. Rate limit
    beforeInput();

    // 5. Input
    const parsed = def.input.safeParse(rawInput);
    if (!parsed.success) throw invalidInput(parsed.error);
    if (fields !== undefined) {
      // A key that can't read may ask only for its `createOnlyFields` (SPEC-060 §5.6).
      const problem = fieldsProblemFor(def, actor, fields);
      if (problem) {
        throw new SurfaceError('INVALID_INPUT', problem.message, {
          issues: [{ path: ['fields', problem.index], message: problem.message }],
        });
      }
    }

    const handler = handlers.get(def.name);
    if (!handler) throw new Error(`No handler is registered for ${def.name}`);
    return { input: parsed.data, handler, viewer: narrowToKeyTeams(actor) };
  }

  /** Step 4. */
  function takeRate(def: AnyOperation, actor: Actor): void {
    const rate = rateLimiter.take(actor, def.rateBucket ?? def.kind);
    if (!rate.allowed) {
      throw new SurfaceError(
        'RATE_LIMITED',
        `Too many requests. Try again in ${rate.retryAfterSeconds} s.`,
        { retryAfter: rate.retryAfterSeconds },
      );
    }
  }

  /** Steps 7–11, in the caller's transaction. */
  async function apply(
    client: PoolClient,
    def: AnyOperation,
    { input, handler, viewer }: Prepared,
    actor: Actor,
    origin: CallOrigin,
    log: Logger,
    respace: boolean,
  ): Promise<Applied> {
    const now = clock();
    const tx = drizzle({ client, casing: 'snake_case' });
    const repo = repoFactory(tx, now);
    const events: DomainEvent[] = [];
    // Per attempt: a retried transaction starts again from nothing.
    const ended: string[] = [];
    const audits: AuditLine[] = [];
    origin.refusals.length = 0;
    // New for every attempt (SPEC-022 §6.2 item 4): a rolled-back attempt's skips never carry over.
    const skips = createSkipChannel();

    // 7. References (visibility applied in SQL; key narrowing re-checked as a backstop)
    const refs = await resolveRefs(def, input, viewer, client).catch((error: unknown) =>
      explainMovedIssue(def.name, input, viewer, tx, error),
    );
    const outside = refOutsideKeyTeams(viewer, refPlan(def), refs);
    if (outside) {
      const { location, index } = outside;
      const value = valueAt(input, location.path);
      const list: readonly unknown[] | undefined = Array.isArray(value) ? value : undefined;
      const item = index !== undefined && list ? list[index] : value;
      const scope = scopeTeamOf(location, refs);
      throw refNotFound(
        location.type,
        typeof item === 'string' ? item : String(item),
        index === undefined ? location.path : [...location.path, index],
        scope,
      );
    }

    const elementRefs = await resolveElementRefs(def, input, viewer, client);

    // 8. Permission
    const permission = evaluatePermission(def, viewer, refs, input);
    if (!permission.allowed) throw new SurfaceError('FORBIDDEN', permission.reason);

    // 9. Handler
    const ctx: HandlerContext = {
      actor: viewer,
      clientDocVersion: origin.docVersion,
      refs,
      elementRefs: (group) => elementGroup(elementRefs, group),
      tx,
      repo,
      files: pgFileTx(client),
      blobs,
      enqueuePreview: (fileId) => previews.enqueue(client, fileId),
      enqueueIssueAutomation: (issueId) => automations.enqueue(client, issueId),
      enqueueIssueAutomations: (issueIds) => automations.enqueueMany(client, issueIds),
      query: queryHelpers(tx, client, viewer, now),
      emit: (event) => void events.push(event),
      audit: (event, fields, message) => void audits.push({ event, fields, message }),
      storeRefusal: (event, fields, message) =>
        void origin.refusals.push({ event, fields, message }),
      now: () => new Date(now),
      log,
      enqueueEmail: (job) => email.enqueue(client, job),
      closeSessions: async (userId, which) => {
        const ids = await deleteUserSessions(client, userId, which);
        ended.push(...ids);
        return ids.length;
      },
      links: handlerLinks(client, deps.publicUrl, now),
      publicUrl: deps.publicUrl,
      mcpAvailable: deps.mcpAvailable ?? false,
      system: (deps.system ?? NO_SYSTEM_SERVICE).on(client),
      attempts: deps.attempts ?? NO_ATTEMPT_STORE,
      skips,
      // New for every attempt (SPEC-020 §4.3 item 6): `respace` is the call's mode, not a cache.
      order: {
        respace,
        maxKeyLength: deps.orderKeyMaxLength ?? 128,
        jitter: orderJitter,
        random: orderRandom,
      },
    };
    const returned = await handler.run(ctx, input);
    // SPEC-022 §6.2 item 4: the one checked list, used by the API answer and the sync result.
    const skipped = skipsAfterHandler(def, input, skips.list());
    const raw =
      def.skips === undefined || skipped === undefined
        ? returned
        : attachSkipped(def.name, returned, withIssueRefs(def.name, def.skips, input, skipped));

    // 10. Automations and invariants, then the output contract
    for (const check of checks) {
      await check({ op: def, actor: viewer, tx, repo, changes: repo.changes(), events });
    }
    const output = def.output.safeParse(raw);
    if (!output.success) {
      throw new Error(`${def.name} returned output that does not match its schema`, {
        cause: output.error,
      });
    }

    // 11. Sync log and outbox
    if (def.kind === 'query') {
      if (events.length > 0) throw new Error(`${def.name} is a query and cannot emit events`);
      return {
        output: output.data,
        lastSyncId: undefined,
        ...(audits.length > 0 ? { audits } : {}),
      };
    }
    // SPEC-071 §4.4: in this transaction, so the entry commits or rolls back with the change.
    // Before the flush, which takes the sync lock. Nothing to write means no query.
    const entries = operationEntries(
      { operation: def.name, lines: audits, changes: () => repo.changes() },
      sourceOfActor(actor, { ip: origin.ip, now, log }),
    );
    if (entries.length > 0) {
      await writeAudit(tx, await withContentTeams(tx, entries, () => repo.changes()));
    }
    const flushed = await repo.flush({
      ...(origin.clientId !== undefined ? { clientId: origin.clientId } : {}),
      ...(origin.seq !== undefined ? { seq: origin.seq } : {}),
    });
    if (events.length > 0) {
      const rows = events.map((event) => ({
        id: uuidv7(),
        type: event.type,
        occurredAt: now,
        actor: {
          kind: actor.kind,
          ...(actor.userId ? { userId: actor.userId } : {}),
          ...(actor.apiKey ? { apiKeyId: actor.apiKey.id } : {}),
        },
        subject: event.subject,
        changes: event.changes ?? null,
        data: event.data ?? null,
        lastSyncId: flushed.lastSyncId ?? null,
      }));
      await tx.insert(eventOutbox).values(rows);
      await notifications.enqueue(
        client,
        rows.filter(canNotify).map((row) => row.id),
      );
    }
    return {
      output: output.data,
      lastSyncId: flushed.lastSyncId,
      ...(flushed.lockedAt === undefined ? {} : { lockedAt: flushed.lockedAt }),
      ...(ended.length > 0 ? { endedSessions: ended } : {}),
      ...(audits.length > 0 ? { audits } : {}),
      ...(skipped === undefined ? {} : { skipped }),
    };
  }

  /**
   * After the commit: the lock metric, the sockets of sessions the operation ended, and its audit
   * lines. The operation is committed by now, so nothing here may fail it.
   */
  function afterCommit(
    committed: Pick<Applied, 'lockedAt' | 'endedSessions' | 'audits'>,
    opName: string,
    log: Logger,
  ): void {
    if (committed.lockedAt !== undefined) {
      syncLock.observeLockHold((performance.now() - committed.lockedAt) / 1000);
    }
    // A socket closed earlier could reconnect while the session still existed. The operation is
    // committed by now, so a failure here is logged, never returned.
    if (committed.endedSessions !== undefined && deps.closeSessions) {
      try {
        deps.closeSessions(committed.endedSessions);
      } catch (error) {
        log.error({ err: loggableError(error), op: opName }, 'could not close ended sessions');
      }
    }
    try {
      for (const line of committed.audits ?? []) audit(log, line.event, line.fields, line.message);
    } catch (error) {
      log.error({ err: loggableError(error), op: opName }, 'could not write audit lines');
    }
  }

  async function run(
    def: AnyOperation,
    rawInput: unknown,
    actor: Actor,
    options: ExecuteOptions,
    log: Logger,
    stage: ErrorStage,
    seen: LogSeen,
  ): Promise<ExecuteResult> {
    const fields = options.fields;
    const prepared = prepare(def, rawInput, actor, fields, () => takeRate(def, actor));
    seen.parsed = { input: prepared.input };

    const owner = def.kind === 'mutation' ? idempotencyOwner(actor) : undefined;
    const clientMutationId = owner === undefined ? undefined : options.clientMutationId;
    if (clientMutationId !== undefined) checkClientMutationId(clientMutationId);
    // Of the validated input, so a retry that spells a default out is the same change.
    const inputHash = clientMutationId === undefined ? undefined : inputHashOf(def, prepared.input);

    const origin: CallOrigin = {
      ip: options.ip,
      docVersion: options.clientDocVersion,
      refusals: [],
    };

    // 6–12
    const outcome = await inTransaction(
      deps.pool,
      { ...transactionOptions, readOnly: def.kind === 'query' },
      async (client, { respace }): Promise<TransactionOutcome> => {
        stage.attempt();
        // 6. Idempotency, before anything is read: a replay doesn't look at the present.
        const tx = drizzle({ client, casing: 'snake_case' });
        if (owner !== undefined && clientMutationId !== undefined) {
          const claimed = await claim(tx, owner, clientMutationId, def.name, inputHash);
          if ('replay' in claimed) {
            // SPEC-061 §4.7's order: different input, then a secret output, then shrunk access.
            const decision = decideRepeat({
              def,
              entry: claimed.entry,
              inputHash,
              access: await replayAccess(tx, actor),
            });
            if (decision.kind === 'different-input') throw inputReusedError();
            checkReplayable(def);
            stage.reachedStep7();
            if (decision.kind === 'access-changed') {
              return { result: null, lastSyncId: undefined, replayed: true, accessChanged: true };
            }
            return { ...claimed.replay, replayed: true };
          }
        }
        stage.reachedStep7();
        const applied = await apply(client, def, prepared, actor, origin, log, respace);
        seen.output = applied.output;
        if (owner !== undefined && clientMutationId !== undefined) {
          await record(
            tx,
            owner,
            clientMutationId,
            storedOutput(def, applied.output),
            applied.lastSyncId,
            await accessToRecord(tx, actor),
          );
        }
        return { result: applied.output, lastSyncId: applied.lastSyncId, ...postCommit(applied) };
      },
    ).finally(() => storeRefusals(origin, actor, log));
    // SPEC-071 §4.4: a query's transaction is read-only, so its entries are a write of their own,
    // after it succeeded. If that write fails the query is refused: an export must not go
    // unrecorded.
    if (def.kind === 'query' && outcome.audits !== undefined) {
      const source = sourceOfActor(actor, { ip: origin.ip, now: clock(), log });
      const entries = outcome.audits.flatMap((line) => entryOfLine(line, source) ?? []);
      if (entries.length > 0) await writeAlone(entries);
    }
    afterCommit(outcome, def.name, log);

    // 13. Result
    // Before the cut, `fields` and `skipped`: none of them may touch this answer.
    if (outcome.accessChanged) return accessChangedAnswer(def);
    // Order: load, cut for a key that can't read (SPEC-060 §5.6), `fields`, then `skipped` last
    // (SPEC-022 §6.2 item 4). `restoreSkipped` copies from `cut`, never `outcome.result`: a key
    // that can't read has no `skipped` in `cut`, so the stored list can't reach its answer.
    const { result: cut, lastSyncId } = createOnlyView(def, actor, outcome);
    const { replayed } = outcome;
    const shaped = fields === undefined ? cut : shapeOutput(def, cut, fields);
    return {
      ok: true,
      result: def.skips === undefined ? shaped : restoreSkipped(shaped, cut),
      ...(lastSyncId !== undefined ? { lastSyncId } : {}),
      ...(def.deprecated ? { deprecation: { replacedBy: def.deprecated.replacedBy } } : {}),
      ...(replayed ? { replayed } : {}),
    };
  }

  /**
   * SPEC-002 §4.4. The whole mutation, lookup and validation included, runs after the client's
   * row is locked: a replay must win over anything that could fail now, and a mutation that can
   * never succeed (an unknown operation, invalid input) is recorded as rejected like any other.
   */
  async function runSynced(
    def: AnyOperation | undefined,
    opName: string,
    rawInput: unknown,
    actor: Actor,
    origin: SyncOrigin,
    correlationId: string,
    log: Logger,
    seen: LogSeen,
  ): Promise<SyncedOutcome> {
    const userId = actor.userId;
    if (actor.kind !== 'user' || userId === undefined) {
      throw new SurfaceError('FORBIDDEN', 'Sync is for signed-in users. Use the operations API.');
    }
    const { clientId, seq } = origin;
    // A retried transaction doesn't take a second token.
    let rated = false;
    const call: CallOrigin = { ...origin, refusals: [] };
    const done = await inTransaction(
      deps.pool,
      { ...transactionOptions, readOnly: false },
      async (client, { respace }): Promise<SyncedTransaction> => {
        const claimed = await claimSeq(client, { clientId, userId, seq }, log);
        switch (claimed.kind) {
          case 'foreign':
            throw new SurfaceError('FORBIDDEN', FOREIGN_CLIENT_MESSAGE);
          case 'gap':
            return { outcome: claimed };
          case 'replay':
            return { outcome: { kind: 'result', result: claimed.result, replayed: true } };
          case 'next':
            break;
        }

        await client.query('SAVEPOINT mutation');
        let applied: Applied;
        try {
          if (!def) throw unknownOperation(opName, deps.registry, (op) => knownTo(op, actor));
          if (def.kind !== 'mutation') {
            throw new SurfaceError(
              'INVALID_INPUT',
              `${def.name} is a query. Sync sends mutations only; run queries through the operations API.`,
            );
          }
          // SPEC-060 §5.2: this path would run the operation and throw away its secret.
          if (def.secretOutput !== undefined) {
            throw new SurfaceError(
              'INVALID_INPUT',
              `${def.name} shows a secret once, so sync can't run it. Run it with POST /api/ops/${def.name}.`,
            );
          }
          const prepared = prepare(def, rawInput, actor, undefined, () => {
            if (rated) return;
            takeRate(def, actor);
            rated = true;
          });
          seen.parsed = { input: prepared.input };
          applied = await apply(client, def, prepared, actor, call, log, respace);
          seen.output = applied.output;
        } catch (error) {
          // SPEC-020 §4.3 item 6, E35 (user decision, 2026-12-01): re-space mode asking again is
          // saved as `INTERNAL`, so the move is undone and later changes continue. In normal mode
          // `RespaceNeeded` still reaches `inTransaction` for the rerun, with nothing saved.
          const askedAgain = error instanceof RespaceNeeded && respace;
          if (!askedAgain && !recordable(error) && !syncedRateOutcome(def, error)) throw error;
          // The client row stays locked: only the mutation's own work is undone.
          await client.query('ROLLBACK TO SAVEPOINT mutation');
          // Built explicitly: `toOperationError` reads `postgresCode` through `cause`, so a 23503
          // cause would turn this bug into `CONFLICT`.
          const refused: OperationError = askedAgain
            ? {
                code: 'INTERNAL',
                ...(def?.name !== undefined ? { operation: def.name } : {}),
                message: INTERNAL_MESSAGE,
                correlationId,
              }
            : toOperationError(error, def?.name, correlationId);
          if (refused.code === 'INTERNAL') {
            log.error({ err: loggableError(error), op: def?.name }, 'operation failed');
          }
          const rejected = rejectedResult(seq, refused);
          await recordResult(client, clientId, rejected);
          return { outcome: { kind: 'result', result: rejected } };
        }
        // The connection's groups, never every group the user may see (`visibleGroups`): a
        // no-op must confirm at an id that connection receives, and skip none it does (§5.7).
        const lastSyncId =
          applied.lastSyncId ??
          (await visibleHead(client, {
            groups: deps.connectionGroups?.(userId, clientId) ?? memberGroups(actor),
            models: syncedModels(),
          }));
        const ok: MutationResult = {
          seq,
          status: 'ok',
          lastSyncId,
          // An absent field means "result evicted" to the client (E52): always set for `skips`.
          ...(applied.skipped === undefined ? {} : { skipped: applied.skipped }),
        };
        await recordResult(client, clientId, ok);
        return { outcome: { kind: 'result', result: ok }, ...postCommit(applied) };
      },
    ).finally(() => storeRefusals(call, actor, log));
    afterCommit(done, opName, log);
    return done.outcome;
  }

  return {
    takeQuery: (actor) => rateLimiter.take(actor, 'query'),

    operations: (actor) =>
      deps.registry.list().filter(
        // `GET /api/ops` never lists a `systemOnly` op, whoever asks (SPEC-003 §9).
        (op) => op.systemOnly !== true && knownTo(op, actor),
      ),

    async execute(opName, rawInput, actor, options = {}) {
      const started = performance.now();
      const correlationId = options.correlationId ?? randomUUID();
      const log = deps.log.child({ correlationId });

      // 1–2. An internal operation the actor may not call doesn't exist for them.
      const found = deps.registry.get(opName);
      const def = found && callable(found, actor) ? found : undefined;

      let outcome: ExecuteResult;
      const stage = new ErrorStage();
      const seen: LogSeen = {};
      try {
        if (!def) throw unknownOperation(opName, deps.registry, (op) => knownTo(op, actor));
        outcome = await run(def, rawInput, actor, options, log, stage, seen);
      } catch (error) {
        outcome = { ok: false, error: toOperationError(error, def?.name, correlationId) };
        if (outcome.error.code === 'INTERNAL') {
          log.error({ err: loggableError(error), op: def?.name }, 'operation failed');
        }
      }

      // Logs and metrics keep the real code. Only the caller's answer is replaced, for a key that
      // can't read and an error from step 7 onwards (SPEC-060 §5.6).
      observe(def, actor, outcome.ok ? 'ok' : outcome.error.code, started, log, seen, outcome.ok);
      return outcome.ok ? outcome : { ok: false, error: errorFor(outcome.error, actor, stage) };
    },

    async executeSynced(opName, rawInput, actor, origin, options = {}) {
      const started = performance.now();
      const correlationId = options.correlationId ?? randomUUID();
      const log = deps.log.child({ correlationId, clientId: origin.clientId, seq: origin.seq });
      const found = deps.registry.get(opName);
      const def = found && callable(found, actor) ? found : undefined;

      let outcome: SyncedOutcome;
      const seen: LogSeen = {};
      try {
        outcome = await runSynced(def, opName, rawInput, actor, origin, correlationId, log, seen);
      } catch (error) {
        // Nothing was recorded: the client sends the batch again.
        const refused = toOperationError(error, def?.name, correlationId);
        if (refused.code === 'INTERNAL') {
          log.error({ err: loggableError(error), op: def?.name }, 'operation failed');
        }
        outcome = { kind: 'refused', error: refused };
      }
      const label = syncedLabel(outcome);
      const succeeded = outcome.kind === 'result' && outcome.result.status === 'ok';
      observe(def, actor, label, started, log, seen, succeeded);
      return outcome;
    },
  };

  /** 14. Log and metrics. Unknown names stay out of labels to bound cardinality. */
  function observe(
    def: AnyOperation | undefined,
    actor: Actor,
    result: string,
    started: number,
    log: Logger,
    seen: LogSeen,
    ok: boolean,
  ): void {
    const durationMs = performance.now() - started;
    const opLabel = def?.name ?? 'unknown';
    const fields = logFieldsOf(def, seen, ok, log);
    log.info(
      {
        ...(fields === undefined ? {} : { fields }),
        op: opLabel,
        actorKind: actor.kind,
        ...(actor.apiKey ? { apiKeyId: actor.apiKey.id } : {}),
        durationMs: Math.round(durationMs * 100) / 100,
        outcome: result,
      },
      'operation',
    );
    metrics.observe(opLabel, def?.kind ?? 'unknown', result, durationMs / 1000);
  }
}

interface SyncedTransaction {
  readonly outcome: SyncedOutcome;
  readonly lockedAt?: number;
  readonly endedSessions?: readonly string[];
  readonly audits?: readonly AuditLine[];
}

function syncedLabel(outcome: SyncedOutcome): string {
  switch (outcome.kind) {
    case 'result':
      return outcome.result.status === 'ok' ? 'ok' : outcome.result.error.code;
    case 'gap':
      return 'SEQ_GAP';
    case 'refused':
      return outcome.error.code;
  }
}

/**
 * Whether a sync mutation's failure is its result, recorded so the client's queue moves on. Not
 * recorded, so the batch is sent again: a rate limit (the request is refused as a whole), a
 * serialization failure or deadlock (the transaction reruns), and faults of the connection or the
 * server (SQLSTATE classes 08, 53, 57, and 55P03 lock timeouts), which a later attempt can pass.
 */
/**
 * Whether a synced call's rate-limit refusal is stored as its own rejected result instead of
 * stopping the batch: only for the `recent` bucket (SPEC-002 Q12; PLAN-023 S2).
 */
export function syncedRateOutcome(
  def: Pick<AnyOperation, 'rateBucket'> | undefined,
  error: unknown,
): boolean {
  return (
    def?.rateBucket === 'recent' && error instanceof SurfaceError && error.code === 'RATE_LIMITED'
  );
}

function recordable(error: unknown): boolean {
  // SPEC-003 §6: the rerun belongs to `inTransaction`; stored here it would end as `INTERNAL`.
  // Only the second ask (re-space mode already on) is saved, by `runSynced` itself (E35).
  if (error instanceof RespaceNeeded) return false;
  if (error instanceof SurfaceError) return error.code !== 'RATE_LIMITED';
  if (isRetryable(error)) return false;
  const code = postgresCode(error);
  return code === undefined || !(/^(08|53|57)/.test(code) || code === '55P03');
}

/** One handler per operation, each for an operation in the registry. */
function handlerMap(
  registry: OperationRegistry,
  handlers: readonly Handler[],
): ReadonlyMap<string, Handler> {
  const map = new Map<string, Handler>();
  for (const h of handlers) {
    if (registry.get(h.op.name) !== h.op) {
      throw new Error(`Handler for ${h.op.name} does not belong to an operation in the registry`);
    }
    if (map.has(h.op.name)) throw new Error(`Two handlers are registered for ${h.op.name}`);
    map.set(h.op.name, h);
  }
  return map;
}

/** Operations in the registry with no handler. Startup and tests require this to be empty. */
export function missingHandlers(
  registry: OperationRegistry,
  handlers: readonly Handler[],
): string[] {
  const handled = new Set(handlers.map((h) => h.op.name));
  return registry
    .list()
    .map((op) => op.name)
    .filter((name) => !handled.has(name));
}

function unknownOperation(
  name: string,
  registry: OperationRegistry,
  visible: (op: AnyOperation) => boolean,
): SurfaceError {
  const shown = name.length > 100 ? `${name.slice(0, 100)}…` : name;
  const names = registry
    .list()
    .filter(visible)
    .map((op) => op.name);
  const suggestions = nearestNames(name, names);
  const hint = suggestions.length > 0 ? ` Did you mean ${suggestions.join(', ')}?` : '';
  return new SurfaceError('UNKNOWN_OPERATION', `Unknown operation "${shown}".${hint}`);
}

function invalidInput(error: z.ZodError): SurfaceError {
  const issues: ErrorIssue[] = error.issues.map((issue) => ({
    path: issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
    message: issue.message,
  }));
  const [first] = issues;
  const where = first && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : '';
  return new SurfaceError('INVALID_INPUT', `${where}${first?.message ?? 'Invalid input'}${more}`, {
    issues,
  });
}

const CHANGED_MEANWHILE =
  'Something this change refers to was changed or deleted meanwhile. Reload and try again.';

/**
 * A recorded rejection (sync-protocol §4.4, v0.6): the code, the message and the `issues` the
 * operations API returns for the same error, so a form can show the refusal on its field. Not
 * `candidates`, `operation` or `correlationId`: the wire carries none of them. An issue the wire
 * can't carry is left out rather than failing the client's decode of the whole response.
 */
function rejectedResult(seq: number, error: OperationError): MutationResult {
  const issues: MutationIssue[] = [];
  for (const issue of error.issues ?? []) {
    // Names echoed in a message can hold U+0000, which `jsonb` rejects: made storable, not cut.
    const parsed = mutationIssueSchema.safeParse({
      path: issue.path.map((segment) =>
        typeof segment === 'string' ? wellFormedText(segment) : segment,
      ),
      message: wellFormedText(issue.message),
      ...(issue.hint !== undefined ? { hint: wellFormedText(issue.hint) } : {}),
    });
    if (parsed.success) issues.push(parsed.data);
  }
  return {
    seq,
    status: 'error',
    error: {
      code: error.code,
      // Made storable, never cut: no spec limits a rejected message (PLAN-022 S5).
      message: wellFormedText(error.message),
      ...(issues.length > 0 ? { issues } : {}),
    },
  };
}

function toOperationError(
  error: unknown,
  operation: string | undefined,
  correlationId: string,
): OperationError {
  const op = operation !== undefined ? { operation } : {};
  if (error instanceof SurfaceError) {
    return { code: error.code, ...op, message: error.message, ...error.details, correlationId };
  }
  if (postgresCode(error) === '23503') {
    // Mutations run READ COMMITTED (SPEC-003 Q6): a row resolved at step 7 can be deleted by
    // another transaction before the handler references it. That's a race, not a bug
    // (sync-protocol §5.4), so the caller may retry.
    return { code: 'CONFLICT', ...op, message: CHANGED_MEANWHILE, correlationId };
  }
  // E3, E4: anything unexpected is a bug. Its details are logged, never returned.
  return { code: 'INTERNAL', ...op, message: INTERNAL_MESSAGE, correlationId };
}
