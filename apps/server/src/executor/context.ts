/**
 * What a handler receives (SPEC-003 §6 "Handler context"), and `handler()` to declare one.
 * Handlers write only through `ctx.repo`, emit events with `ctx.emit()`, take time from
 * `ctx.now()`, and never commit, retry or call the network.
 */
import type { AttemptStore } from '../auth/attempts.js';
import type { SystemService } from '../handlers/system/service.js';
import type { AuditEvent, AuditFields } from '../auth/audit.js';
import type { Actor, ResolvedRefs } from '@surface/domain';
import type { AnyOperation, OperationSkips, ParsedInputOf } from '@surface/operations';
import type { FilterFields } from '@surface/domain';
import { and, eq, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { SessionSelection } from '../auth/store.js';
import type { Queryable } from '../db/pool.js';
import type { BlobStore } from '../files/blob-store.js';
import type { FileTx } from '../files/bytes.js';
import type { EmailJob } from '../mail/job.js';
import type { HandlerLinks } from '../mail/link-tokens.js';
import { SYNCED_MODELS, type ModelName, type ModelRow } from '../sync/models.js';
import {
  countQuery,
  groupByQuery,
  listQuery,
  visibleTo,
  whereQuery,
  type CountArgs,
  type Group,
  type GroupByArgs,
  type ListArgs,
  type ListModel,
  type Page,
} from './list.js';
import type { Repo } from '../sync/repo.js';
import type { SkipChannel } from './skips.js';
import type { ElementResult } from './refs/elements.js';

/** A domain event as a handler emits it (events.md envelope, minus what the executor fills in). */
export interface DomainEvent {
  /** Event name from events.md, like `issue.updated`. */
  readonly type: string;
  readonly subject: { readonly type: string; readonly id: string };
  readonly changes?: Readonly<Record<string, { readonly from: unknown; readonly to: unknown }>>;
  readonly data?: Readonly<Record<string, unknown>>;
}

/** Read helpers that apply the actor's visibility in SQL. */
export interface QueryHelpers {
  /**
   * The conditions `list` and `count` apply (visibility first, then deleted, archived and the
   * filter), for a handler that writes its own query over the model's table (`issue.search`,
   * SPEC-023 §5.3). The table must not be aliased.
   */
  where<T extends PgTable, F extends FilterFields>(
    model: ListModel<T, F>,
    args: CountArgs,
  ): Promise<SQL | undefined>;
  /**
   * The row if it exists and the actor can see it (sync groups, and an API key's teams);
   * otherwise `undefined`, which the handler reports as `NOT_FOUND`.
   */
  get<M extends ModelName>(model: M, id: string): Promise<ModelRow<M> | undefined>;
  /** A page of visible rows (SPEC-003 §7.1); the input is the op's parsed `listInput`. */
  list<T extends PgTable, F extends FilterFields>(
    model: ListModel<T, F>,
    args: ListArgs,
  ): Promise<Page<T['$inferSelect']>>;
  count<T extends PgTable, F extends FilterFields>(
    model: ListModel<T, F>,
    args: CountArgs,
  ): Promise<number>;
  groupBy<T extends PgTable, F extends FilterFields>(
    model: ListModel<T, F>,
    args: GroupByArgs,
  ): Promise<Group[]>;
}

export interface HandlerContext {
  readonly actor: Actor;
  /** The `DOC_SCHEMA_VERSION` the calling app says it writes (SPEC-041 §4.5). */
  readonly clientDocVersion?: number | undefined;
  /** References resolved and visibility-checked by the executor (step 7). */
  readonly refs: ResolvedRefs;
  /**
   * The per-element results of an operation with element references (`'updates'`, or `'issues'`
   * for an array of issues), aligned with the input; stored apart from `refs` and never read by
   * the permission check (PLAN-022 S4). Throws for a name that is not an element group, so a
   * handler that asks for the wrong one fails loudly instead of seeing an empty list.
   */
  elementRefs(group: string): readonly ElementResult[];
  /** The operation's transaction, for reads. Writes to synced tables go through `repo`. */
  readonly tx: NodePgDatabase;
  readonly repo: Repo;
  /**
   * The byte protocol (SPEC-014 §4.5, `files/bytes.ts`) on this operation's connection: the only
   * way a handler inserts or deletes `files` rows (purge, PLAN-014 S4a).
   */
  readonly files: FileTx;
  /**
   * The uploads volume, for the byte protocol's checks: a document's file copy checks the bytes
   * are there (SPEC-014 §4.3, §4.5 step 3; PLAN-014 S4b). Handlers never write bytes.
   */
  readonly blobs: Pick<BlobStore, 'stat'>;
  /**
   * Queues the `files-preview` job for `fileId` on this operation's transaction (SPEC-014 §4.4),
   * so it exists only if the operation commits. A job already queued for the file stands.
   */
  enqueuePreview(fileId: string): Promise<void>;
  /**
   * Queues the `issue-automations` job for `issueId` on this operation's transaction
   * (SPEC-030 §4.3), so it runs only if the operation commits.
   */
  enqueueIssueAutomation(issueId: string): Promise<void>;
  /** The same for many issues, in one statement. */
  enqueueIssueAutomations(issueIds: readonly string[]): Promise<void>;
  readonly query: QueryHelpers;
  /** Buffers a domain event; the executor writes it to `event_outbox` before commit. */
  emit(event: DomainEvent): void;
  /**
   * An audit line (SPEC-001 §10, `auth/audit.ts`), written once the operation commits, by the
   * attempt that committed: a retried (E5) or rolled-back attempt, a rejected or refused sync
   * mutation, or a replay logs nothing (PLAN-001 S9). Ids only, never an email, password or token.
   */
  audit(event: AuditEvent, fields: AuditFields, message: string): void;
  /**
   * Stores a refusal's audit entry once the transaction has ended, rolled back or not
   * (SPEC-071 §4.4). It doesn't log: call `audit(ctx.log, …)` for the line. Absent in fakes.
   */
  readonly storeRefusal?: (event: AuditEvent, fields: AuditFields, message: string) => void;
  /** One timestamp for the whole execution. */
  now(): Date;
  readonly log: Logger;
  /**
   * Queues an email on this operation's transaction, so it is sent only if the operation commits
   * (PLAN-001 S4); a worker sends it later. Resolves to `false`, queuing nothing, when SMTP isn't
   * configured: the handler then offers the link another way. Throws (`INTERNAL`) for an address
   * the email schema refuses (`z.email()`: no IDN domains or quoted local parts), so check first.
   */
  enqueueEmail(email: EmailJob): Promise<boolean>;
  /**
   * Ends sessions of `userId` in this transaction: all of them (`{ all: true }`), all but one
   * (`{ except }`, e.g. `ctx.actor.sessionId` for "Revoke all others") or one (`{ only }`).
   * Once the operation commits, their sockets close with `4001` on every replica (AC-8).
   * Resolves to how many ended; 0 for a session that isn't the user's.
   */
  closeSessions(userId: string, which: SessionSelection): Promise<number>;
  /**
   * Single-use links stored on this operation's transaction, as URLs on `SURFACE_URL`: an
   * Admin's reset link (`user.createResetLink`, PLAN-001 S4), later invites (S5).
   */
  readonly links: HandlerLinks;
  /**
   * `SURFACE_URL`, for absolute links in outputs (an issue's `url`, SPEC-011 §6.1). Undefined
   * only for an executor built without one (some tests); a handler that needs it then fails.
   */
  readonly publicUrl: string | undefined;
  /**
   * `MCP_ENABLED` (SPEC-061 §4.2): whether this server offers MCP at all, for `apiSettings.get`.
   * False for an executor built without it (some tests).
   */
  readonly mcpAvailable: boolean;
  /**
   * The sign-in lockout's store (AC-6, `auth/attempts.ts`), for a handler that checks a password
   * (`user.changePassword`, PLAN-001 S6 review). It works on its own pool connection, outside this
   * transaction, so a wrong guess stays counted after the refusal rolls the operation back.
   * Reserve, then check: a right password calls `succeeded`, so a retried attempt (E5) counts
   * nothing. An executor built without one (tests) fails a handler that uses it.
   */
  readonly attempts: AttemptStore;
  /**
   * What `system.*` reads and counts (SPEC-072 §6): the configuration's facts and the backups
   * folder, on its own connections, so a part that fails leaves this transaction usable. An
   * executor built without one (tests) fails a handler that uses it.
   */
  readonly system: SystemService;
  /**
   * Reports an input element of an operation that declares `skips` as left out
   * (`ctx.skips.add(index, error, path?)`, SPEC-022 §6.2 item 4). A new, empty channel for every
   * transaction attempt. The executor checks the list and builds `skipped`; a handler never does.
   * A rerun of a handler inside one attempt (PLAN-020 S5) needs a new channel, never this `ctx`'s
   * old one. Call `add` only once the element's savepoint can no longer be rolled back
   * (PLAN-022 S9b). An operation that doesn't declare `skips` fails with `INTERNAL` if it adds.
   */
  readonly skips: SkipChannel;
  /**
   * The manual-order rules of SPEC-020 §4.3 item 6, new for every attempt. `respace` is true only
   * in the rerun after `RespaceNeeded` (and in every later retry of that call). A handler takes
   * its key limit, jitter and randomness from here, never from configuration or `crypto`.
   */
  readonly order: OrderContext;
}

export interface OrderContext {
  readonly respace: boolean;
  /** `orderKeyMaxLength`: 128 unless a test injects a smaller one. */
  readonly maxKeyLength: number;
  /** A key's random jitter suffix (`jitterFrom` of a random integer). */
  jitter(): string;
  /** An integer in `[0, bound)`. */
  random(bound: number): number;
}

/**
 * What a handler returns: the output's input side. For an operation that declares `skips` it
 * leaves out `skipped`, which only the executor fills (a type error here, `INTERNAL` at run time).
 */
export type HandlerReturn<Op extends AnyOperation> = Op extends { readonly skips: OperationSkips }
  ? Omit<z.input<Op['output']>, 'skipped'>
  : z.input<Op['output']>;

export interface Handler<Op extends AnyOperation = AnyOperation> {
  readonly op: Op;
  /** Returns data shaped like `op.output`; the executor validates it before commit. */
  run(ctx: HandlerContext, input: ParsedInputOf<Op>): Promise<HandlerReturn<Op>>;
}

/** Declares the server handler of an operation: `export default handler(teamUpdate, async (ctx, input) => …)`. */
export function handler<Op extends AnyOperation>(
  op: Op,
  run: (ctx: HandlerContext, input: ParsedInputOf<Op>) => Promise<HandlerReturn<Op>>,
): Handler<Op> {
  return { op, run };
}

/**
 * Read helpers over the handler's transaction. `client` is the same connection, for the
 * reference resolvers that list filters use.
 */
export function queryHelpers(
  tx: NodePgDatabase,
  client: Queryable,
  actor: Actor,
  now: Date,
): QueryHelpers {
  const listContext = {
    tx,
    client,
    actor,
    // Users' time zones arrive with user settings (PLAN-001); until then "today" is UTC's.
    filterContext: { now: now.getTime(), timeZone: 'UTC', me: actor.userId ?? null },
  };
  return {
    async get(model, id) {
      const { table, teamColumn } = SYNCED_MODELS[model];
      const visible = and(eq(table.id, id), visibleTo(actor, table.syncGroups, teamColumn));
      const [row] = await tx.select().from(table).where(visible).limit(1);
      return row;
    },
    where: (model, args) => whereQuery(listContext, model, args),
    list: (model, args) => listQuery(listContext, model, args),
    count: (model, args) => countQuery(listContext, model, args),
    groupBy: (model, args) => groupByQuery(listContext, model, args),
  };
}
