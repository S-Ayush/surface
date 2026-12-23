// PLAN-060 S3a, SPEC-060 §4.6, AC-21, E18 (and the S3a half of E13): the locks of a password reset,
// on two real connections to Postgres. The one new Postgres test file the user allowed during the
// testing hold (SPEC-060 Q11, docs/07-plans/README.md §6).
//
// ============================================================================================
// It needs `api_keys`, which migration `0019_api_keys` creates. The test database is a clone of
// the migrated template (`test/global-setup.ts`), which includes 0019, so no table is made here.
// Do not create one in a test to get round a missing migration. The results are in PLAN-060's
// S3a "As built" note. These tests don't cover the sign-in locks or the older deadlock between
// two resets.
// Only the first two tests of "a reset and a request for a new reset link at once" force an
// order; the third starts both at once and can pass without trying the risky order (see the
// note above `settled()` below).
// ============================================================================================
//
// Kept ready for the slices that add to it (PLAN-060 §5, AC-21; PLAN-061 S1):
//  - S3b: E8, E12, E13 (the real `apiKey.create` against a reset), E24 and the 50-key limit. S3b
//    must also remove the create's user lock for a moment and see the E13 test below fail, and
//    record that.
//  - PLAN-061 S1 adds SPEC-061 AC-14's cases to the same file.
// Helpers (`twoConnections`, `waitUntilBlocked`) are for them to reuse.
//
// No sleeps wait for a condition: a test waits until Postgres reports that the second connection
// is blocked on a lock (`pg_stat_activity.wait_event_type = 'Lock'`), polling to a deadline.
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { Actor } from '@surface/domain';
import { ALL_OPERATIONS, createRegistry } from '@surface/operations';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashApiKeyToken, newApiKeyToken } from '../src/auth/api-keys.js';
import { pgApiKeyStore } from '../src/auth/key-auth.js';
import { hashPassword } from '../src/auth/password.js';
import { createExecutor, type PostHandlerCheck } from '../src/executor/execute.js';
import { PG_ACCOUNT_STORE } from '../src/handlers/account/routes.js';
import { resetPassword } from '../src/handlers/account/reset.js';
import { HANDLERS } from '../src/handlers/index.js';
import { issueLink } from '../src/mail/link-tokens.js';
import { FakeAttempts } from './auth-fakes.js';
import { createTestDatabase, type TestDatabase } from './db.js';
import { actorFor, captureLogs } from './helpers.js';
import { SEED_CURRENT_SESSION_ID, SEED_PASSWORD, seedFixture, type SeedFixture } from './seed.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const WAIT_DEADLINE_MS = 10_000;

let db: TestDatabase;
let seed: SeedFixture;
let open: pg.PoolClient[] = [];

beforeAll(async () => {
  db = await createTestDatabase();
  seed = await seedFixture(db);
});
afterEach(async () => {
  // A test that failed halfway leaves transactions open: end them, or they hold their locks.
  await Promise.all(
    open.map(async (client) => {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }),
  );
  open = [];
  await db.pool.query('DELETE FROM password_reset_tokens');
  await db.pool.query('DELETE FROM api_keys');
});
afterAll(async () => {
  await db.drop();
});

/** Two connections of the test database, each in a transaction, and their backend ids. */
async function twoConnections() {
  const connect = async () => {
    const client = await db.pool.connect();
    open.push(client);
    await client.query('BEGIN');
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    return { client, pid: rows[0]?.pid ?? 0 };
  };
  return { a: await connect(), b: await connect() };
}

/**
 * Waits until the backend `pid` is waiting for a lock, and returns the query it is running.
 * Polls to a deadline: no fixed sleep decides when the race has started.
 */
async function waitUntilBlocked(pid: number): Promise<string> {
  const deadline = Date.now() + WAIT_DEADLINE_MS;
  for (;;) {
    const { rows } = await db.pool.query<{ wait_event_type: string | null; query: string }>(
      'SELECT wait_event_type, query FROM pg_stat_activity WHERE pid = $1',
      [pid],
    );
    if (rows[0]?.wait_event_type === 'Lock') return rows[0].query;
    if (Date.now() > deadline) throw new Error(`backend ${String(pid)} never waited for a lock`);
    await pause(10);
  }
}

/**
 * Lets a test ask, without waiting, whether `promise` has settled yet; `done` is the promise's own
 * outcome. It is for the tests that **force** an order: after `waitUntilBlocked` says the second
 * connection is parked on a lock, `settled()` must still be false. Only the first two tests of
 * "a reset and a request for a new reset link at once" force an order (one takes the user's row
 * first, the other makes the reset take it first). The third starts both at once and forces none.
 */
function tracked<T>(promise: Promise<T>): { settled: () => boolean; done: Promise<T> } {
  let settled = false;
  const done = promise.finally(() => {
    settled = true;
  });
  done.catch(() => undefined);
  return { settled: () => settled, done };
}

async function issueResetLink(userId: string): Promise<string> {
  const client = await db.pool.connect();
  try {
    const link = await issueLink(client, 'passwordReset', userId, { now: NOW });
    if (link === undefined) throw new Error('no link was issued');
    return link.token;
  } finally {
    client.release();
  }
}

async function insertKey(client: Pick<pg.PoolClient, 'query'>, userId: string): Promise<string> {
  const id = randomUUID();
  const { token, keyHash, prefix } = newApiKeyToken();
  // The hash is what a row holds: the token itself is never stored.
  expect(keyHash).toBe(hashApiKeyToken(token));
  await client.query(
    `INSERT INTO api_keys (id, user_id, name, prefix, key_hash) VALUES ($1, $2, 'test key', $3, $4)`,
    [id, userId, prefix, keyHash],
  );
  return id;
}

const passwordOf = async (userId: string) =>
  (
    await db.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM user_credentials WHERE user_id = $1',
      [userId],
    )
  ).rows[0]?.password_hash;

const revoked = async (keyId: string) =>
  (
    await db.pool.query<{ revoked_at: Date | null; revoked_by_id: string | null }>(
      'SELECT revoked_at, revoked_by_id FROM api_keys WHERE id = $1',
      [keyId],
    )
  ).rows[0];

describe('a reset and a request for a new reset link at once (SPEC-060 E18, AC-21)', () => {
  it('waits for a user row that is locked before it uses its link, then finds the link replaced', async () => {
    const me = seed.users.me;
    const oldToken = await issueResetLink(me);
    const keyId = await insertKey(db.pool, me);
    const before = await passwordOf(me);
    // The seed gives `me` a password: without one the "unchanged" check below would be undefined = undefined.
    expect(before).toBeDefined();
    const { a, b } = await twoConnections();

    // A asks for a new link: it locks the user's row, deletes the old link and adds a new one.
    const fresh = await issueLink(a.client, 'passwordReset', me, { now: NOW });
    if (fresh === undefined) throw new Error('no link was issued');

    // B starts the reset with the old link, which A hasn't committed the end of yet.
    const reset = tracked(
      resetPassword(PG_ACCOUNT_STORE, b.client, {
        token: oldToken,
        passwordHash: 'a-hash-the-reset-would-store',
        at: NOW,
      }),
    );
    const waitingOn = await waitUntilBlocked(b.pid);
    // It waits for the user's row, not for a link: it has used nothing.
    expect(waitingOn).toContain('FOR NO KEY UPDATE');
    expect(waitingOn).toContain('users');
    expect(reset.settled()).toBe(false);

    await a.client.query('COMMIT');
    // The link B holds is gone: the reset is refused, and wrote nothing.
    expect(await reset.done).toBeUndefined();
    await b.client.query('COMMIT');

    expect(await passwordOf(me)).toBe(before);
    expect((await revoked(keyId))?.revoked_at).toBeNull();
    // The new link still works: the failed reset didn't use it.
    expect(await PG_ACCOUNT_STORE.useLink(db.pool, 'passwordReset', fresh.token, NOW)).toBe(me);
  }, 30_000);

  it('makes a request for a new link wait for a reset that holds the row, so the old link is spent', async () => {
    const me = seed.users.me;
    const oldToken = await issueResetLink(me);
    const keyId = await insertKey(db.pool, me);
    const { a, b } = await twoConnections();

    // B resets first and holds the user's row until it commits.
    const outcome = await resetPassword(PG_ACCOUNT_STORE, b.client, {
      token: oldToken,
      passwordHash: 'a-hash-the-reset-stores',
      at: NOW,
    });
    expect(outcome?.userId).toBe(me);
    expect(outcome?.revokedKeys.map((k) => k.id)).toEqual([keyId]);

    // A asks for a new link and must wait for the row.
    const asking = tracked(issueLink(a.client, 'passwordReset', me, { now: NOW }));
    const waitingOn = await waitUntilBlocked(a.pid);
    expect(waitingOn).toContain('FOR NO KEY UPDATE');
    expect(asking.settled()).toBe(false);

    await b.client.query('COMMIT');
    const fresh = await asking.done;
    await a.client.query('COMMIT');

    if (fresh === undefined) throw new Error('no link was issued');
    expect(await passwordOf(me)).toBe('a-hash-the-reset-stores');
    // A missing row would make `.not.toBeNull()` pass: it has to be a date.
    expect((await revoked(keyId))?.revoked_at).toBeInstanceOf(Date);
    // The old link was used once, by the reset; only the new one works now.
    expect(await PG_ACCOUNT_STORE.useLink(db.pool, 'passwordReset', oldToken, NOW)).toBeUndefined();
    expect(await PG_ACCOUNT_STORE.useLink(db.pool, 'passwordReset', fresh.token, NOW)).toBe(me);
  }, 30_000);

  // Unlike the two tests above, this one forces no order: the two start together and either may
  // take the user's row first. Postgres, not the test, decides, so a run can pass without ever
  // trying the interleaving that would deadlock. The tests above are the ones that force each
  // order (issue first, then the reset waits; reset first, then the issue waits). This one only
  // shows that the starts racing at once don't deadlock *when it lands that way*, and is no proof
  // for the order it didn't try.
  it('does not deadlock when both start together, in whichever order Postgres happens to run them', async () => {
    const me = seed.users.me;
    const oldToken = await issueResetLink(me);
    const { a, b } = await twoConnections();
    // Both run to completion without Postgres cancelling either (40P01 would throw here).
    const results = await Promise.all([
      issueLink(a.client, 'passwordReset', me, { now: NOW }).then(async (link) => {
        await a.client.query('COMMIT');
        return link;
      }),
      resetPassword(PG_ACCOUNT_STORE, b.client, {
        token: oldToken,
        passwordHash: 'a-hash',
        at: NOW,
      }).then(async (outcome) => {
        await b.client.query('COMMIT');
        return outcome;
      }),
    ]);
    const fresh = results[0];
    if (fresh === undefined) throw new Error('no link was issued');
    // Either the reset went first (the old link is spent, then the new one is made) or the new
    // link did (the old link is gone, so the reset is refused). Both are right, and in both the
    // old link is dead and the new one works. What matters is that neither was cancelled.
    expect(await PG_ACCOUNT_STORE.useLink(db.pool, 'passwordReset', oldToken, NOW)).toBeUndefined();
    expect(await PG_ACCOUNT_STORE.useLink(db.pool, 'passwordReset', fresh.token, NOW)).toBe(me);
  }, 30_000);
});

describe('a key made under the user row lock, and a reset (SPEC-060 E13, S3a half)', () => {
  it('revokes a key that was created under the lock before the reset got it, and no one else’s', async () => {
    const me = seed.users.me;
    const iris = seed.users.iris;
    const token = await issueResetLink(me);
    const earlier = await insertKey(db.pool, me);
    const irisKey = await insertKey(db.pool, iris);
    const { a, b } = await twoConnections();

    // Stand-in for `apiKey.create` (S3b): the owner's row locked first, then the key inserted.
    await a.client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [me]);
    const duringLock = await insertKey(a.client, me);

    const reset = tracked(
      resetPassword(PG_ACCOUNT_STORE, b.client, {
        token,
        passwordHash: 'a-hash-the-reset-stores',
        at: NOW,
      }),
    );
    await waitUntilBlocked(b.pid);
    expect(reset.settled()).toBe(false);
    await a.client.query('COMMIT'); // the key exists now
    const outcome = await reset.done;
    await b.client.query('COMMIT');

    expect(outcome?.revokedKeys.map((k) => k.id).sort()).toEqual([earlier, duringLock].sort());
    for (const id of [earlier, duringLock]) {
      const row = await revoked(id);
      // A missing row would make `.not.toBeNull()` pass: it has to be a date.
      expect(row?.revoked_at).toBeInstanceOf(Date);
      // Nobody signed in did it.
      expect(row?.revoked_by_id).toBeNull();
    }
    expect((await revoked(irisKey))?.revoked_at).toBeNull();
    expect(await passwordOf(me)).toBe('a-hash-the-reset-stores');
  }, 30_000);

  it('leaves a key revoked earlier exactly as it was', async () => {
    const me = seed.users.me;
    const token = await issueResetLink(me);
    const old = await insertKey(db.pool, me);
    const when = new Date('2026-11-01T00:00:00Z');
    await db.pool.query('UPDATE api_keys SET revoked_at = $2, revoked_by_id = $3 WHERE id = $1', [
      old,
      when,
      me,
    ]);
    const { b } = await twoConnections();
    const outcome = await resetPassword(PG_ACCOUNT_STORE, b.client, {
      token,
      passwordHash: 'a-hash',
      at: NOW,
    });
    await b.client.query('COMMIT');
    expect(outcome?.revokedKeys).toEqual([]);
    expect(await revoked(old)).toEqual({ revoked_at: when, revoked_by_id: me });
  });
});

// =============================================================================================
// PLAN-060 S3b: the real `apiKey.*` and `apiSettings.update` against the locks (AC-21).
// Run on 2026-12-16 on Postgres 17: all passed. With `lockUserRow` removed from `apiKey.create`,
// the E13 test fails (the create waits on the password row instead).
//
// Every test forces its order. One transaction holds a lock, and the test goes on only when
// Postgres reports that the operations under test are waiting **for that backend**
// (`pg_blocking_pids`, in this database only), running the statement the test names.
//
// The S3a tests above reset `me`'s password to made-up hashes and end all their sessions, so
// `beforeEach` puts back the passwords, the sessions, the roles and the setting.
// =============================================================================================

const IRIS_SESSION_ID = '01930000-0000-7000-8000-000000000603';

/** One connection in a transaction of its own, for the side that holds a lock. */
async function holder() {
  const client = await db.pool.connect();
  open.push(client);
  await client.query('BEGIN');
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return { client, pid: rows[0]?.pid ?? 0 };
}

/**
 * Waits until `count` backends of this database wait for `pid`, directly or behind another waiter
 * (a second waiter for a row queues behind the first), and returns the statements they are
 * running. Another test file's backends are in other databases and are never counted.
 */
async function waitUntilBlockedBy(pid: number, count = 1): Promise<string[]> {
  const deadline = Date.now() + WAIT_DEADLINE_MS;
  for (;;) {
    const { rows } = await db.pool.query<{ query: string }>(
      `WITH RECURSIVE waiting(pid) AS (
         SELECT a.pid FROM pg_stat_activity a
          WHERE a.datname = current_database() AND $1::int = ANY (pg_blocking_pids(a.pid))
         UNION
         SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid = ANY (pg_blocking_pids(a.pid))
          WHERE a.datname = current_database())
       SELECT a.query FROM waiting JOIN pg_stat_activity a USING (pid)`,
      [pid],
    );
    if (rows.length >= count) return rows.map((r) => r.query);
    if (Date.now() > deadline) {
      throw new Error(
        `${String(rows.length)} of ${String(count)} backends waited for ${String(pid)}`,
      );
    }
    await pause(10);
  }
}

const USER_LOCK = /FROM users WHERE id = \$1 FOR NO KEY UPDATE/;

describe('the real apiKey operations (SPEC-060 §4.6, AC-21)', () => {
  let passwordHash: string;
  let me: string;
  let iris: string;
  let irisActor: Actor;

  beforeAll(async () => {
    passwordHash = await hashPassword(SEED_PASSWORD);
    me = seed.users.me;
    iris = seed.users.iris;
    irisActor = { ...actorFor({ id: iris, role: 'member' }), sessionId: IRIS_SESSION_ID };
  });

  beforeEach(async () => {
    for (const [userId, sessionId] of [
      [me, SEED_CURRENT_SESSION_ID],
      [iris, IRIS_SESSION_ID],
    ]) {
      await db.pool.query(
        `INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET password_hash = excluded.password_hash`,
        [userId, passwordHash],
      );
      await db.pool.query(
        `INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
         VALUES ($1, $2, $3, 'Race test', now() + interval '1 day')
         ON CONFLICT (id) DO UPDATE SET expires_at = excluded.expires_at`,
        [sessionId, userId, randomUUID()],
      );
    }
    await restoreRolesAndSetting();
  });

  async function restoreRolesAndSetting(): Promise<void> {
    await db.pool.query(
      `UPDATE users SET role = CASE WHEN id = $1 THEN 'admin' ELSE 'member' END, active = true
        WHERE id IN ($1, $2)`,
      [me, iris],
    );
    await db.pool.query('UPDATE api_settings SET member_keys_enabled = true WHERE id = 1');
    await db.pool.query('UPDATE workspace SET mcp_enabled = true');
  }

  /**
   * For a `finally`: ends the holder's transaction first (harmless after its COMMIT), so a test
   * that failed halfway doesn't wait on its own lock, then lets the operations finish.
   */
  async function release(
    client: pg.PoolClient,
    running: readonly (Promise<unknown> | undefined)[] = [],
  ): Promise<void> {
    await client.query('ROLLBACK').catch(() => undefined);
    await Promise.allSettled(running.filter((p) => p !== undefined));
  }

  // Not `testExecutor`: its write-audit check needs the executor harness's fixture schema.
  function run(checks: readonly PostHandlerCheck[] = []) {
    const logs = captureLogs();
    const executor = createExecutor({
      pool: db.pool,
      registry: createRegistry(ALL_OPERATIONS),
      handlers: HANDLERS,
      allowInternal: false,
      log: pino({ level: 'info' }, logs.stream),
      attempts: new FakeAttempts(),
      backoff: () => 0,
      publicUrl: 'https://surface.example.com',
      mcpAvailable: true,
      checks,
    });
    return { executor, logs };
  }

  const createInput = (name = 'Race key') => ({ name, currentPassword: SEED_PASSWORD });
  const activeKeys = async (userId: string) =>
    Number(
      (
        await db.pool.query<{ n: string }>(
          'SELECT count(*) AS n FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL',
          [userId],
        )
      ).rows[0]?.n,
    );
  const sessionExists = async (sessionId: string) =>
    (await db.pool.query('SELECT 1 FROM sessions WHERE id = $1', [sessionId])).rowCount === 1;

  it('E13: a create waits for a reset that holds the user row, then fails on its ended session', async () => {
    const sessionId = randomUUID();
    await db.pool.query(
      `INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
       VALUES ($1, $2, $3, 'E13 browser', now() + interval '1 day')`,
      [sessionId, me, randomUUID()],
    );
    const token = await issueResetLink(me);
    const newHash = await hashPassword('the password the reset sets');
    const h = await holder();
    let create: Promise<unknown> | undefined;
    try {
      // The reset has run and not committed: it holds the user row, and its deletes are unseen.
      const outcome = await resetPassword(PG_ACCOUNT_STORE, h.client, {
        token,
        passwordHash: newHash,
        at: NOW,
      });
      expect(outcome?.ended).toContain(sessionId);
      expect(await sessionExists(sessionId)).toBe(true);

      const running = tracked(
        run().executor.execute('apiKey.create', createInput(), { ...seed.actor, sessionId }),
      );
      create = running.done;
      const waiting = await waitUntilBlockedBy(h.pid);
      // The user row and nothing later: without the create's lock it would wait on the password.
      expect(waiting).toEqual([expect.stringMatching(USER_LOCK)]);
      expect(running.settled()).toBe(false);

      await h.client.query('COMMIT');
      expect(await running.done).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
      expect(await sessionExists(sessionId)).toBe(false);
      expect(await activeKeys(me)).toBe(0);
    } finally {
      await release(h.client, [create]);
    }
  }, 30_000);

  it('E12: a Member’s create waits for apiSettings.update and sees the value it commits', async () => {
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let reached: (pid: number) => void = () => undefined;
    const holding = new Promise<number>((resolve) => {
      reached = resolve;
    });
    // Runs after the handler and before the commit: the real update is parked with its row lock.
    const pauseBeforeCommit: PostHandlerCheck = async ({ tx }) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      reached(rows[0]?.pid ?? 0);
      await gate;
    };
    const update = tracked(
      run([pauseBeforeCommit]).executor.execute(
        'apiSettings.update',
        { memberKeysEnabled: false },
        seed.actor,
      ),
    );
    let create: Promise<unknown> | undefined;
    try {
      const pid = await Promise.race([
        holding,
        update.done.then((result) => {
          throw new Error(`apiSettings.update finished early: ${JSON.stringify(result)}`);
        }),
      ]);
      const running = tracked(run().executor.execute('apiKey.create', createInput(), irisActor));
      create = running.done;
      const waiting = await waitUntilBlockedBy(pid);
      expect(waiting).toEqual([expect.stringMatching(/FROM api_settings WHERE id = 1 FOR SHARE/)]);
      expect(running.settled()).toBe(false);

      openGate();
      expect(await update.done).toMatchObject({ ok: true });
      expect(await running.done).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'An Admin has turned off API keys for Members.' },
      });
      expect(await activeKeys(iris)).toBe(0);
    } finally {
      openGate();
      await Promise.allSettled([update.done, create]);
      await restoreRolesAndSetting();
    }
  }, 30_000);

  // SPEC-061 §4.2, AC-13 (PLAN-061 S2): the MCP switch is the synced field `Workspace.mcpEnabled`,
  // written through the repo layer, so every client gets it and `sync_log` records it once.
  it('writes Workspace.mcpEnabled through the repo layer, once, and a change that changes nothing writes nothing', async () => {
    const workspaceLog = async () =>
      Number(
        (
          await db.pool.query<{ n: string }>(
            "SELECT count(*) AS n FROM sync_log WHERE model = 'Workspace'",
          )
        ).rows[0]?.n,
      );
    const mcpOn = async () =>
      (await db.pool.query<{ mcp_enabled: boolean }>('SELECT mcp_enabled FROM workspace')).rows[0]
        ?.mcp_enabled;
    const { executor } = run();
    const before = await workspaceLog();
    try {
      expect(await executor.execute('apiSettings.get', {}, seed.actor)).toMatchObject({
        ok: true,
        result: { memberKeysEnabled: true, mcpEnabled: true, mcpAvailable: true },
      });
      // Only the key switch: the workspace row isn't written.
      await executor.execute('apiSettings.update', { memberKeysEnabled: false }, seed.actor);
      expect(await workspaceLog()).toBe(before);

      expect(
        await executor.execute('apiSettings.update', { mcpEnabled: false }, seed.actor),
      ).toMatchObject({
        ok: true,
        result: { memberKeysEnabled: false, mcpEnabled: false, mcpAvailable: true },
      });
      expect(await mcpOn()).toBe(false);
      expect(await workspaceLog()).toBe(before + 1);

      // Again: nothing changes, nothing is logged.
      await executor.execute('apiSettings.update', { mcpEnabled: false }, seed.actor);
      expect(await workspaceLog()).toBe(before + 1);

      expect(await executor.execute('apiSettings.get', {}, irisActor)).toMatchObject({
        ok: true,
        result: { mcpEnabled: false },
      });
      // A Member can't change it, and a key can't either.
      expect(
        await executor.execute('apiSettings.update', { mcpEnabled: true }, irisActor),
      ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(await mcpOn()).toBe(false);
    } finally {
      await restoreRolesAndSetting();
    }
  }, 30_000);

  it('E24: an Admin made a Member while a create waits is a Member when the create runs', async () => {
    await db.pool.query('UPDATE api_settings SET member_keys_enabled = false WHERE id = 1');
    const h = await holder();
    let create: Promise<unknown> | undefined;
    try {
      await h.client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [me]);
      await h.client.query(`UPDATE users SET role = 'member' WHERE id = $1`, [me]);
      const running = tracked(run().executor.execute('apiKey.create', createInput(), seed.actor));
      create = running.done;
      expect(await waitUntilBlockedBy(h.pid)).toEqual([expect.stringMatching(USER_LOCK)]);
      expect(running.settled()).toBe(false);

      await h.client.query('COMMIT');
      expect(await running.done).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'An Admin has turned off API keys for Members.' },
      });
    } finally {
      await release(h.client, [create]);
      await restoreRolesAndSetting();
    }
  }, 30_000);

  it('the 50-key limit: two creates queued on the user row at the 49th key leave exactly 50', async () => {
    for (let i = 0; i < 49; i += 1) await insertKey(db.pool, me);
    const h = await holder();
    const running: Promise<unknown>[] = [];
    try {
      // Held by the test, so both creates must park on it. The credentials lock would serialise
      // them too, so this is what fails if `lockUserRow` is deleted: nobody would wait here.
      await h.client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [me]);
      const { executor } = run();
      const creates = ['One', 'Two'].map((name) =>
        tracked(executor.execute('apiKey.create', createInput(name), seed.actor)),
      );
      running.push(...creates.map((c) => c.done));
      expect(await waitUntilBlockedBy(h.pid, 2)).toEqual([
        expect.stringMatching(USER_LOCK),
        expect.stringMatching(USER_LOCK),
      ]);
      expect(creates.map((c) => c.settled())).toEqual([false, false]);

      await h.client.query('COMMIT');
      const results = await Promise.all(creates.map((c) => c.done));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toMatchObject([{ error: { code: 'CONFLICT' } }]);
      expect(await activeKeys(me)).toBe(50);
    } finally {
      await release(h.client, running);
    }
  }, 30_000);

  it('E8: two revokes queued on the key row record one event and one audit line, and both succeed', async () => {
    const key = await insertKey(db.pool, me);
    const h = await holder();
    const running: Promise<unknown>[] = [];
    try {
      await h.client.query('SELECT 1 FROM api_keys WHERE id = $1 FOR NO KEY UPDATE', [key]);
      const { executor, logs } = run();
      const revokes = [1, 2].map(() =>
        tracked(executor.execute('apiKey.revoke', { key }, seed.actor)),
      );
      running.push(...revokes.map((r) => r.done));
      expect(await waitUntilBlockedBy(h.pid, 2)).toEqual([
        expect.stringMatching(/^update "api_keys"/i),
        expect.stringMatching(/^update "api_keys"/i),
      ]);
      expect(revokes.map((r) => r.settled())).toEqual([false, false]);

      await h.client.query('COMMIT');
      const results = await Promise.all(revokes.map((r) => r.done));
      expect(results.map((r) => r.ok)).toEqual([true, true]);
      const { rows } = await db.pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM event_outbox WHERE type = 'api_key.revoked' AND subject->>'id' = $1`,
        [key],
      );
      expect(Number(rows[0]?.n)).toBe(1);
      expect(logs.lines.filter((line) => line['event'] === 'api_key.revoked')).toEqual([
        expect.objectContaining({ audit: true, apiKeyId: key, userId: me, actorId: me }),
      ]);
    } finally {
      await release(h.client, running);
    }
  }, 30_000);
});

// =============================================================================================
// PLAN-061 S1: two calls with one clientMutationId (SPEC-061 §4.7, E16, E17, AC-14). The claim is
// a row in Postgres, so only real connections show that the second call waits for the first.
// =============================================================================================
describe('a reused clientMutationId (SPEC-061 §4.7, E16, E17)', () => {
  function run(checks: readonly PostHandlerCheck[] = []) {
    return createExecutor({
      pool: db.pool,
      registry: createRegistry(ALL_OPERATIONS),
      handlers: HANDLERS,
      allowInternal: false,
      log: pino({ level: 'info' }, captureLogs().stream),
      backoff: () => 0,
      publicUrl: 'https://surface.example.com',
      checks,
    });
  }
  const rename = (name: string, id: string, checks: readonly PostHandlerCheck[] = []) =>
    run(checks).execute('user.updateProfile', { name }, seed.actor, { clientMutationId: id });
  const nameNow = async () =>
    (await db.pool.query<{ name: string }>('SELECT name FROM users WHERE id = $1', [seed.users.me]))
      .rows[0]?.name;
  const reused = { ok: false, error: { code: 'INVALID_INPUT' } };

  /** The first call, parked after its handler and before its commit, with its claim held. */
  function parked(name: string, id: string, end: 'commit' | 'roll back') {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let reached: (pid: number) => void = () => undefined;
    const holding = new Promise<number>((resolve) => {
      reached = resolve;
    });
    const pause: PostHandlerCheck = async ({ tx }) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      reached(rows[0]?.pid ?? 0);
      await gate;
      if (end === 'roll back') throw new Error('rolled back on purpose');
    };
    const call = tracked(rename(name, id, [pause]));
    return { call, holding, open: () => open() };
  }

  async function waitUntilSomeoneWaitsFor(pid: number): Promise<void> {
    const deadline = Date.now() + WAIT_DEADLINE_MS;
    for (;;) {
      const { rowCount } = await db.pool.query(
        `SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND $1::int = ANY (pg_blocking_pids(pid))`,
        [pid],
      );
      if ((rowCount ?? 0) > 0) return;
      if (Date.now() > deadline) throw new Error(`nothing waited for ${String(pid)}`);
      await pause10();
    }
  }
  const pause10 = () => pause(10);

  it('E16: the second change with the same id is refused and changes nothing', async () => {
    expect(await rename('First name', 'e16')).toMatchObject({ ok: true });
    expect(await rename('Second name', 'e16')).toMatchObject(reused);
    expect(await nameNow()).toBe('First name');
  });

  it('E17: a second call that arrives at once waits, and is refused when the first commits', async () => {
    const first = parked('Commits', 'e17a', 'commit');
    let second: Promise<unknown> | undefined;
    try {
      const pid = await first.holding;
      const running = tracked(rename('Waits', 'e17a'));
      second = running.done;
      await waitUntilSomeoneWaitsFor(pid);
      expect(running.settled()).toBe(false);
      first.open();
      expect(await first.call.done).toMatchObject({ ok: true });
      expect(await running.done).toMatchObject(reused);
      expect(await nameNow()).toBe('Commits');
    } finally {
      first.open();
      await Promise.allSettled([first.call.done, second]);
    }
  }, 30_000);

  it('E17: it runs when the first rolls back', async () => {
    const first = parked('Never saved', 'e17b', 'roll back');
    let second: Promise<unknown> | undefined;
    try {
      const pid = await first.holding;
      const running = tracked(rename('Saved', 'e17b'));
      second = running.done;
      await waitUntilSomeoneWaitsFor(pid);
      first.open();
      expect(await first.call.done).toMatchObject({ ok: false });
      expect(await running.done).toMatchObject({ ok: true });
      expect(await nameNow()).toBe('Saved');
    } finally {
      first.open();
      await Promise.allSettled([first.call.done, second]);
    }
  }, 30_000);
});

// =============================================================================================
// PLAN-060 S4: a password reset and the `last_used_at` update a key request makes (SPEC-060 §4.4,
// §4.5). Both write the key's row: the reset revokes it, the request moves `last_used_at`. The
// update is conditional on `revoked_at IS NULL`, so it never revives a key or writes to a revoked
// one, and a reset never loses to it. Every test forces its order.
// =============================================================================================
describe('a reset and a key’s last-used update at once (SPEC-060 §4.4, §4.5)', () => {
  const LAST_USED = new Date('2026-11-30T09:59:00Z');
  const TOUCH_SQL = `UPDATE api_keys SET last_used_at = $2
                      WHERE id = $1 AND revoked_at IS NULL
                        AND (last_used_at IS NULL OR last_used_at < $3)`;
  const lastUsed = async (keyId: string) =>
    (
      await db.pool.query<{ last_used_at: Date | null }>(
        'SELECT last_used_at FROM api_keys WHERE id = $1',
        [keyId],
      )
    ).rows[0]?.last_used_at;

  it('makes the reset wait for the update that is running, then revokes the key and keeps the update', async () => {
    const me = seed.users.me;
    const keyId = await insertKey(db.pool, me);
    const token = await issueResetLink(me);
    const { a, b } = await twoConnections();
    // The request's update holds the key's row...
    await a.client.query(TOUCH_SQL, [keyId, LAST_USED, new Date(LAST_USED.getTime() - 300_000)]);
    // ...and the reset, which revokes every key of the user, has to wait for it.
    const reset = tracked(
      resetPassword(PG_ACCOUNT_STORE, b.client, { token, passwordHash: 'a-hash', at: NOW }),
    );
    await waitUntilBlockedBy(a.pid);
    expect(reset.settled()).toBe(false);
    await a.client.query('COMMIT');
    const outcome = await reset.done;
    await b.client.query('COMMIT');
    expect(outcome?.revokedKeys.map((key) => key.id)).toEqual([keyId]);
    expect((await revoked(keyId))?.revoked_at).toBeInstanceOf(Date);
    expect(await lastUsed(keyId)).toEqual(LAST_USED);
  }, 30_000);

  it('makes the update wait for the reset, then writes nothing to the revoked key', async () => {
    const me = seed.users.me;
    const keyId = await insertKey(db.pool, me);
    const token = await issueResetLink(me);
    const { a, b } = await twoConnections();
    const outcome = await resetPassword(PG_ACCOUNT_STORE, b.client, {
      token,
      passwordHash: 'a-hash',
      at: NOW,
    });
    expect(outcome?.revokedKeys.map((key) => key.id)).toEqual([keyId]);
    // The request's update starts while the reset holds the row, and waits for its commit.
    const touch = tracked(
      a.client.query(TOUCH_SQL, [keyId, LAST_USED, new Date(LAST_USED.getTime() - 300_000)]),
    );
    await waitUntilBlockedBy(b.pid);
    expect(touch.settled()).toBe(false);
    await b.client.query('COMMIT');
    // Postgres rechecks `revoked_at IS NULL` after the wait: the key is revoked, so no row matches.
    expect((await touch.done).rowCount).toBe(0);
    await a.client.query('COMMIT');
    expect(await lastUsed(keyId)).toBeNull();
    expect((await revoked(keyId))?.revoked_at).toBeInstanceOf(Date);
  }, 30_000);

  it('never revives or writes to a key that was revoked, through the real store', async () => {
    const keyId = await insertKey(db.pool, seed.users.me);
    await db.pool.query('UPDATE api_keys SET revoked_at = $2 WHERE id = $1', [keyId, NOW]);
    const store = pgApiKeyStore(db.pool);
    await store.touch(keyId, LAST_USED, new Date(LAST_USED.getTime() - 300_000));
    expect(await lastUsed(keyId)).toBeNull();
    expect((await revoked(keyId))?.revoked_at).toEqual(NOW);
  });

  it('moves lastUsedAt only when it is older than the threshold', async () => {
    const keyId = await insertKey(db.pool, seed.users.me);
    const store = pgApiKeyStore(db.pool);
    await store.touch(keyId, LAST_USED, new Date(LAST_USED.getTime() - 300_000));
    expect(await lastUsed(keyId)).toEqual(LAST_USED);
    const sooner = new Date(LAST_USED.getTime() + 60_000);
    await store.touch(keyId, sooner, new Date(sooner.getTime() - 300_000));
    expect(await lastUsed(keyId)).toEqual(LAST_USED);
    const later = new Date(LAST_USED.getTime() + 301_000);
    await store.touch(keyId, later, new Date(later.getTime() - 300_000));
    expect(await lastUsed(keyId)).toEqual(later);
  });
});
