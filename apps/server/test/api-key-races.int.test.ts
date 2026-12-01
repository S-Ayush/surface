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
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashApiKeyToken, newApiKeyToken } from '../src/auth/api-keys.js';
import { PG_ACCOUNT_STORE } from '../src/handlers/account/routes.js';
import { resetPassword } from '../src/handlers/account/reset.js';
import { issueLink } from '../src/mail/link-tokens.js';
import { createTestDatabase, type TestDatabase } from './db.js';
import { seedFixture, type SeedFixture } from './seed.js';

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
