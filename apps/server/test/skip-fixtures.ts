/**
 * Fixtures for the skip channel tests (PLAN-022 S5): two fixture operations that declare `skips`,
 * and a scripted connection that stands in for Postgres (no database; the real `jsonb` half is
 * shown by the held integration runs). The executor under test is the real `createExecutor`.
 */
import { userActor } from '@surface/domain';
import { createRegistry, defineOperation, skippedSchema } from '@surface/operations';
import { pino } from 'pino';
import { z } from 'zod';
import type { Pool } from '../src/db/pool.js';
import { handler, type HandlerContext } from '../src/executor/context.js';
import { createExecutor, type ExecutorDeps } from '../src/executor/execute.js';

export const ME = userActor({ userId: 'u1', role: 'member', memberships: [], sessionId: 's1' });
export const ORIGIN = { clientId: '0190a0c0-0000-7000-8000-000000000001', seq: 1 };

/** `issues: string[]` form (`issue.bulkDelete`-like). The output requires `skipped`. */
export const bulkIssues = defineOperation({
  name: 'issue.skipFixture',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Skip fixture over issues',
  description: 'Test fixture: reports the skips a test script gives it.',
  keywords: ['skip fixture', 'bulk fixture'],
  input: z.object({ issues: z.array(z.string()).min(1).max(250) }),
  output: z.object({
    done: z.array(z.string()),
    skipped: skippedSchema,
    note: z.string().optional(),
  }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issues: ['ENG-1'] }],
  skips: { inputKey: 'issues' },
});

/** `updates: {issue}[]` form (`issue.bulkUpdate`-like). */
export const bulkUpdates = defineOperation({
  name: 'issue.skipUpdatesFixture',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Skip fixture over updates',
  description: 'Test fixture: reports the skips a test script gives it.',
  keywords: ['skip fixture', 'bulk updates fixture'],
  input: z.object({
    updates: z
      .array(z.object({ issue: z.string() }))
      .min(1)
      .max(250),
  }),
  output: z.object({ updated: z.array(z.string()), skipped: skippedSchema }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ updates: [{ issue: 'ENG-1' }] }],
  skips: { inputKey: 'updates' },
});

/** An operation WITHOUT `skips` whose output has an ordinary field called `skipped`. */
export const plainSkipped = defineOperation({
  name: 'issue.plainSkippedFixture',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Plain skipped field fixture',
  description: 'Test fixture: an operation whose own output field is called skipped.',
  keywords: ['plain fixture', 'skipped field'],
  input: z.object({}),
  output: z.object({ skipped: z.number(), other: z.string() }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}],
});

/**
 * An operation that declares `skips` AND `secretOutput` (a link shown once). No real operation is
 * both; this one pins what keeps the link, and the skips beside it, out of stored results: the
 * executor refuses it on the sync path and stores no output of it for a replay.
 */
export const secretSkips = defineOperation({
  name: 'issue.secretSkipFixture',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Secret and skips fixture',
  description: 'Test fixture: an operation with a secret output that also declares skips.',
  keywords: ['secret fixture', 'skips fixture'],
  input: z.object({ issues: z.array(z.string()).min(1).max(250) }),
  output: z.object({ url: z.string(), skipped: skippedSchema }),
  permission: (p) => p.any(),
  destructive: false,
  sessionOnly: true,
  secretOutput: { replayMessage: 'The link was shown once. Create a new one.' },
  examples: [{ issues: ['ENG-1'] }],
  skips: { inputKey: 'issues' },
});

export interface Script {
  /** `failCommits`: how many COMMITs fail as serialization failures (the transaction reruns). */
  readonly failCommits?: number;
  readonly clientOwner?: string;
  /** The caller's memberships as the database has them when a change has run (SPEC-061 §4.7). */
  readonly memberships?: () => readonly { teamId: string; private: boolean }[];
  /** Per `UPDATE client_mutations` (a stored result), in order: an error to fail it with. */
  readonly recordFailures?: readonly (Error | undefined)[];
}

/** What the scripted connection saw and stored. */
export interface Scripted {
  readonly pool: Pool;
  readonly log: string[];
  /** Every `recordResult` argument (parsed), in order. */
  readonly recorded: unknown[];
  /** Every `record` (idempotency) argument, parsed. */
  readonly idempotencyStored: unknown[];
  /** The idempotency row as stored, or `undefined` before any claim. */
  idempotencyRow(): IdempotencyRow | undefined;
  /** Makes the stored row look like one from before migration 0022. */
  forgetAccess(): void;
}

interface IdempotencyRow {
  readonly operation: string;
  readonly result: unknown;
  readonly input_hash: unknown;
  readonly owner_role: unknown;
  readonly visible_groups: unknown;
}

function textOf(query: unknown): string {
  const text: unknown = typeof query === 'string' ? query : Reflect.get(Object(query), 'text');
  return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
}

function valuesOf(query: unknown, values: unknown): unknown[] {
  if (Array.isArray(values)) return values;
  const own: unknown =
    typeof query === 'object' && query !== null ? Reflect.get(query, 'values') : [];
  return Array.isArray(own) ? own : [];
}

/**
 * One connection that answers the executor's own statements: the sync ledger (`client_mutations`,
 * stored results are replayed from what `recordResult` wrote) and the idempotency table.
 */
export function scriptedPool(script: Script = {}): Scripted {
  const log: string[] = [];
  const recorded: unknown[] = [];
  const idempotencyStored: unknown[] = [];
  const results = new Map<string, unknown>();
  let lastSeq = 0;
  let idempotency: IdempotencyRow | undefined;
  let failures = script.failCommits ?? 0;
  let recordCalls = 0;
  // Like Postgres: a ROLLBACK undoes what the transaction wrote, a ROLLBACK TO what the savepoint
  // did, so a retried attempt (a failed COMMIT, then BEGIN again) sees the ledger as it was.
  const snapshot = () => ({
    lastSeq,
    results: new Map(results),
    idempotency,
    recorded: recorded.length,
    stored: idempotencyStored.length,
  });
  let transaction = snapshot();
  let savepoint = transaction;
  const restore = (state: ReturnType<typeof snapshot>) => {
    lastSeq = state.lastSeq;
    results.clear();
    for (const [seq, result] of state.results) results.set(seq, result);
    idempotency = state.idempotency;
    recorded.length = state.recorded;
    idempotencyStored.length = state.stored;
  };
  const client = {
    query(query: unknown, values?: unknown) {
      const text = textOf(query);
      const params = valuesOf(query, values);
      log.push(text.split(' ').slice(0, 2).join(' '));
      if (text.startsWith('BEGIN')) transaction = snapshot();
      if (text.startsWith('SAVEPOINT')) savepoint = snapshot();
      if (text.startsWith('ROLLBACK TO')) restore(savepoint);
      else if (text === 'ROLLBACK') restore(transaction);
      if (text.includes('FROM client_mutations WHERE client_id')) {
        const stored = results.get(String(params[1])) ?? null;
        const row = { user_id: script.clientOwner ?? 'u1', last_seq: String(lastSeq), stored };
        return Promise.resolve({ rows: [row], rowCount: 1 });
      }
      if (text.startsWith('UPDATE client_mutations')) {
        const failure = script.recordFailures?.[recordCalls++];
        if (failure !== undefined) return Promise.reject(failure);
        const result: unknown = JSON.parse(String(params[2]));
        recorded.push(result);
        lastSeq = Number(params[1]);
        results.set(String(params[1]), result);
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text.startsWith('INSERT INTO api_idempotency')) {
        if (idempotency !== undefined) return Promise.resolve({ rows: [], rowCount: 0 });
        idempotency = {
          operation: String(params[2]),
          result: null,
          input_hash: params[3] ?? null,
          owner_role: null,
          visible_groups: null,
        };
        return Promise.resolve({ rows: [{ '?column?': 1 }], rowCount: 1 });
      }
      if (text.includes('FROM team_memberships m JOIN teams t')) {
        // An active Admin, so in these tests the actor alone decides the role.
        const row = {
          role: 'admin',
          active: true,
          memberships: script.memberships?.() ?? [],
          public_teams: [],
        };
        return Promise.resolve({ rows: [row], rowCount: 1 });
      }
      if (text.startsWith('SELECT operation, result, last_sync_id')) {
        const row = { ...idempotency, last_sync_id: null };
        return Promise.resolve({ rows: [row], rowCount: 1 });
      }
      if (text.startsWith('UPDATE api_idempotency')) {
        const stored: unknown = JSON.parse(String(params[0]));
        idempotencyStored.push(stored);
        if (idempotency !== undefined) {
          idempotency = {
            ...idempotency,
            result: stored,
            owner_role: params[2] ?? null,
            visible_groups: params[3] ?? null,
          };
        }
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (text === 'COMMIT' && failures > 0) {
        failures -= 1;
        return Promise.reject(Object.assign(new Error('could not serialize'), { code: '40001' }));
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
    release() {},
  };
  // Only `connect`, `query` and `release` are used; pg's overloads are more than a stand-in can match.
  const pool = { connect: () => Promise.resolve(client) } as unknown as Pool;
  return {
    pool,
    log,
    recorded,
    idempotencyStored,
    idempotencyRow: () => idempotency,
    forgetAccess: () => {
      if (idempotency !== undefined) {
        idempotency = { ...idempotency, input_hash: null, owner_role: null, visible_groups: null };
      }
    },
  };
}

type Run<Out> = (ctx: HandlerContext, input: never) => Promise<Out>;

/** The real executor over the fixture operations, with the given handlers and scripted pool. */
export function skipExecutor(
  pool: Pool,
  handlers: {
    readonly issues?: Run<{ done: string[]; note?: string }>;
    readonly updates?: Run<{ updated: string[] }>;
    readonly plain?: Run<{ skipped: number; other: string }>;
    readonly secret?: Run<{ url: string }>;
    /** Handlers that return a `skipped` of their own (a fault the executor must refuse). */
    readonly rogue?: () => Promise<unknown>;
  },
  extra: Partial<ExecutorDeps> = {},
) {
  const issues = handler(bulkIssues, async (ctx, input) => {
    if (handlers.rogue) return (await handlers.rogue()) as { done: string[] };
    return (handlers.issues ?? (() => Promise.resolve({ done: [] })))(ctx, input as never);
  });
  const updates = handler(bulkUpdates, (ctx, input) =>
    (handlers.updates ?? (() => Promise.resolve({ updated: [] })))(ctx, input as never),
  );
  const plain = handler(plainSkipped, (ctx, input) =>
    (handlers.plain ?? (() => Promise.resolve({ skipped: 7, other: 'x' })))(ctx, input as never),
  );
  const secret = handler(secretSkips, (ctx, input) =>
    (handlers.secret ?? (() => Promise.resolve({ url: 'https://x.example/none' })))(
      ctx,
      input as never,
    ),
  );
  return createExecutor({
    pool,
    registry: createRegistry([bulkIssues, bulkUpdates, plainSkipped, secretSkips]),
    handlers: [issues, updates, plain, secret],
    log: pino({ level: 'silent' }),
    allowInternal: true,
    backoff: () => 0,
    syncedModels: [],
    ...extra,
  });
}
