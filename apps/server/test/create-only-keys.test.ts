// SPEC-060 §5.6, AC-25, E22 and E23 (PLAN-060 S2): a key with only Create permissions gets only
// the fields `createOnlyFields` lists, no `lastSyncId`, and one fixed message per error code for
// every error from step 7 onwards. Unit tests: the executor runs against a scripted connection
// (no Postgres), with fixture operations shaped like `issue.create` and `comment.create`.
//
// The expected answers are written out here by hand, never taken from `create-only.ts`.
import { propertyParameters } from '@surface/config/properties';
import { TeamRef, systemActor, userActor, type Actor, type ApiKeyScope } from '@surface/domain';
import {
  createRegistry,
  defineOperation,
  skippedSchema,
  type AnyOperation,
} from '@surface/operations';
import fc from 'fast-check';
import Fastify from 'fastify';
import { pino } from 'pino';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Pool } from '../src/db/pool.js';
import { handler, type Handler, type HandlerContext } from '../src/executor/context.js';
import {
  ERROR_CODES,
  HTTP_STATUS,
  RespaceNeeded,
  SurfaceError,
  type ErrorCode,
} from '../src/executor/errors.js';
import {
  createExecutor,
  type ExecuteResult,
  type Executor,
  type ExecuteOptions,
} from '../src/executor/execute.js';
import type { RateLimiter } from '../src/executor/rate-limit.js';
import type { TransactionRepo } from '../src/sync/repo.js';
import { registerOpsRoutes } from '../src/http/ops.js';
import { Lifecycle } from '../src/lifecycle.js';
import { captureLogs } from './helpers.js';

// ---------------------------------------------------------------------------------------------
// Fixtures

/** Every stored value that must never reach a key that can't read carries this word. */
const LEAK = 'LEAK';

const ISSUE_FIELDS = ['id', 'identifier', 'url'] as const;
const COMMENT_FIELDS = ['id'] as const;

const issueOutput = z.object({
  id: z.string(),
  identifier: z.string(),
  url: z.string(),
  title: z.string(),
  assignee: z.object({ name: z.string(), email: z.string() }).nullable(),
  labels: z.array(z.object({ name: z.string() })),
});
const commentOutput = z.object({
  id: z.string(),
  issue: z.object({ id: z.string(), identifier: z.string() }),
  body: z.string(),
});

const input = z.object({ team: TeamRef.optional(), scenario: z.string().optional() });

const createIssue = defineOperation({
  name: 'issue.create',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Create an issue (fixture)',
  description: 'Test fixture shaped like issue.create: a Create permission and createOnlyFields.',
  keywords: ['create issue', 'new issue'],
  input,
  output: issueOutput,
  permission: (p) => p.any(),
  destructive: false,
  createKeyPermission: 'create_issues',
  createOnlyFields: ISSUE_FIELDS,
  examples: [{}],
});
const createComment = defineOperation({
  name: 'comment.create',
  kind: 'mutation',
  domain: 'comment',
  summary: 'Comment on an issue (fixture)',
  description: 'Test fixture shaped like comment.create: a Create permission and createOnlyFields.',
  keywords: ['comment on issue', 'add a comment'],
  input,
  output: commentOutput,
  permission: (p) => p.any(),
  destructive: false,
  createKeyPermission: 'create_comments',
  createOnlyFields: COMMENT_FIELDS,
  examples: [{}],
});
/** A query a reading key may run, to show that nothing changes for it. */
const getIssue = defineOperation({
  name: 'issue.get',
  kind: 'query',
  domain: 'issue',
  summary: 'Get an issue (fixture)',
  description: 'Test fixture: a query.',
  keywords: ['get issue', 'show issue'],
  input,
  output: issueOutput,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}],
});

/** What `issue.create` would return for the issue it made: the new fields, then stored data. */
const newIssue = (): z.input<typeof issueOutput> => ({
  id: 'new-issue-id',
  identifier: 'ENG-41',
  url: 'https://surface.example.com/issue/ENG-41/new',
  title: `${LEAK} title`,
  assignee: { name: `${LEAK} Sam Stored`, email: `${LEAK}@stored.example` },
  labels: [{ name: `${LEAK} Size/Small` }],
});
const newComment = (): z.input<typeof commentOutput> => ({
  id: 'new-comment-id',
  issue: { id: 'i1', identifier: `${LEAK}-ENG-7` },
  body: `${LEAK} body`,
});

/** The errors the real resolvers and handlers give, with the stored values in their text. */
const FAILURES: Readonly<Record<string, () => Error>> = {
  'ambiguous-user': () =>
    new SurfaceError(
      'INVALID_INPUT',
      `2 users match "sam". Use the email or the user id instead. (${LEAK} Sam Stored)`,
      {
        issues: [{ path: ['assignee'], message: `${LEAK} 2 users match "sam"` }],
        candidates: [
          { id: 'u2', label: `${LEAK} Sam Stored (sam@stored.example)` },
          { id: 'u3', label: `${LEAK} Sam Other (sam@other.example)` },
        ],
      },
    ),
  'deactivated-user': () =>
    new SurfaceError(
      'INVALID_INPUT',
      `${LEAK} Sam Stored is deactivated. Choose an active user, or reactivate them first.`,
      { issues: [{ path: ['assignee'], message: `${LEAK} Sam Stored is deactivated` }] },
    ),
  'ambiguous-label': () =>
    new SurfaceError(
      'INVALID_INPUT',
      `2 labels named 'Small': ${LEAK} Size/Small, ${LEAK} Scope/Small. Use Group/Label or the label id.`,
      {
        issues: [{ path: ['labels', 0], message: `${LEAK} Size/Small` }],
        candidates: [
          { id: 'l1', label: `${LEAK} Size/Small` },
          { id: 'l2', label: `${LEAK} Scope/Small` },
        ],
      },
    ),
  'archived-issue': () =>
    new SurfaceError('CONFLICT', `${LEAK} ENG-7 is archived. Restore it to edit it.`),
  'deleted-issue': () =>
    new SurfaceError('CONFLICT', `${LEAK} ENG-7 was deleted. Restore it to edit it.`),
  'hidden-issue': () =>
    new SurfaceError('NOT_FOUND', `Issue "${LEAK}-ENG-9" not found.`, {
      issues: [{ path: ['issue'], message: `${LEAK} not found` }],
    }),
  forbidden: () => new SurfaceError('FORBIDDEN', `${LEAK} Only members of Secret can do this.`),
  'rate-limited': () =>
    new SurfaceError('RATE_LIMITED', `${LEAK} Try again in 7 s.`, { retryAfter: 7 }),
  'foreign-key': () =>
    Object.assign(new Error(`insert violates foreign key "${LEAK}"`), { code: '23503' }),
  internal: () => new Error(`${LEAK} boom password=hunter2`),
};

/** The fixed answer for each code, written out here (SPEC-060 §5.6). */
const FIXED: Readonly<Record<ErrorCode, string>> = {
  INVALID_INPUT:
    "Something in this request can't be used as given. Check the names and ids in it, then try again.",
  UNAUTHENTICATED: "This API key can't be used for this request. Check that it is still valid.",
  UNKNOWN_OPERATION: "This operation doesn't exist, or this API key can't run it.",
  NOT_FOUND: "Something this request refers to wasn't found, or this API key can't see it.",
  FORBIDDEN: "This API key, or the person it belongs to, isn't allowed to do this.",
  CONFLICT:
    'This request conflicts with the current state of the workspace, so it changed nothing. Check it, then try again. If you sent a clientMutationId, use the same one.',
  RATE_LIMITED: 'Too many requests. Try again later.',
  CLIENT_OUTDATED: 'This client is out of date. Update it and try again.',
  INTERNAL: 'Something went wrong. The error has been logged.',
};

// ---------------------------------------------------------------------------------------------
// The scripted connection and the executor around it

interface Script {
  /** How the `clientMutationId` claim goes: a new id, a stored result, or a rival transaction. */
  readonly claim?: 'fresh' | 'replay' | 'concurrent' | 'otherOperation';
  /** The result a replay loads, and the `lastSyncId` stored with it. */
  readonly stored?: unknown;
  /** The operation name stored with a replay (default `issue.create`). */
  readonly storedOperation?: string;
  readonly storedSyncId?: string;
  /** Thrown when the id is claimed (step 6): on every claim, or only on call `claimFailsOn`. */
  readonly claimFails?: Error;
  /**
   * Makes the claim fail inside step 6 without Drizzle wrapping it: the claim's INSERT returns no
   * row, and the SELECT returns a row whose `operation` getter throws this error. Drizzle's
   * `execute` (no fields) returns the driver's rows as they are, so `claim()` reads the getter
   * itself, after Drizzle is out of the way. Use it with `claim: 'replay'`.
   */
  readonly claimReadFails?: Error;
  /**
   * With `claimReadFails` and the default `claim: 'fresh'`: the 1-based claim from which the
   * INSERT returns no row, so the SELECT's throwing getter is read. The claims before it succeed.
   */
  readonly claimReadFailsOn?: number;
  /** The 1-based number of the claim that `claimFails` applies to (the retries start at 1 too). */
  readonly claimFailsOn?: number;
  /** Thrown when the result is recorded (the `UPDATE api_idempotency` at the end of step 11). */
  readonly recordFails?: Error;
  readonly commitFails?: Error;
  /** The pool can't give a connection, or the connection can't `BEGIN`. */
  readonly connectFails?: Error;
  readonly beginFails?: Error;
}

function scriptedPool(script: Script) {
  const seen = {
    connects: 0,
    claims: 0,
    claimReads: 0,
    queries: [] as string[],
    recorded: undefined as { result: unknown; lastSyncId: unknown } | undefined,
  };
  let claimedOperation = 'issue.create';
  const client = {
    query: (query: string | { text: string }, params?: readonly unknown[]) => {
      const text = typeof query === 'string' ? query : query.text;
      seen.queries.push(text);
      if (text.startsWith('BEGIN') && script.beginFails) return Promise.reject(script.beginFails);
      if (text.startsWith('COMMIT') && script.commitFails)
        return Promise.reject(script.commitFails);
      if (text.includes('INSERT INTO api_idempotency')) {
        seen.claims += 1;
        claimedOperation = String(params?.[2]);
        const claimFailsNow =
          script.claimFails !== undefined &&
          (script.claimFailsOn === undefined || script.claimFailsOn === seen.claims);
        if (claimFailsNow) return Promise.reject(script.claimFails);
        const fresh =
          (script.claim ?? 'fresh') === 'fresh' &&
          (script.claimReadFailsOn === undefined || seen.claims < script.claimReadFailsOn);
        return Promise.resolve({ rows: fresh ? [{ one: 1 }] : [], rowCount: fresh ? 1 : 0 });
      }
      if (text.includes('FROM api_idempotency')) {
        const claim = script.claim ?? 'fresh';
        const failure = script.claimReadFails;
        const rows =
          claim === 'concurrent'
            ? []
            : failure !== undefined
              ? [
                  {
                    get operation(): string {
                      seen.claimReads += 1;
                      throw failure;
                    },
                    result: null,
                    last_sync_id: null,
                  },
                ]
              : [
                  {
                    // A replay is stored for the operation being claimed (as the executor made it),
                    // unless the script says another one stored it.
                    operation:
                      script.storedOperation ??
                      (claim === 'otherOperation'
                        ? claimedOperation === 'comment.create'
                          ? 'issue.create'
                          : 'comment.create'
                        : claimedOperation),
                    result: script.stored ?? null,
                    last_sync_id: script.storedSyncId ?? null,
                    // Stored with no groups, so no caller here has lost access since (SPEC-061 §4.7).
                    owner_role: 'member',
                    visible_groups: [],
                  },
                ];
        return Promise.resolve({ rows, rowCount: rows.length });
      }
      if (text.includes('SELECT u.role, u.active')) {
        const row = { role: 'member', active: true, memberships: [], public_teams: [] };
        return Promise.resolve({ rows: [row], rowCount: 1 });
      }
      if (text.includes('UPDATE api_idempotency')) {
        if (script.recordFails) return Promise.reject(script.recordFails);
        seen.recorded = {
          result: typeof params?.[0] === 'string' ? (JSON.parse(params[0]) as unknown) : undefined,
          lastSyncId: params?.[1],
        };
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      // Every reference lookup finds nothing, so a reference is NOT_FOUND.
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
    release() {},
  };
  // Only `connect`, `query` and `release` are used; pg's overloads are more than a stand-in can match.
  const pool = {
    connect: () => {
      if (script.connectFails) return Promise.reject(script.connectFails);
      seen.connects += 1;
      return Promise.resolve(client);
    },
  } as unknown as Pool;
  return { pool, seen };
}

/** A repo that logs nothing and answers a fixed `lastSyncId` when it flushes. */
const FLUSHED_AT = 4242;
const fakeRepo = (): TransactionRepo => {
  const repo = {
    changes: () => [],
    flush: () => Promise.resolve({ lastSyncId: FLUSHED_AT }),
  };
  // The executor reads only `changes` and `flush` from a repo that no handler touches.
  return repo as unknown as TransactionRepo;
};

interface Built {
  readonly executor: Executor;
  readonly registry: ReturnType<typeof createRegistry>;
  readonly seen: ReturnType<typeof scriptedPool>['seen'];
  readonly state: { handled: number; output: () => unknown };
  readonly logs: ReturnType<typeof captureLogs>;
  readonly metrics: Registry;
}

interface BuildOptions {
  readonly script?: Script;
  readonly rate?: RateLimiter;
  readonly retries?: number;
  /** Replaces the operations (to remove `createOnlyFields`, for example). */
  readonly operations?: readonly AnyOperation[];
  /** What the fixture handlers return for a scenario that isn't a failure. */
  readonly output?: () => unknown;
  /** Called first in every handler run, with its context (to see `ctx.order.respace`). */
  readonly onRun?: (ctx: HandlerContext) => void;
}

function build(options: BuildOptions = {}): Built {
  const { pool, seen } = scriptedPool(options.script ?? {});
  const logs = captureLogs();
  const metrics = new Registry();
  const operations = options.operations ?? [createIssue, createComment, getIssue];
  const registry = createRegistry(operations);
  const state = { handled: 0, output: options.output ?? (() => undefined) };
  const handlers: Handler[] = operations.map((op) =>
    handler(op, (ctx, raw) => {
      state.handled += 1;
      options.onRun?.(ctx);
      const { scenario } = input.parse(raw);
      const failure = scenario === undefined ? undefined : FAILURES[scenario];
      if (failure) throw failure();
      const custom = state.output();
      if (custom !== undefined) return Promise.resolve(custom);
      return Promise.resolve(op.name === 'comment.create' ? newComment() : newIssue());
    }),
  );
  const executor = createExecutor({
    pool,
    registry,
    handlers,
    log: pino({ level: 'info' }, logs.stream),
    allowInternal: false,
    metrics,
    syncedModels: [],
    repoFactory: fakeRepo,
    retries: options.retries ?? 1,
    backoff: () => 0,
    ...(options.rate ? { rateLimiter: options.rate } : {}),
  });
  return { executor, registry, seen, state, logs, metrics };
}

const owner = { userId: 'u1', role: 'admin', memberships: [] } as const;
type Permissions = ApiKeyScope['permissions'];

const keyActor = (permissions: Permissions, kind: 'api' | 'mcp' = 'api'): Actor =>
  userActor({
    ...owner,
    via: { kind, apiKey: { id: 'k1', permissions, teamIds: null, allowDestructive: false } },
  });

const ONLY_ISSUES = keyActor(['create_issues']);
const ONLY_COMMENTS = keyActor(['create_comments']);
const BOTH = keyActor(['create_issues', 'create_comments']);

const CORRELATION = 'corr-1';
const run = (
  built: Built,
  name: string,
  args: unknown,
  actor: Actor,
  options: ExecuteOptions = {},
): Promise<ExecuteResult> =>
  built.executor.execute(name, args, actor, { correlationId: CORRELATION, ...options });

/** The failure of an outcome, failing the test when it succeeded. */
function failureOf(outcome: ExecuteResult) {
  if (outcome.ok) throw new Error('Expected a failure, got a result');
  return outcome.error;
}

/** The result of an outcome, failing the test when it failed. */
function successOf(outcome: ExecuteResult) {
  if (!outcome.ok) throw new Error(`Expected a result, got ${outcome.error.code}`);
  return outcome;
}

const FULL_ISSUE_STORED = { ...newIssue() };

/** The `outcome` labels the duration histogram has recorded. */
async function outcomesOf(metrics: Registry): Promise<Set<unknown>> {
  const histogram = (await metrics.getMetricsAsJSON()).find(
    (m) => m.name === 'surface_operation_duration_seconds',
  );
  if (histogram === undefined || !('values' in histogram)) {
    throw new Error('The operation histogram has no values');
  }
  return new Set(histogram.values.map((v) => v.labels['outcome']));
}

/** A promise that is settled from outside, to hold a handler while another call runs. */
function deferred() {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const SERIALIZATION_FAILURE = Object.assign(new Error(`${LEAK} could not serialize`), {
  code: '40001',
});

// ---------------------------------------------------------------------------------------------

describe('results for a key that can only create (SPEC-060 §5.6, AC-25, E22)', () => {
  it('cuts a new issue to id, identifier and url, with no lastSyncId', async () => {
    const built = build();
    const outcome = successOf(await run(built, 'issue.create', {}, ONLY_ISSUES));
    expect(outcome.result).toEqual({
      id: 'new-issue-id',
      identifier: 'ENG-41',
      url: 'https://surface.example.com/issue/ENG-41/new',
    });
    expect(outcome).not.toHaveProperty('lastSyncId');
    expect(JSON.stringify(outcome)).not.toContain(LEAK);
  });

  it('cuts a new comment to its id', async () => {
    const built = build();
    const outcome = successOf(await run(built, 'comment.create', {}, ONLY_COMMENTS));
    expect(outcome.result).toEqual({ id: 'new-comment-id' });
    expect(outcome).not.toHaveProperty('lastSyncId');
    expect(JSON.stringify(outcome)).not.toContain(LEAK);
  });

  it('still stores the full result for a replay, and the real lastSyncId', async () => {
    const built = build();
    await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' });
    expect(built.seen.recorded).toEqual({ result: FULL_ISSUE_STORED, lastSyncId: FLUSHED_AT });
  });

  it('gives the same cut answer to a replay, with the replayed mark and no lastSyncId', async () => {
    const built = build({
      script: { claim: 'replay', stored: FULL_ISSUE_STORED, storedSyncId: '9001' },
    });
    const outcome = successOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(outcome.replayed).toBe(true);
    expect(outcome.result).toEqual({
      id: 'new-issue-id',
      identifier: 'ENG-41',
      url: 'https://surface.example.com/issue/ENG-41/new',
    });
    expect(outcome).not.toHaveProperty('lastSyncId');
    expect(built.state.handled).toBe(0);
  });

  it.each(['new', 'replay'] as const)(
    'applies fields after the cut, on a %s call',
    async (kind) => {
      const built = build(
        kind === 'replay'
          ? { script: { claim: 'replay', stored: FULL_ISSUE_STORED, storedSyncId: '9001' } }
          : {},
      );
      const options = { clientMutationId: 'c1', fields: ['identifier', 'id'] };
      const outcome = successOf(await run(built, 'issue.create', {}, ONLY_ISSUES, options));
      expect(outcome.result).toEqual({ id: 'new-issue-id', identifier: 'ENG-41' });
      expect(outcome).not.toHaveProperty('lastSyncId');
    },
  );

  it('keeps the stored result whole for a replay of an older shape, and cuts what it holds', async () => {
    const stored = { id: 'old', futureField: `${LEAK} later`, nested: { secret: `${LEAK} x` } };
    const built = build({ script: { claim: 'replay', stored } });
    const outcome = successOf(
      await run(built, 'comment.create', {}, ONLY_COMMENTS, { clientMutationId: 'c1' }),
    );
    expect(outcome.result).toEqual({ id: 'old' });
  });

  it('answers {} when a replay holds nothing it may show', async () => {
    for (const stored of [null, 'text', 5, [1, 2], {}]) {
      const built = build({ script: { claim: 'replay', stored } });
      const outcome = successOf(
        await run(built, 'comment.create', {}, ONLY_COMMENTS, { clientMutationId: 'c1' }),
      );
      expect(outcome.result).toEqual({});
    }
  });
});

describe('asking for other fields (SPEC-060 §5.6)', () => {
  it.each(['title', 'assignee.name', 'labels.name', 'nope', '', 'Id', 'id.x'])(
    'refuses %j as INVALID_INPUT, runs nothing and names no other field',
    async (field) => {
      const built = build();
      const error = failureOf(
        await run(built, 'issue.create', {}, ONLY_ISSUES, {
          fields: ['id', field],
          clientMutationId: 'c1',
        }),
      );
      expect(error.code).toBe('INVALID_INPUT');
      expect(error.message).toBe(
        'This API key can only get these fields of issue.create: id, identifier, url. Ask for them, or leave fields out.',
      );
      expect(error.issues).toEqual([{ path: ['fields', 1], message: error.message }]);
      // Nothing ran: no handler, no claim, no transaction at all.
      expect(built.state.handled).toBe(0);
      expect(built.seen.connects).toBe(0);
      expect(built.seen.queries).toEqual([]);
    },
  );

  it('refuses a comment field the same way, for the comment permission', async () => {
    const built = build();
    const error = failureOf(
      await run(built, 'comment.create', {}, ONLY_COMMENTS, { fields: ['body'] }),
    );
    expect(error.message).toBe(
      'This API key can only get these fields of comment.create: id. Ask for them, or leave fields out.',
    );
    expect(built.state.handled).toBe(0);
  });

  it('refuses too many fields without naming any', async () => {
    const built = build();
    const error = failureOf(
      await run(built, 'comment.create', {}, ONLY_COMMENTS, {
        fields: Array.from({ length: 51 }, () => 'id'),
      }),
    );
    expect(error).toMatchObject({ code: 'INVALID_INPUT', message: 'Request at most 50 fields.' });
    expect(built.state.handled).toBe(0);
  });

  it('accepts exactly the listed fields, in any order, and an empty list', async () => {
    const built = build();
    const all = successOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { fields: ['url', 'id', 'identifier'] }),
    );
    expect(Object.keys(all.result as object).sort()).toEqual(['id', 'identifier', 'url']);
    const none = successOf(await run(built, 'issue.create', {}, ONLY_ISSUES, { fields: [] }));
    expect(none.result).toEqual({});
  });

  it('still explains fields to keys that can read, with the output’s own names', async () => {
    const built = build();
    const error = failureOf(
      await run(built, 'issue.create', {}, keyActor(null), { fields: ['nope'] }),
    );
    expect(error.message).toContain('issue.create has no field "nope"');
    expect(error.message).toContain('title');
  });
});

describe('errors for a key that can only create (SPEC-060 §5.6, E23)', () => {
  const stepSevenOn = Object.keys(FAILURES);

  it.each(stepSevenOn)(
    'replaces the %s error from the handler with the fixed one',
    async (name) => {
      const built = build();
      const error = failureOf(await run(built, 'issue.create', { scenario: name }, ONLY_ISSUES));
      // The real code is kept; the message is the fixed one for it; nothing else but the id.
      expect(Object.keys(error).sort()).toEqual(['code', 'correlationId', 'message']);
      expect(error.correlationId).toBe(CORRELATION);
      expect(error.message).toBe(FIXED[error.code]);
      expect(built.state.handled).toBe(1);
    },
  );

  it.each([
    ['ambiguous-user', 'INVALID_INPUT'],
    ['deactivated-user', 'INVALID_INPUT'],
    ['ambiguous-label', 'INVALID_INPUT'],
    ['archived-issue', 'CONFLICT'],
    ['deleted-issue', 'CONFLICT'],
    ['hidden-issue', 'NOT_FOUND'],
    ['forbidden', 'FORBIDDEN'],
    ['rate-limited', 'RATE_LIMITED'],
    ['foreign-key', 'CONFLICT'],
    ['internal', 'INTERNAL'],
  ] as const)('keeps the code of %s: %s', async (name, code) => {
    const built = build();
    const error = failureOf(await run(built, 'comment.create', { scenario: name }, ONLY_COMMENTS));
    expect(error.code).toBe(code);
  });

  it('removes candidates, issues, retryAfter and the operation name', async () => {
    const built = build();
    const ambiguous = failureOf(
      await run(built, 'issue.create', { scenario: 'ambiguous-user' }, ONLY_ISSUES),
    );
    expect(ambiguous).not.toHaveProperty('candidates');
    expect(ambiguous).not.toHaveProperty('issues');
    expect(ambiguous).not.toHaveProperty('operation');
    const limited = failureOf(
      await run(built, 'issue.create', { scenario: 'rate-limited' }, ONLY_ISSUES),
    );
    expect(limited).not.toHaveProperty('retryAfter');
  });

  it('replaces the error of a reference that is not found (step 7)', async () => {
    // `HIDE` is a valid team key (2–5 letters, so step 5 accepts it) that no team has: the real
    // lookup runs at step 7 and finds nothing.
    const built = build();
    const error = failureOf(await run(built, 'issue.create', { team: 'HIDE' }, ONLY_ISSUES));
    expect(error).toEqual({
      code: 'NOT_FOUND',
      message: FIXED.NOT_FOUND,
      correlationId: CORRELATION,
    });
    // It did get as far as step 7: the transaction began, the lookup ran and found nothing, and
    // the handler never ran.
    expect(built.seen.connects).toBe(1);
    expect(built.seen.queries.some((q) => /\bteams?\b/i.test(q))).toBe(true);
    expect(built.state.handled).toBe(0);
  });

  it('replaces the error of a handler that fails the second time, after a retry', async () => {
    const serialization = Object.assign(new Error(`${LEAK} could not serialize`), {
      code: '40001',
    });
    let attempts = 0;
    const built = build({
      output: () => {
        attempts += 1;
        throw serialization;
      },
    });
    const error = failureOf(await run(built, 'issue.create', {}, ONLY_ISSUES));
    expect(attempts).toBe(2);
    expect(error).toEqual({
      code: 'CONFLICT',
      message: FIXED.CONFLICT,
      correlationId: CORRELATION,
    });
  });

  it('keeps the own text of a database error while claiming (step 6), wrapped by Drizzle', async () => {
    // A raw driver error at the claim's INSERT: Drizzle wraps it, so it is an unexpected failure
    // (INTERNAL, E3) from before step 7. The operation name stays, the marker never shows.
    const built = build({
      script: { claimFails: new Error(`${LEAK} connection reset password=x`) },
    });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(error).toEqual({
      code: 'INTERNAL',
      operation: 'issue.create',
      message: FIXED.INTERNAL,
      correlationId: CORRELATION,
    });
    expect(JSON.stringify(error)).not.toContain(LEAK);
    expect(built.state.handled).toBe(0);
  });

  it('replaces a commit failure and a database error', async () => {
    const commit = build({
      script: { commitFails: Object.assign(new Error(`${LEAK} commit`), { code: '23503' }) },
    });
    expect(failureOf(await run(commit, 'issue.create', {}, ONLY_ISSUES))).toEqual({
      code: 'CONFLICT',
      message: FIXED.CONFLICT,
      correlationId: CORRELATION,
    });
    const lost = build({ script: { commitFails: new Error(`${LEAK} connection reset`) } });
    expect(
      failureOf(await run(lost, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' })),
    ).toEqual({ code: 'INTERNAL', message: FIXED.INTERNAL, correlationId: CORRELATION });
  });

  it('replaces a failure to record the result, rolls back, and logs the real error', async () => {
    const built = build({
      script: { recordFails: new Error(`${LEAK} disk full password=hunter2`) },
    });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(error).toEqual({
      code: 'INTERNAL',
      message: FIXED.INTERNAL,
      correlationId: CORRELATION,
    });
    // The handler ran, the record failed, so the transaction was rolled back and never committed.
    expect(built.state.handled).toBe(1);
    expect(built.seen.recorded).toBeUndefined();
    expect(built.seen.queries.some((q) => q.startsWith('COMMIT'))).toBe(false);
    expect(built.seen.queries.some((q) => q.startsWith('ROLLBACK'))).toBe(true);
    // The real error reaches the log, and the real code the log line and the metrics.
    expect(JSON.stringify(built.logs.lines.find((l) => l.msg === 'operation failed'))).toContain(
      'disk full',
    );
    expect(built.logs.lines.find((l) => l.msg === 'operation')).toMatchObject({
      outcome: 'INTERNAL',
    });
    expect(await outcomesOf(built.metrics)).toEqual(new Set(['INTERNAL']));
  });

  it('replaces a commit failure after a replay was loaded', async () => {
    const built = build({
      script: {
        claim: 'replay',
        stored: FULL_ISSUE_STORED,
        commitFails: Object.assign(new Error(`${LEAK} commit`), { code: '23503' }),
      },
    });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(error).toEqual({
      code: 'CONFLICT',
      message: FIXED.CONFLICT,
      correlationId: CORRELATION,
    });
  });

  describe('where a retry or a failed connection leaves the stage', () => {
    const deadlock = () => Object.assign(new Error(`${LEAK} deadlock`), { code: '40P01' });

    it('keeps the own text of a claim that fails on the second attempt, with nothing from the first', async () => {
      let handled = 0;
      const built = build({
        script: { claimFails: deadlock(), claimFailsOn: 2 },
        output: () => {
          handled += 1;
          throw SERIALIZATION_FAILURE;
        },
      });
      const error = failureOf(
        await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
      );
      // Attempt 1 reached step 7 and failed with 40001, attempt 2 failed while claiming (step 6),
      // and the retries ran out: the transaction code's own text, not the fixed one.
      expect(error).toEqual({
        code: 'CONFLICT',
        operation: 'issue.create',
        message: 'This changed at the same time as another update. Try again.',
        correlationId: CORRELATION,
      });
      expect(handled).toBe(1);
      expect(built.seen.claims).toBe(2);
    });

    it('gives the fixed message when the last attempt reaches step 7 and the retries run out', async () => {
      let handled = 0;
      const built = build({
        // Attempt 1 fails while claiming (step 6), attempt 2 claims and then fails in the handler.
        script: { claimFails: deadlock(), claimFailsOn: 1 },
        output: () => {
          handled += 1;
          throw SERIALIZATION_FAILURE;
        },
      });
      const error = failureOf(
        await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
      );
      expect(error).toEqual({
        code: 'CONFLICT',
        message: FIXED.CONFLICT,
        correlationId: CORRELATION,
      });
      expect(handled).toBe(1);
      expect(built.seen.claims).toBe(2);
      expect(built.seen.recorded).toBeUndefined();
    });

    it.each([
      ['no connection', { connectFails: new Error(`${LEAK} pool exhausted`) }],
      ['a BEGIN that fails', { beginFails: new Error(`${LEAK} connection reset`) }],
    ] as const)('gives the normal INTERNAL, with no details, for %s', async (_, script) => {
      const built = build({ script });
      const error = failureOf(await run(built, 'issue.create', {}, ONLY_ISSUES));
      expect(error).toEqual({
        code: 'INTERNAL',
        operation: 'issue.create',
        message: 'Something went wrong. The error has been logged.',
        correlationId: CORRELATION,
      });
      expect(built.state.handled).toBe(0);
    });

    it('does not share a stage between two calls on one executor', async () => {
      const reached = deferred();
      const release = deferred();
      const built = build({
        output: async () => {
          reached.open();
          await release.promise;
          throw new SurfaceError('INVALID_INPUT', `${LEAK} 2 users match "sam"`, {
            candidates: [{ id: 'u2', label: `${LEAK} Sam Stored` }],
          });
        },
      });
      // Call A gets to step 7 and waits in its handler.
      const first = run(built, 'issue.create', {}, ONLY_ISSUES);
      await reached.promise;
      // Call B fails at step 5 meanwhile: it must keep its own text.
      const second = failureOf(await run(built, 'issue.create', { scenario: 5 }, ONLY_ISSUES));
      expect(second.code).toBe('INVALID_INPUT');
      expect(second.message).toMatch(/^scenario: /);
      expect(second.operation).toBe('issue.create');
      release.open();
      const firstError = failureOf(await first);
      expect(firstError).toEqual({
        code: 'INVALID_INPUT',
        message: FIXED.INVALID_INPUT,
        correlationId: CORRELATION,
      });
    });
  });

  it('gives every error code its fixed message, from step 7 on', async () => {
    expect(Object.keys(FIXED).sort()).toEqual([...ERROR_CODES].sort());
    for (const code of ERROR_CODES) {
      const built = build({
        output: () => {
          throw new SurfaceError(code, `${LEAK} stored value`, {
            issues: [{ path: ['x'], message: `${LEAK} y` }],
            candidates: [{ id: 'a', label: `${LEAK} z` }],
            retryAfter: 9,
          });
        },
      });
      const error = failureOf(await run(built, 'issue.create', {}, BOTH));
      expect(error, code).toEqual({ code, message: FIXED[code], correlationId: CORRELATION });
    }
  });
});

describe('errors from before step 7 keep their text, even with the same code', () => {
  it('keeps INVALID_INPUT from input validation, and replaces the same code from step 7', async () => {
    const built = build();
    const early = failureOf(await run(built, 'issue.create', { scenario: 5 }, ONLY_ISSUES));
    expect(early.code).toBe('INVALID_INPUT');
    expect(early.message).toMatch(/^scenario: /);
    expect(early.issues?.length).toBeGreaterThan(0);
    expect(built.state.handled).toBe(0);
    const late = failureOf(
      await run(built, 'issue.create', { scenario: 'ambiguous-user' }, ONLY_ISSUES),
    );
    expect(late.code).toBe('INVALID_INPUT');
    expect(late.message).toBe(FIXED.INVALID_INPUT);
  });

  it('keeps the text of a reused clientMutationId (a different operation)', async () => {
    const built = build({ script: { claim: 'otherOperation' } });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'dup-1' }),
    );
    expect(error.code).toBe('INVALID_INPUT');
    expect(error.message).toBe(
      'clientMutationId "dup-1" was already used for comment.create. Use a new id for each change.',
    );
    expect(error.issues).toEqual([{ path: ['clientMutationId'], message: error.message }]);
    expect(built.state.handled).toBe(0);
  });

  it('keeps an invalid clientMutationId, a missing permission and a rate limit as they are', async () => {
    const built = build({ rate: { take: () => ({ allowed: false, retryAfterSeconds: 7 }) } });
    const limited = failureOf(await run(built, 'issue.create', {}, ONLY_ISSUES));
    expect(limited).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many requests. Try again in 7 s.',
      retryAfter: 7,
      operation: 'issue.create',
    });

    const plain = build();
    const missing = failureOf(await run(plain, 'comment.create', {}, ONLY_ISSUES));
    expect(missing).toMatchObject({
      code: 'FORBIDDEN',
      message: 'This API key needs the Write or Create comments permission to run comment.create.',
    });
    const badId = failureOf(
      await run(plain, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: '' }),
    );
    expect(badId.code).toBe('INVALID_INPUT');
    expect(badId.message).toMatch(/^clientMutationId must be 1–/);
    expect(plain.seen.connects).toBe(0);
  });

  it('keeps CONFLICT from a claim that raced, and replaces the same code from step 7', async () => {
    const raced = build({ script: { claim: 'concurrent' } });
    const early = failureOf(
      await run(raced, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(early).toMatchObject({
      code: 'CONFLICT',
      message: 'This change was retried at the same time. Try again.',
    });
    const late = failureOf(
      await run(build(), 'issue.create', { scenario: 'archived-issue' }, ONLY_ISSUES, {
        clientMutationId: 'c1',
      }),
    );
    expect(late.code).toBe('CONFLICT');
    expect(late.message).toBe(FIXED.CONFLICT);
  });

  it('keeps CONFLICT after a deadlock while claiming, and replaces it after one in the handler', async () => {
    const deadlock = Object.assign(new Error('deadlock'), { code: '40P01' });
    const claiming = build({ script: { claimFails: deadlock } });
    const early = failureOf(
      await run(claiming, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(early).toMatchObject({
      code: 'CONFLICT',
      message: 'This changed at the same time as another update. Try again.',
    });
    const handling = build({
      output: () => {
        throw deadlock;
      },
    });
    const late = failureOf(await run(handling, 'issue.create', {}, ONLY_ISSUES));
    expect(late.message).toBe(FIXED.CONFLICT);
  });

  it('keeps the unknown-operation answer for a name the key may not know', async () => {
    const built = build();
    const typo = failureOf(await run(built, 'issue.creat', {}, ONLY_ISSUES));
    expect(typo.code).toBe('UNKNOWN_OPERATION');
    expect(typo.message).toBe('Unknown operation "issue.creat". Did you mean issue.create?');
    // It is not told the name of an operation it can't run.
    const other = failureOf(await run(built, 'comment.creat', {}, ONLY_ISSUES));
    expect(other.message).toBe('Unknown operation "comment.creat".');
  });
});

describe('who gets the cut and the fixed errors', () => {
  it.each(['api', 'mcp'] as const)('applies to an %s key', async (kind) => {
    const built = build();
    const ok = successOf(await run(built, 'issue.create', {}, keyActor(['create_issues'], kind)));
    expect(ok.result).toEqual({
      id: 'new-issue-id',
      identifier: 'ENG-41',
      url: 'https://surface.example.com/issue/ENG-41/new',
    });
    const error = failureOf(
      await run(
        built,
        'issue.create',
        { scenario: 'ambiguous-label' },
        keyActor(['create_issues'], kind),
      ),
    );
    expect(error.message).toBe(FIXED.INVALID_INPUT);
  });

  it('applies to Create issues and Create comments separately, and together', async () => {
    const built = build();
    for (const [actor, name, expected] of [
      [ONLY_ISSUES, 'issue.create', ['id', 'identifier', 'url']],
      [ONLY_COMMENTS, 'comment.create', ['id']],
      [BOTH, 'issue.create', ['id', 'identifier', 'url']],
      [BOTH, 'comment.create', ['id']],
    ] as const) {
      const ok = successOf(await run(built, name, {}, actor));
      expect(Object.keys(ok.result as object).sort(), name).toEqual([...expected].sort());
      expect(ok).not.toHaveProperty('lastSyncId');
      const bad = failureOf(await run(built, name, { scenario: 'deleted-issue' }, actor));
      expect(bad.message, name).toBe(FIXED.CONFLICT);
    }
  });

  it('applies the same to the two permissions listed in either order', async () => {
    const built = build();
    const reversed = keyActor(['create_comments', 'create_issues']);
    expect(successOf(await run(built, 'comment.create', {}, reversed)).result).toEqual({
      id: 'new-comment-id',
    });
  });

  const readers: [string, Actor][] = [
    ['a full-access key', keyActor(null)],
    ['a key with Read', keyActor(['read'])],
    ['a key with Write', keyActor(['write'])],
    ['a key with Admin', keyActor(['admin'])],
    ['a key with Write and Create issues', keyActor(['write', 'create_issues'])],
    ['a key with Read and Create issues', keyActor(['read', 'create_issues'])],
    ['a browser session', userActor(owner)],
    ['the system actor', systemActor()],
  ];

  it.each(readers)('changes nothing for %s', async (_, actor) => {
    const built = build();
    const name =
      actor.apiKey?.permissions?.includes('read') === true ? 'issue.get' : 'issue.create';
    if (
      actor.apiKey !== undefined &&
      actor.apiKey.permissions !== null &&
      !actor.apiKey.permissions.some((p) => p === 'write' || p === 'create_issues') &&
      name === 'issue.create'
    ) {
      // Read and Admin can't create: step 3 says so, with the original text.
      expect(failureOf(await run(built, name, {}, actor)).code).toBe('FORBIDDEN');
      return;
    }
    const ok = successOf(await run(built, name, {}, actor));
    expect(ok.result).toEqual(newIssue());
    // A mutation still has the real `lastSyncId` (checked directly: a missing one fails), a query none.
    expect(ok.lastSyncId).toBe(name === 'issue.get' ? undefined : FLUSHED_AT);
    if (name === 'issue.create') {
      const bad = failureOf(await run(built, name, { scenario: 'ambiguous-user' }, actor));
      expect(bad.message).toContain('2 users match "sam"');
      expect(bad.candidates).toHaveLength(2);
      expect(bad.issues).toHaveLength(1);
      expect(bad.operation).toBe('issue.create');
      const fields = failureOf(await run(built, name, {}, actor, { fields: ['nope'] }));
      expect(fields.message).toContain('issue.create has no field "nope"');
    }
  });

  it('gives a replay to a key that can read the whole stored result', async () => {
    const built = build({
      script: { claim: 'replay', stored: FULL_ISSUE_STORED, storedSyncId: '9001' },
    });
    const ok = successOf(
      await run(built, 'issue.create', {}, keyActor(['write']), { clientMutationId: 'c1' }),
    );
    expect(ok.result).toEqual(FULL_ISSUE_STORED);
    expect(ok.lastSyncId).toBe(9001);
  });

  it('refuses a key with an empty list of permissions at step 3, with the original text', async () => {
    const built = build();
    const error = failureOf(await run(built, 'issue.create', {}, keyActor([])));
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'This API key needs the Write or Create issues permission to run issue.create.',
      operation: 'issue.create',
    });
    expect(built.seen.connects).toBe(0);
  });
});

describe('an operation a key that can’t read could run, with no createOnlyFields', () => {
  // `defineOperation` refuses this definition, so it is built by hand: the executor must still
  // fail closed if one ever got into a registry.
  const bare: AnyOperation = { ...createIssue, createOnlyFields: undefined };

  it('is FORBIDDEN at step 3 for such a key, and nothing runs', async () => {
    const built = build({ operations: [bare, createComment] });
    const error = failureOf(await run(built, 'issue.create', {}, ONLY_ISSUES));
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      message:
        "This API key can only create, and issue.create has no fields it may return, so it can't run it.",
    });
    expect(built.state.handled).toBe(0);
    expect(built.seen.connects).toBe(0);
  });

  it('is left out of that key’s catalog and suggestions, and works for a full-access key', async () => {
    const built = build({ operations: [bare, createComment] });
    expect(built.executor.operations(ONLY_ISSUES).map((op) => op.name)).toEqual([]);
    expect(built.executor.operations(BOTH).map((op) => op.name)).toEqual(['comment.create']);
    const typo = failureOf(await run(built, 'issue.creat', {}, ONLY_ISSUES));
    expect(typo.message).not.toContain('issue.create');
    expect(successOf(await run(built, 'issue.create', {}, keyActor(null))).result).toEqual(
      newIssue(),
    );
  });
});

describe('logs and metrics keep the real code (SPEC-060 §5.6)', () => {
  it('records the real outcome of a replaced error in the log line and the histogram', async () => {
    const built = build();
    const error = failureOf(
      await run(built, 'issue.create', { scenario: 'ambiguous-user' }, ONLY_ISSUES),
    );
    expect(error.message).toBe(FIXED.INVALID_INPUT);
    const line = built.logs.lines.find((l) => l.msg === 'operation');
    expect(line).toMatchObject({
      op: 'issue.create',
      actorKind: 'api',
      outcome: 'INVALID_INPUT',
    });
    expect(await outcomesOf(built.metrics)).toEqual(new Set(['INVALID_INPUT']));
  });

  it('logs the details of an internal failure that the key never sees', async () => {
    const built = build();
    const error = failureOf(
      await run(built, 'issue.create', { scenario: 'internal' }, ONLY_ISSUES),
    );
    expect(error).toEqual({
      code: 'INTERNAL',
      message: FIXED.INTERNAL,
      correlationId: CORRELATION,
    });
    const failed = built.logs.lines.find((l) => l.msg === 'operation failed');
    expect(JSON.stringify(failed)).toContain('boom');
    expect(built.logs.lines.find((l) => l.msg === 'operation')).toMatchObject({
      outcome: 'INTERNAL',
    });
  });

  it('records ok for a call that succeeded, and the real code for a refused field', async () => {
    const built = build();
    await run(built, 'issue.create', {}, ONLY_ISSUES);
    await run(built, 'issue.create', {}, ONLY_ISSUES, { fields: ['title'] });
    const outcomes = built.logs.lines.filter((l) => l.msg === 'operation').map((l) => l.outcome);
    expect(outcomes).toEqual(['ok', 'INVALID_INPUT']);
  });
});

describe('over HTTP (SPEC-003 §9)', () => {
  async function post(actor: Actor, body: unknown, script: Script = {}, name = 'issue.create') {
    const built = build({ script });
    const lifecycle = new Lifecycle();
    lifecycle.markReady();
    const app = Fastify();
    registerOpsRoutes(app, {
      executor: built.executor,
      registry: built.registry,
      resolveActor: () => Promise.resolve(actor),
      lifecycle,
      version: '0.0.0',
    });
    try {
      return await app.inject({ method: 'POST', url: `/api/ops/${name}`, payload: body as object });
    } finally {
      await app.close();
    }
  }

  it('sends only the fixed error and adds no header from what it replaced', async () => {
    const response = await post(ONLY_ISSUES, { input: { scenario: 'rate-limited' } });
    expect(response.statusCode).toBe(HTTP_STATUS.RATE_LIMITED);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(response.json()).toEqual({
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: FIXED.RATE_LIMITED,
        correlationId: expect.stringMatching(/\S/) as unknown,
      },
    });
    expect(response.body).not.toContain(LEAK);

    const ambiguous = await post(ONLY_ISSUES, { input: { scenario: 'ambiguous-user' } });
    expect(ambiguous.statusCode).toBe(400);
    expect(Object.keys(ambiguous.json<{ error: object }>().error).sort()).toEqual([
      'code',
      'correlationId',
      'message',
    ]);
    expect(ambiguous.json<{ error: { message: string } }>().error.message).toBe(
      FIXED.INVALID_INPUT,
    );
    expect(ambiguous.body).not.toContain(LEAK);
  });

  it('keeps Retry-After for an error from before step 7', async () => {
    const built = build({ rate: { take: () => ({ allowed: false, retryAfterSeconds: 7 }) } });
    const lifecycle = new Lifecycle();
    lifecycle.markReady();
    const app = Fastify();
    registerOpsRoutes(app, {
      executor: built.executor,
      registry: built.registry,
      resolveActor: () => Promise.resolve(ONLY_ISSUES),
      lifecycle,
      version: '0.0.0',
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/ops/issue.create',
      payload: { input: {} },
    });
    await app.close();
    expect(response.headers['retry-after']).toBe('7');
  });

  it('sends a replay without lastSyncId, with the replayed header', async () => {
    const response = await post(
      ONLY_ISSUES,
      { input: {}, clientMutationId: 'c1' },
      { claim: 'replay', stored: FULL_ISSUE_STORED, storedSyncId: '9001' },
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['idempotent-replayed']).toBe('true');
    expect(response.json()).toEqual({
      ok: true,
      result: {
        id: 'new-issue-id',
        identifier: 'ENG-41',
        url: 'https://surface.example.com/issue/ENG-41/new',
      },
    });
  });

  it('answers a forbidden field before running anything', async () => {
    const response = await post(ONLY_ISSUES, { input: {}, fields: ['title'] });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: { code: string } }>().error.code).toBe('INVALID_INPUT');
    expect(response.body).not.toContain(LEAK);
  });
});

// ---------------------------------------------------------------------------------------------
// Properties (AC-25): every case in every tier, like the other permission and leak properties.

describe('properties (AC-25)', () => {
  /** A word that proves where a value came from: it appears in stored data and nowhere else. */
  const leaky = fc.string({ maxLength: 12 }).map((s) => `${LEAK}-${s}`);
  const leakyValue: fc.Arbitrary<unknown> = fc.oneof(
    leaky,
    fc.constant(null),
    fc.integer(),
    fc.record({ inner: leaky, list: fc.array(leaky, { maxLength: 3 }) }),
    fc.array(leaky, { maxLength: 3 }),
  );
  const RESERVED = new Set(['id', 'identifier', 'url', '__proto__', 'constructor', 'prototype']);
  const extraArb = fc.dictionary(
    fc.string({ minLength: 1, maxLength: 8 }).filter((key) => !RESERVED.has(key)),
    leakyValue,
    { maxKeys: 6 },
  );

  type OpName = 'issue.create' | 'comment.create';
  /** Which operations a set of Create permissions allows, written out by hand. */
  const PERMISSION_SETS: readonly { permissions: Permissions; operations: readonly OpName[] }[] = [
    { permissions: ['create_issues'], operations: ['issue.create'] },
    { permissions: ['create_comments'], operations: ['comment.create'] },
    {
      permissions: ['create_issues', 'create_comments'],
      operations: ['issue.create', 'comment.create'],
    },
    {
      permissions: ['create_comments', 'create_issues'],
      operations: ['issue.create', 'comment.create'],
    },
  ];
  /** The fields each operation may return to such a key, written out by hand (not the code's). */
  const ALLOWED: Record<OpName, readonly string[]> = {
    'issue.create': ['id', 'identifier', 'url'],
    'comment.create': ['id'],
  };
  /** Names a key may never ask for: the other operation's fields, output fields, dotted paths. */
  const REFUSED: Record<OpName, readonly string[]> = {
    'issue.create': [
      'title',
      'assignee',
      'labels',
      'body',
      'issue',
      'comment',
      'assignee.name',
      'id.x',
      '',
      ' id',
      'ID',
      'nope',
      '__proto__',
    ],
    'comment.create': [
      'identifier',
      'url',
      'body',
      'issue',
      'title',
      'issue.id',
      'issue.identifier',
      'id.x',
      '',
      ' id',
      'ID',
      'nope',
      '__proto__',
    ],
  };

  const opArb = fc
    .constantFrom(...PERMISSION_SETS)
    .chain((set) => fc.constantFrom(...set.operations).map((name) => ({ set, name })));

  const callArb = opArb.chain(({ set, name }) =>
    fc.record({
      permissions: fc.constant(set.permissions),
      name: fc.constant(name),
      kind: fc.constantFrom('api' as const, 'mcp' as const),
      replay: fc.boolean(),
      extras: extraArb,
      present: fc.subarray(['id', 'identifier', 'url']),
      // Only fields this operation lists, in any order: a refused one is the next property's job.
      fields: fc.option(fc.shuffledSubarray([...ALLOWED[name]]), { nil: undefined }),
      syncId: fc.integer({ min: 1, max: 1_000_000 }),
    }),
  );

  /** `fields` with at least one refused entry, among allowed ones, in any order. */
  const refusedCallArb = opArb.chain(({ set, name }) =>
    fc
      .record({
        allowed: fc.shuffledSubarray([...ALLOWED[name]]),
        refused: fc.array(
          fc.oneof(
            fc.constantFrom(...REFUSED[name]),
            fc.string({ maxLength: 10 }).filter((text) => !ALLOWED[name].includes(text)),
          ),
          { minLength: 1, maxLength: 4 },
        ),
      })
      .chain(({ allowed, refused }) => {
        const all = [...allowed, ...refused];
        return fc.record({
          permissions: fc.constant(set.permissions),
          name: fc.constant(name),
          kind: fc.constantFrom('api' as const, 'mcp' as const),
          replay: fc.boolean(),
          fields: fc.shuffledSubarray(all, { minLength: all.length, maxLength: all.length }),
        });
      }),
  );

  it('cuts every result, replays included, to the listed fields and leaves out lastSyncId', async () => {
    await fc.assert(
      fc.asyncProperty(callArb, async (c) => {
        const listed = ALLOWED[c.name];
        // What a replay finds stored: the listed fields it has, and anything else.
        const stored: Record<string, unknown> = { ...c.extras };
        for (const field of c.present) stored[field] = `kept-${field}`;
        const built = build(
          c.replay
            ? { script: { claim: 'replay', stored, storedSyncId: String(c.syncId) } }
            : { output: () => (c.name === 'issue.create' ? newIssue() : newComment()) },
        );
        const outcome = successOf(
          await run(built, c.name, {}, keyActor(c.permissions, c.kind), {
            clientMutationId: 'c1',
            ...(c.fields === undefined ? {} : { fields: c.fields }),
          }),
        );
        const wanted = listed.filter((f) => c.fields === undefined || c.fields.includes(f));
        const expected: Record<string, unknown> = {};
        if (c.replay) {
          for (const field of wanted)
            if (c.present.includes(field)) expected[field] = `kept-${field}`;
        } else {
          const full: Record<string, unknown> =
            c.name === 'issue.create' ? newIssue() : newComment();
          for (const field of wanted) expected[field] = full[field];
        }
        expect(outcome.result).toEqual(expected);
        expect(outcome).not.toHaveProperty('lastSyncId');
        expect(JSON.stringify(outcome)).not.toContain(LEAK);
        expect(outcome.replayed === true).toBe(c.replay);
        // What is stored for a replay stays whole.
        if (!c.replay) {
          const full = c.name === 'issue.create' ? newIssue() : newComment();
          expect(built.seen.recorded).toEqual({ result: full, lastSyncId: FLUSHED_AT });
        }
      }),
      propertyParameters({ seed: 60_250, numRuns: 300 }, { full: true }),
    );
  });

  it('refuses any fields that include one it may not return, and runs nothing', async () => {
    await fc.assert(
      fc.asyncProperty(refusedCallArb, async (c) => {
        const allowed = ALLOWED[c.name];
        const first = c.fields.findIndex((field) => !allowed.includes(field));
        // The generator always includes a refused entry: a case without one is a bug in the test.
        expect(first).toBeGreaterThanOrEqual(0);
        const built = build(
          c.replay ? { script: { claim: 'replay', stored: FULL_ISSUE_STORED } } : {},
        );
        const error = failureOf(
          await run(built, c.name, {}, keyActor(c.permissions, c.kind), {
            clientMutationId: 'c1',
            fields: c.fields,
          }),
        );
        const message = `This API key can only get these fields of ${c.name}: ${allowed.join(', ')}. Ask for them, or leave fields out.`;
        expect(error.code).toBe('INVALID_INPUT');
        expect(error.message).toBe(message);
        expect(error.issues).toEqual([{ path: ['fields', first], message }]);
        expect(Object.keys(error).sort()).toEqual([
          'code',
          'correlationId',
          'issues',
          'message',
          'operation',
        ]);
        // Nothing ran: no connection, query, claim, handler call or write.
        expect(built.seen.connects).toBe(0);
        expect(built.seen.queries).toEqual([]);
        expect(built.seen.claims).toBe(0);
        expect(built.seen.recorded).toBeUndefined();
        expect(built.state.handled).toBe(0);
      }),
      propertyParameters({ seed: 60_252, numRuns: 300 }, { full: true }),
    );
  });

  const detailsArb = fc.record(
    {
      issues: fc.array(fc.record({ path: fc.constant(['x']), message: leaky }), { maxLength: 3 }),
      candidates: fc.array(fc.record({ id: fc.constant('c'), label: leaky }), { maxLength: 3 }),
      retryAfter: fc.integer({ min: 1, max: 60 }),
    },
    { requiredKeys: [] },
  );

  it('replaces every error from step 7 on, and keeps every error from before it', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ERROR_CODES),
        leaky,
        detailsArb,
        fc.constantFrom('step6', 'step7', 'step7-after-replay'),
        fc.constantFrom(ONLY_ISSUES, ONLY_COMMENTS, BOTH),
        async (code, message, details, where, actor) => {
          const failure = new SurfaceError(code, message, details);
          const name = actor === ONLY_COMMENTS ? 'comment.create' : 'issue.create';
          const built =
            where === 'step6'
              ? build({ script: { claim: 'replay', claimReadFails: failure } })
              : where === 'step7'
                ? build({
                    output: () => {
                      throw failure;
                    },
                  })
                : build({ script: { claim: 'replay', stored: {}, commitFails: failure } });
          const error = failureOf(await run(built, name, {}, actor, { clientMutationId: 'c1' }));
          if (where === 'step6') {
            // The failure was thrown inside step 6 itself: the claim ran once, `claim()` read the
            // throwing getter once, and the handler never ran. (A failure from the database would
            // be wrapped by Drizzle into INTERNAL; this one reaches `toOperationError` as is.)
            expect(built.seen.claims).toBe(1);
            expect(built.seen.claimReads).toBe(1);
            expect(built.state.handled).toBe(0);
            // The same code, message and details as the executor made them: nothing replaced.
            expect(error).toEqual({
              code,
              operation: name,
              message,
              ...details,
              correlationId: CORRELATION,
            });
          } else {
            expect(error).toEqual({ code, message: FIXED[code], correlationId: CORRELATION });
          }
          // Whatever the caller was told, the log and the metric have the real code.
          expect(built.logs.lines.find((l) => l.msg === 'operation')).toMatchObject({
            outcome: code,
          });
        },
      ),
      propertyParameters({ seed: 60_251, numRuns: 300 }, { full: true }),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// PLAN-060 S2 together with PLAN-022 S5 (`skipped`, SPEC-022 §6.2 item 4). None of these has run.
//
// An operation with `skips` and `createOnlyFields` or `createKeyPermission` can't be defined
// (`defineOperation` refuses it: define.test.ts "skips next to createOnlyFields…" tests that rule
// on its own), and step 3 refuses a key that can't read for an operation with `skips`. So the
// cases below use the normal operations. The last describe builds such an operation by hand, once,
// to test the cut (`restoreSkipped(shaped, cut)`) as the safeguard after those two.

/** An operation with `skips`, shaped like `issue.bulkDelete`: the skip list is the executor's. */
const skipFixture = defineOperation({
  name: 'issue.skipFixture',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Skip fixture (S2 with S5)',
  description:
    'Test fixture: an operation with skips, which a key that can only create may not run.',
  keywords: ['skip fixture', 'bulk fixture'],
  input: z.object({ issues: z.array(z.string()).min(1).max(250) }),
  output: z.object({ done: z.array(z.string()), skipped: skippedSchema }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issues: ['ENG-1'] }],
  skips: { inputKey: 'issues' },
});
const SKIP_INPUT = { issues: ['ENG-1', 'ENG-2'] };
const SKIP_MESSAGE = `${LEAK} hidden issue`;
const SKIPPED_LIST = [{ index: 1, issue: 'ENG-2', code: 'NOT_FOUND', message: SKIP_MESSAGE }];

/** The real executor over `issue.create` and the skip fixture, with a scripted connection. */
function buildWithSkips(script: Script = {}, options: { createAddsSkip?: boolean } = {}) {
  const { pool, seen } = scriptedPool(script);
  const runs = { create: 0, skipFixture: 0 };
  const handlers: Handler[] = [
    handler(createIssue, (ctx) => {
      runs.create += 1;
      if (options.createAddsSkip) {
        ctx.skips.add(0, new SurfaceError('NOT_FOUND', `${LEAK} skip message`), [`${LEAK}path`]);
      }
      return Promise.resolve(newIssue());
    }),
    handler(skipFixture, (ctx) => {
      runs.skipFixture += 1;
      ctx.skips.add(1, new SurfaceError('NOT_FOUND', SKIP_MESSAGE));
      return Promise.resolve({ done: ['ENG-1'] });
    }),
  ];
  const executor = createExecutor({
    pool,
    registry: createRegistry([createIssue, skipFixture]),
    handlers,
    log: pino({ level: 'silent' }),
    allowInternal: false,
    syncedModels: [],
    repoFactory: fakeRepo,
    retries: 1,
    backoff: () => 0,
  });
  return { executor, seen, runs };
}
const exec = (
  built: ReturnType<typeof buildWithSkips>,
  name: string,
  args: unknown,
  actor: Actor,
  options: ExecuteOptions = {},
) => built.executor.execute(name, args, actor, { correlationId: CORRELATION, ...options });

describe('a key that can only create, and an operation with skips (S2 with PLAN-022 S5)', () => {
  // Fails if: the step 3 check were skipped for operations with `skips`, so the handler ran and
  // its skip (with the hidden issue's message) reached the answer.
  it('is refused at step 3, before the handler, the claim and any database work', async () => {
    for (const actor of [ONLY_ISSUES, ONLY_COMMENTS, BOTH]) {
      const built = buildWithSkips();
      const error = failureOf(
        await exec(built, 'issue.skipFixture', SKIP_INPUT, actor, { clientMutationId: 'c1' }),
      );
      expect(error.code).toBe('FORBIDDEN');
      expect(error.correlationId).toBe(CORRELATION);
      expect(JSON.stringify(error)).not.toMatch(/skipped|LEAK|hidden/i);
      expect(built.runs).toEqual({ create: 0, skipFixture: 0 });
      expect(built.seen.connects).toBe(0);
      expect(built.seen.claims).toBe(0);
      expect(built.seen.queries).toEqual([]);
    }
  });

  // Fails if: `knownTo` lists operations by scope alone, naming the operation to a key that can't
  // run it, or a suggestion offered its name.
  it('leaves the operation out of the key’s catalog and suggestions, and keeps it for readers', async () => {
    const built = buildWithSkips();
    expect(built.executor.operations(ONLY_ISSUES).map((op) => op.name)).toEqual(['issue.create']);
    expect(built.executor.operations(BOTH).map((op) => op.name)).toEqual(['issue.create']);
    const names = (actor: Actor) =>
      built.executor
        .operations(actor)
        .map((op) => op.name)
        .sort();
    expect(names(keyActor(null))).toEqual(['issue.create', 'issue.skipFixture']);
    expect(names(keyActor(['write']))).toEqual(['issue.create', 'issue.skipFixture']);
    const typo = failureOf(await exec(built, 'issue.skipFixtur', SKIP_INPUT, ONLY_ISSUES));
    expect(typo.message).not.toContain('skipFixture');
  });
});

describe('a key that can only create, on a replay that holds a skip list (S2 with PLAN-022 S5)', () => {
  /** What an older or foreign row could hold next to the fields: a list, a count, the lot. */
  const withSkipped = (stored: Record<string, unknown>) => ({
    ...stored,
    skipped: [
      { index: 0, issue: `${LEAK}-ENG-1`, code: 'NOT_FOUND', message: `${LEAK} skip`, path: ['x'] },
    ],
    skippedCount: 3,
    lastSyncId: 77,
  });
  const cases = [
    {
      op: 'issue.create',
      actor: ONLY_ISSUES,
      stored: FULL_ISSUE_STORED,
      wholeFields: ISSUE_FIELDS,
    },
    {
      op: 'comment.create',
      actor: ONLY_COMMENTS,
      stored: newComment(),
      wholeFields: COMMENT_FIELDS,
    },
  ] as const;
  const fieldChoices: readonly (readonly string[] | undefined)[] = [
    undefined,
    ['id'],
    ['id', 'url'],
  ];

  // Fails if: the cut ran after `restoreSkipped`, or the replay's stored result was passed on
  // (`outcome.result` instead of `cut`), or `fields` were applied to the uncut result, or the
  // stored `lastSyncId` field or the count came through.
  it.each(cases)(
    'gives $op only its allowed fields, without skipped, a count or lastSyncId, on a new call and a replay',
    async ({ op, actor, stored, wholeFields }) => {
      for (const fields of fieldChoices) {
        // `comment.create` has no `url`: it would be refused, which another test shows.
        if (op === 'comment.create' && fields?.includes('url')) continue;
        const allowed: readonly string[] = fields ?? wholeFields;
        const options = { clientMutationId: 'c1', ...(fields ? { fields: [...fields] } : {}) };
        for (const replay of [false, true]) {
          const built = replay
            ? build({
                script: { claim: 'replay', stored: withSkipped(stored), storedSyncId: '9001' },
              })
            : build();
          const outcome = successOf(await run(built, op, {}, actor, options));
          const answer = outcome.result as Record<string, unknown>;
          expect(Object.keys(answer).sort(), `${op} ${String(fields)} ${replay}`).toEqual(
            [...allowed].sort(),
          );
          expect(outcome).not.toHaveProperty('lastSyncId');
          expect(JSON.stringify(outcome)).not.toMatch(/skipped|skippedCount|lastSyncId|LEAK/);
          expect(built.state.handled).toBe(replay ? 0 : 1);
        }
      }
    },
  );

  // Fails if: `skipped` were added to the fields a key that can't read may ask for.
  it('refuses fields: ["skipped"] before running anything', async () => {
    const built = build({
      script: { claim: 'replay', stored: withSkipped(FULL_ISSUE_STORED) },
    });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, {
        clientMutationId: 'c1',
        fields: ['skipped'],
      }),
    );
    expect(error.code).toBe('INVALID_INPUT');
    expect(JSON.stringify(error)).not.toMatch(/skipped|LEAK/);
    expect(built.state.handled).toBe(0);
    expect(built.seen.connects).toBe(0);
  });
});

describe('a caller who can read gets the whole skipped list after fields (S2 with PLAN-022 S5)', () => {
  // A signed-in user is covered by skipped-output.test.ts ("has the whole list with the reference
  // as sent…", "comes after fields…" and "skipped in a clientMutationId replay"). These add a key
  // that can read, where S2's cut and the stored `lastSyncId` are in play.
  const readers = [
    ['a full-access key', keyActor(null)],
    ['a write key', keyActor(['write'])],
    ['an MCP key with full access', keyActor(null, 'mcp')],
  ] as const;

  // Fails if: the cut treated any key as one that can't read (dropping `done` or `skipped`, or
  // `lastSyncId`), or `restoreSkipped` got a result without `skipped`, or ran before `fields`.
  it.each(readers)(
    '%s: new call, skipped after fields, stored whole, with lastSyncId',
    async (_label, actor) => {
      const built = buildWithSkips();
      const outcome = successOf(
        await exec(built, 'issue.skipFixture', SKIP_INPUT, actor, {
          clientMutationId: 'c1',
          fields: ['done'],
        }),
      );
      expect(outcome.result).toEqual({ done: ['ENG-1'], skipped: SKIPPED_LIST });
      expect(outcome.lastSyncId).toBe(FLUSHED_AT);
      expect(built.seen.recorded).toEqual({
        result: { done: ['ENG-1'], skipped: SKIPPED_LIST },
        lastSyncId: FLUSHED_AT,
      });
    },
  );

  // Fails if: a replay's `skipped` were taken from the shaped result (dropped by `fields`) or
  // from `ctx.skips` (empty on a replay), or the cut ran for a key that can read.
  it.each(readers)(
    '%s: replay, with and without fields, without running the handler',
    async (_label, actor) => {
      const stored = { done: ['ENG-1'], skipped: SKIPPED_LIST };
      for (const fields of [undefined, ['done'], ['skipped'], ['done', 'skipped']]) {
        const built = buildWithSkips({
          claim: 'replay',
          stored,
          storedOperation: 'issue.skipFixture',
          storedSyncId: '9001',
        });
        const outcome = successOf(
          await exec(built, 'issue.skipFixture', SKIP_INPUT, actor, {
            clientMutationId: 'c1',
            ...(fields ? { fields } : {}),
          }),
        );
        expect(outcome.replayed).toBe(true);
        expect(outcome.lastSyncId).toBe(9001);
        expect(outcome.result).toMatchObject({ skipped: SKIPPED_LIST });
        if (fields === undefined || fields.includes('done')) {
          expect(outcome.result).toMatchObject({ done: ['ENG-1'] });
        }
        expect(built.runs.skipFixture).toBe(0);
      }
    },
  );
});

describe('a create-only operation whose handler reports a skip (S2 with PLAN-022 S5)', () => {
  // Fails if: the skip fault were raised after the error stage was left at "before step 7", or the
  // executor put the skip's message or path into the error, or the fixed message weren't used for
  // INTERNAL, or the handler's change were committed.
  it('fails with the fixed INTERNAL message, shows no skip message or path, and commits nothing', async () => {
    const built = buildWithSkips({}, { createAddsSkip: true });
    const error = failureOf(
      await exec(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(error).toEqual({
      code: 'INTERNAL',
      message: FIXED.INTERNAL,
      correlationId: CORRELATION,
    });
    expect(JSON.stringify(error)).not.toMatch(/skip|LEAK|path/i);
    expect(built.runs.create).toBe(1);
    // The scripted connection shows the rollback and that no result was recorded or committed.
    expect(built.seen.recorded).toBeUndefined();
    expect(built.seen.queries.some((q) => q.startsWith('COMMIT'))).toBe(false);
    expect(built.seen.queries.some((q) => q.startsWith('ROLLBACK'))).toBe(true);
  });

  // Fails if: the same fault from a caller who can read stopped being a fault (a skip silently
  // dropped), which would also hide the control for the test above.
  it('is the same fault for a caller who can read, so the fixed message is the key’s only difference', async () => {
    const built = buildWithSkips({}, { createAddsSkip: true });
    const error = failureOf(await exec(built, 'issue.create', {}, keyActor(null)));
    expect(error.code).toBe('INTERNAL');
    expect(error.message).toBe(FIXED.INTERNAL);
  });
});

describe('the cut protects skipped even if an operation had both (S2 with PLAN-022 S5)', () => {
  // `defineOperation` refuses an operation with `skips` next to `createOnlyFields` or
  // `createKeyPermission`, and step 3 refuses a key that can't read for an operation with `skips`
  // but no `createOnlyFields`. This one is built by hand, like `bare` above, so the first rule is
  // bypassed on purpose: the test checks the next safeguard (the cut), in case that rule ever
  // breaks. It is spread from an operation `defineOperation` accepted, and `createRegistry`
  // doesn't re-check.
  const handmade: AnyOperation = {
    ...createIssue,
    name: 'issue.skipCreateHandmade',
    input: z.object({ issues: z.array(z.string()).min(1).max(250) }),
    output: z.object({ id: z.string(), note: z.string(), skipped: skippedSchema }),
    createOnlyFields: ['id'],
    skips: { inputKey: 'issues' },
  };
  const HAND_STORED = { id: 'hand-1', note: `${LEAK} note`, skipped: SKIPPED_LIST };

  function buildHand(script: Script = {}) {
    const { pool, seen } = scriptedPool(script);
    const runs = { count: 0 };
    const executor = createExecutor({
      pool,
      registry: createRegistry([handmade]),
      handlers: [
        handler(handmade, (ctx) => {
          runs.count += 1;
          ctx.skips.add(1, new SurfaceError('NOT_FOUND', SKIP_MESSAGE));
          return Promise.resolve({ id: 'hand-1', note: `${LEAK} note` });
        }),
      ],
      log: pino({ level: 'silent' }),
      allowInternal: false,
      syncedModels: [],
      repoFactory: fakeRepo,
      retries: 1,
      backoff: () => 0,
    });
    return { executor, seen, runs };
  }
  const call = (built: ReturnType<typeof buildHand>, actor: Actor, fields?: string[]) =>
    built.executor.execute(handmade.name, SKIP_INPUT, actor, {
      correlationId: CORRELATION,
      clientMutationId: 'c1',
      ...(fields ? { fields } : {}),
    });
  const replayScript: Script = {
    claim: 'replay',
    stored: HAND_STORED,
    storedOperation: handmade.name,
    storedSyncId: '9001',
  };

  // Fails if step 13 passed `outcome.result` instead of `cut` to `restoreSkipped`: `outcome.result`
  // is the stored or fresh whole output, which has `skipped`, so `restoreSkipped(shaped, outcome.
  // result)` would add `{ skipped }` to `{ id }`. With `cut` (only `id`, from `createOnlyView`)
  // there is no `skipped` to copy. It also fails if the cut were dropped, or if `lastSyncId` leaked.
  it.each([undefined, ['id']])(
    'gives a key that can only create just id, on a new call and a replay (fields %j)',
    async (fields) => {
      // New call: the handler ran, and what was stored for replays holds skipped and its message.
      const fresh = buildHand();
      const created = successOf(await call(fresh, ONLY_ISSUES, fields));
      expect(fresh.runs.count).toBe(1);
      expect(fresh.seen.recorded).toEqual({
        result: { id: 'hand-1', note: `${LEAK} note`, skipped: SKIPPED_LIST },
        lastSyncId: FLUSHED_AT,
      });
      expect(created.result).toEqual({ id: 'hand-1' });
      expect(created).not.toHaveProperty('lastSyncId');
      expect(JSON.stringify(created)).not.toMatch(/skipped|LEAK|lastSyncId|hidden/);

      // Replay: the stored result has skipped and the marker, and the handler doesn't run.
      expect(JSON.stringify(replayScript.stored)).toContain(SKIP_MESSAGE);
      const again = buildHand(replayScript);
      const replayed = successOf(await call(again, ONLY_ISSUES, fields));
      expect(again.runs.count).toBe(0);
      expect(replayed.replayed).toBe(true);
      expect(replayed.result).toEqual({ id: 'hand-1' });
      expect(replayed).not.toHaveProperty('lastSyncId');
      expect(JSON.stringify(replayed)).not.toMatch(/skipped|LEAK|lastSyncId|hidden/);
    },
  );

  // The control: the same operation works, and the whole list comes back after `fields`, for a
  // caller who can read. Without it a pass above could mean the operation never ran.
  it.each([
    ['a full-access key', keyActor(null)],
    ['a write key', keyActor(['write'])],
  ] as const)(
    'gives %s the whole skipped list after fields, new call and replay',
    async (_l, actor) => {
      for (const fields of [undefined, ['id']]) {
        const expected =
          fields === undefined
            ? { id: 'hand-1', note: `${LEAK} note`, skipped: SKIPPED_LIST }
            : { id: 'hand-1', skipped: SKIPPED_LIST };
        const fresh = buildHand();
        const created = successOf(await call(fresh, actor, fields));
        expect(fresh.runs.count).toBe(1);
        expect(created.result).toEqual(expected);
        expect(created.lastSyncId).toBe(FLUSHED_AT);

        const again = buildHand(replayScript);
        const replayed = successOf(await call(again, actor, fields));
        expect(again.runs.count).toBe(0);
        expect(replayed.result).toEqual(expected);
        expect(replayed.lastSyncId).toBe(9001);
      }
    },
  );
});

// ---------------------------------------------------------------------------------------------
// PLAN-020 S5 (`RespaceNeeded`, SPEC-003 §6 step 6, E5) together with PLAN-060 S2: a rerun starts
// again at step 6, so the error stage must start again with it.

describe('reruns after RespaceNeeded for a key that can only create (S2 with PLAN-020 S5)', () => {
  const count = (queries: readonly string[], word: string) =>
    queries.filter((q) => q.startsWith(word)).length;

  /** A handler that throws `RespaceNeeded` (with the marker in its message) on its first `n` runs. */
  const throwing = (n: number) => {
    const modes: boolean[] = [];
    const onRun = (ctx: HandlerContext) => {
      const run = modes.length;
      modes.push(ctx.order.respace);
      if (run < n) throw new RespaceNeeded(`${LEAK} the order of ENG-7 needs re-spacing`);
    };
    return { modes, onRun };
  };

  // Fails if: the rerun answered from the first attempt, the cut or `lastSyncId` handling were
  // skipped for the rerun, the first attempt weren't rolled back, or the result were recorded twice.
  it.each([
    ['issue.create', ONLY_ISSUES, ['id', 'identifier', 'url']],
    ['comment.create', ONLY_COMMENTS, ['id']],
  ] as const)(
    'gives %s only its allowed fields after one rerun, rolled back once, recorded once',
    async (name, actor, allowed) => {
      const { modes, onRun } = throwing(1);
      const built = build({ onRun });
      const outcome = successOf(await run(built, name, {}, actor, { clientMutationId: 'c1' }));
      expect(Object.keys(outcome.result as object).sort()).toEqual([...allowed].sort());
      expect(outcome).not.toHaveProperty('lastSyncId');
      expect(JSON.stringify(outcome)).not.toContain(LEAK);
      // The handler ran twice: first normally, then in re-space mode.
      expect(modes).toEqual([false, true]);
      expect(built.state.handled).toBe(2);
      // Two transactions: the first rolled back, the second committed.
      expect(count(built.seen.queries, 'BEGIN')).toBe(2);
      expect(count(built.seen.queries, 'ROLLBACK')).toBe(1);
      expect(count(built.seen.queries, 'COMMIT')).toBe(1);
      // The id was claimed once per attempt, and only the second attempt recorded a result.
      expect(built.seen.claims).toBe(2);
      // (Drizzle's raw SQL starts with whitespace, so match inside the text.)
      expect(built.seen.queries.filter((q) => q.includes('UPDATE api_idempotency'))).toHaveLength(
        1,
      );
      const stored = name === 'issue.create' ? newIssue() : newComment();
      expect(built.seen.recorded).toEqual({ result: stored, lastSyncId: FLUSHED_AT });
    },
  );

  // Fails if: the second `RespaceNeeded` were shown as it is (its message, or the operation name)
  // because the stage was reset after the rerun or `reachedStep7()` weren't called in it, or if the
  // logs and metric lost the real code.
  it('answers exactly the fixed INTERNAL error when it is thrown twice, and logs the real code', async () => {
    const { modes, onRun } = throwing(2);
    const built = build({ onRun });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(error).toEqual({
      code: 'INTERNAL',
      message: FIXED.INTERNAL,
      correlationId: CORRELATION,
    });
    expect(JSON.stringify(error)).not.toContain(LEAK);
    expect(modes).toEqual([false, true]);
    expect(built.seen.recorded).toBeUndefined();
    expect(count(built.seen.queries, 'COMMIT')).toBe(0);
    expect(built.logs.lines.find((l) => l.msg === 'operation')).toMatchObject({
      outcome: 'INTERNAL',
    });
    expect(await outcomesOf(built.metrics)).toEqual(new Set(['INTERNAL']));
  });

  // Fails if: `stage.attempt()` were removed. The first attempt reached step 7, so without the
  // reset the second attempt's claim error (from before step 7) would still count as "from step 7"
  // and be replaced by the fixed message, and the `toEqual` below would not hold.
  it('keeps the own text of a claim error in the rerun, which never reached step 7', async () => {
    const failure = new SurfaceError('INVALID_INPUT', `${LEAK} this clientMutationId is odd`, {
      issues: [{ path: ['clientMutationId'], message: `${LEAK} odd` }],
    });
    const { modes, onRun } = throwing(1);
    const built = build({ script: { claimReadFails: failure, claimReadFailsOn: 2 }, onRun });
    const error = failureOf(
      await run(built, 'issue.create', {}, ONLY_ISSUES, { clientMutationId: 'c1' }),
    );
    expect(error).toEqual({
      code: 'INVALID_INPUT',
      operation: 'issue.create',
      message: failure.message,
      issues: [{ path: ['clientMutationId'], message: `${LEAK} odd` }],
      correlationId: CORRELATION,
    });
    // Attempt 1 ran its handler and was rolled back; attempt 2 stopped in its claim.
    expect(modes).toEqual([false]);
    expect(built.seen.claims).toBe(2);
    expect(built.seen.claimReads).toBe(1);
    expect(count(built.seen.queries, 'ROLLBACK')).toBe(2);
    expect(built.seen.recorded).toBeUndefined();
  });
});
