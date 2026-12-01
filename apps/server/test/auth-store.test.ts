// PLAN-001 S3, SPEC-001 AC-7 (storage part) and E14: what the real session code sends to Postgres,
// checked against a recording client (no database; the integration test is held, plans README §6).
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createSession, SESSION_TTL_MS } from '../src/auth/session.js';
import type { Pool } from '../src/db/pool.js';
import { transactionRunner } from '../src/executor/transaction.js';
import { deleteUserSessions, pgAuthStore } from '../src/auth/store.js';

const NOW = new Date('2026-11-07T10:00:00Z');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Records each statement; answers `SELECT`s with `rows`. */
function recordingPool(rows: Record<string, unknown>[] = []) {
  const statements: { text: string; values: unknown[] }[] = [];
  const query = (text: string, values: unknown[] = []) => {
    statements.push({ text: text.replace(/\s+/g, ' ').trim(), values });
    return Promise.resolve({ rows: text.trim().startsWith('SELECT') ? rows : [] });
  };
  // Only `query` is used; pg's overloads are more than a recording stand-in can satisfy.
  return { statements, query, pool: { query } as unknown as Pick<pg.Pool, 'query'> };
}

describe('createSession', () => {
  it('stores only the SHA-256 of the token it returns, never the token (AC-7)', async () => {
    const db = recordingPool();
    const session = await createSession(db, {
      userId: 'u1',
      userAgent: 'Firefox',
      ip: '203.0.113.7',
      now: NOW,
    });
    expect(session.token).toMatch(/^[\w-]{43}$/);
    const [insert] = db.statements;
    expect(insert?.values).toContain(sha256(session.token));
    expect(JSON.stringify(db.statements)).not.toContain(session.token);
    expect(session.expiresAt).toEqual(new Date(NOW.getTime() + SESSION_TTL_MS));
  });
});

describe('pgAuthStore', () => {
  it('finds a session by its token hash only while it is unexpired and its user active (E14)', async () => {
    const db = recordingPool([
      {
        id: 's1',
        user_id: 'u1',
        workspace_id: 'w1',
        role: 'member',
        last_used_at: NOW,
        memberships: [{ teamId: 't1', private: true }],
        public_teams: ['t2', 't3'],
      },
    ]);
    const record = await pgAuthStore(db.pool).session('hash', NOW);
    expect(record).toEqual({
      id: 's1',
      userId: 'u1',
      workspaceId: 'w1',
      role: 'member',
      memberships: [{ teamId: 't1', private: true }],
      publicTeams: ['t2', 't3'],
      lastUsedAt: NOW,
    });
    const [select] = db.statements;
    expect(select?.values).toEqual(['hash', NOW]);
    expect(select?.text).toContain('WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.active');
  });

  it('answers no session when the query finds none', async () => {
    expect(await pgAuthStore(recordingPool([]).pool).session('hash', NOW)).toBeUndefined();
  });

  it('gives credentials only for an active user', async () => {
    const db = recordingPool([{ user_id: 'u1', password_hash: '$argon2id$x' }]);
    expect(await pgAuthStore(db.pool).credentials('ada@example.com')).toEqual({
      userId: 'u1',
      passwordHash: '$argon2id$x',
    });
    expect(db.statements[0]?.text).toContain('WHERE u.email = $1 AND u.active');
  });

  it('extends a session to 30 days from now, and deletes one by id', async () => {
    const db = recordingPool();
    const store = pgAuthStore(db.pool);
    await store.touch('s1', NOW);
    await store.deleteSession('s1');
    expect(db.statements).toEqual([
      {
        text: 'UPDATE sessions SET last_used_at = $2, expires_at = $3 WHERE id = $1',
        values: ['s1', NOW, new Date(NOW.getTime() + SESSION_TTL_MS)],
      },
      { text: 'DELETE FROM sessions WHERE id = $1', values: ['s1'] },
    ]);
  });
});

describe('deleteUserSessions', () => {
  /** Answers the `DELETE … RETURNING id` with the ids it is given. */
  function deletingClient(ids: string[]) {
    const statements: { text: string; values: unknown[] }[] = [];
    const query = (text: string, values: unknown[] = []) => {
      statements.push({ text: text.replace(/\s+/g, ' ').trim(), values });
      return Promise.resolve({ rows: ids.map((id) => ({ id })) });
    };
    return { statements, client: { query } as unknown as Pick<pg.PoolClient, 'query'> };
  }

  it('ends only the user’s own sessions: all, all but one, or one, and says which', async () => {
    const all = deletingClient(['s1', 's2']);
    expect(await deleteUserSessions(all.client, 'u1', { all: true })).toEqual(['s1', 's2']);
    const others = deletingClient(['s2']);
    await deleteUserSessions(others.client, 'u1', { except: 's1' });
    const one = deletingClient(['s2']);
    await deleteUserSessions(one.client, 'u1', { only: 's2' });

    for (const { statements } of [all, others, one]) {
      expect(statements).toHaveLength(1);
      expect(statements[0]?.text).toMatch(
        /^DELETE FROM sessions WHERE user_id = \$1 .* RETURNING id$/,
      );
    }
    // $1 the user, $2 the one session to end, $3 the session to keep.
    expect(all.statements[0]?.values).toEqual(['u1', null, null]);
    expect(others.statements[0]?.values).toEqual(['u1', null, 's1']);
    expect(one.statements[0]?.values).toEqual(['u1', 's2', null]);
  });
});

// SPEC-001 E15 (2026-12-01): the sign-in transaction, as the SQL a recording client receives. This
// cannot show that the locks block each other: that needs two real connections (a Postgres test,
// held). It pins which statements run, in which order, on which connection, and what is refused.
describe('pgAuthStore.createVerifiedSession', () => {
  type Statement = { text: string; values: unknown[]; client: number };
  const VERIFIED = { userId: 'u1', email: 'ada@example.com', passwordHash: '$argon2id$verified' };
  const NEW = { userId: 'u1', userAgent: 'Firefox', ip: '203.0.113.7', now: NOW };
  const LOCK_USER = 'SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE';
  const LOCK_PASSWORD = 'SELECT password_hash FROM user_credentials WHERE user_id = $1 FOR SHARE';
  const READ_USER = 'SELECT email, active FROM users WHERE id = $1';

  interface World {
    userRow: boolean;
    storedHash: string | undefined;
    email: string;
    active: boolean;
  }
  const unchanged = (): World => ({
    userRow: true,
    storedHash: VERIFIED.passwordHash,
    email: VERIFIED.email,
    active: true,
  });

  /** One connection that answers like the tables; `failOn` throws a Postgres error on a statement. */
  function connection(
    worlds: World[],
    failOn: (text: string, attempt: number) => Error | undefined = () => undefined,
  ) {
    const statements: Statement[] = [];
    const poolStatements: Statement[] = [];
    const query = (client: number, rawText: string, values: unknown[] = []) => {
      const text = rawText.replace(/\s+/g, ' ').trim();
      statements.push({ text, values, client });
      const attempt = statements.filter((s) => s.text.startsWith('BEGIN')).length - 1;
      const failure = failOn(text, attempt);
      if (failure) return Promise.reject(failure);
      const world = worlds[Math.min(attempt, worlds.length - 1)] ?? unchanged();
      if (text === LOCK_USER) return Promise.resolve({ rows: world.userRow ? [{ id: 'u1' }] : [] });
      if (text === LOCK_PASSWORD) {
        return Promise.resolve({
          rows: world.storedHash === undefined ? [] : [{ password_hash: world.storedHash }],
        });
      }
      if (text === READ_USER) {
        return Promise.resolve({ rows: [{ email: world.email, active: world.active }] });
      }
      return Promise.resolve({ rows: [] });
    };
    // The real `transactionRunner` (BEGIN text, retry on 40001/40P01, ROLLBACK) over fake
    // connections; zero backoff, so no real wait. Each connection records its own statements
    // (the `client` number), and every checkout and release is counted.
    let connects = 0;
    const released: unknown[] = [];
    const fakePool = {
      connect: () => {
        const client = connects++;
        return Promise.resolve({
          query: (text: string, values?: unknown[]) =>
            text.startsWith('BEGIN') || text === 'COMMIT' || text === 'ROLLBACK'
              ? (statements.push({ text, values: [], client }), Promise.resolve({ rows: [] }))
              : query(client, text, values),
          release: (broken?: unknown) => void released.push(broken),
        });
      },
    } as unknown as Pool;
    const withTransaction = transactionRunner(fakePool, { backoff: () => 0 });
    // The pool must stay unused: a second connection while the locks are held could deadlock.
    const pool = {
      query: (text: string, values: unknown[] = []) => {
        poolStatements.push({ text, values, client: -1 });
        return Promise.reject(new Error('the pool was used during sign-in'));
      },
    } as unknown as Pick<pg.Pool, 'query'>;
    return {
      statements,
      poolStatements,
      released,
      connects: () => connects,
      store: pgAuthStore(pool, withTransaction),
    };
  }

  const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });
  const texts = (c: { statements: Statement[] }) => c.statements.map((s) => s.text);
  /**
   * `transactionRunner` takes one connection per call and reruns on it after a rollback, so one
   * `connect()` and one `release()` (not broken) however many attempts ran: every BEGIN, lock,
   * check, insert, delete, COMMIT and ROLLBACK is on client 0, and the pool was never queried.
   */
  const expectOneConnection = (c: ReturnType<typeof connection>) => {
    expect(c.connects()).toBe(1);
    expect(c.released).toEqual([undefined]);
    expect(new Set(c.statements.map((st) => st.client))).toEqual(new Set([0]));
    expect(c.poolStatements).toEqual([]);
  };

  it('runs BEGIN, lock user, lock password row, read user, insert, end previous, COMMIT, in that order, on one connection', async () => {
    const c = connection([unchanged()]);
    const created = await c.store.createVerifiedSession(NEW, VERIFIED, 'old-session');
    expect(created?.token).toMatch(/^[\w-]{43}$/);
    expect(texts(c).map((t) => t.split(' (')[0])).toEqual([
      'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE',
      LOCK_USER,
      LOCK_PASSWORD,
      READ_USER,
      'INSERT INTO sessions',
      'DELETE FROM sessions WHERE id = $1',
      'COMMIT',
    ]);
    expect(c.statements[1]?.values).toEqual(['u1']);
    expect(c.statements[2]?.values).toEqual(['u1']);
    expect(c.statements[3]?.values).toEqual(['u1']);
    expect(c.statements[4]?.values[1]).toBe('u1');
    expect(c.statements[5]?.values).toEqual(['old-session']);
    expect(c.statements[4]?.text).toMatch(/^INSERT INTO sessions \(id, user_id, token_hash,/);
    expectOneConnection(c);
  });

  it('begins READ COMMITTED READ WRITE, and gives the connection back whole', async () => {
    const c = connection([unchanged()]);
    await c.store.createVerifiedSession(NEW, VERIFIED);
    expect(c.statements[0]?.text).toBe('BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE');
    expectOneConnection(c);
  });

  it('gives up with a generic CONFLICT after the runner’s 3 retries, inserting nothing', async () => {
    const c = connection([unchanged()], (text) =>
      text === LOCK_PASSWORD ? deadlock() : undefined,
    );
    const error: unknown = await c.store
      .createVerifiedSession(NEW, VERIFIED)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(String(error)).not.toContain('deadlock detected');
    expect(texts(c).filter((t) => t === LOCK_USER)).toHaveLength(4);
    expect(texts(c).filter((t) => t === 'ROLLBACK')).toHaveLength(4);
    expect(texts(c).some((t) => t.startsWith('INSERT') || t === 'COMMIT')).toBe(false);
    expectOneConnection(c);
  });

  it('ends no session when the browser had none', async () => {
    const c = connection([unchanged()]);
    await c.store.createVerifiedSession(NEW, VERIFIED);
    expect(texts(c).some((t) => t.startsWith('DELETE'))).toBe(false);
  });

  it.each([
    ['the user row is gone', { ...unchanged(), userRow: false }],
    ['the password row was deleted', { ...unchanged(), storedHash: undefined }],
    [
      'the password changed after argon2 verified the old one',
      { ...unchanged(), storedHash: '$argon2id$new' },
    ],
    ['the user was deactivated', { ...unchanged(), active: false }],
    ['the user got a new email', { ...unchanged(), email: 'ada@other.example' }],
  ])('refuses, writing nothing, when %s', async (_name, world) => {
    const c = connection([world]);
    expect(await c.store.createVerifiedSession(NEW, VERIFIED, 'old-session')).toBeUndefined();
    expect(texts(c).some((t) => t.startsWith('INSERT') || t.startsWith('DELETE'))).toBe(false);
  });

  it('does not end the previous session, or leave one, when the insert fails', async () => {
    const c = connection([unchanged()], (text) =>
      text.startsWith('INSERT INTO sessions') ? new Error('insert failed') : undefined,
    );
    await expect(c.store.createVerifiedSession(NEW, VERIFIED, 'old-session')).rejects.toThrow(
      'insert failed',
    );
    expect(texts(c)).not.toContain('COMMIT');
    expect(texts(c).at(-1)).toBe('ROLLBACK');
    expect(texts(c).some((t) => t.startsWith('DELETE'))).toBe(false);
    expectOneConnection(c);
  });

  it('after a deadlock repeats the locks and checks with a new token, and returns only the committed one', async () => {
    const c = connection([unchanged()], (text, attempt) =>
      text === LOCK_PASSWORD && attempt === 0 ? deadlock() : undefined,
    );
    const created = await c.store.createVerifiedSession(NEW, VERIFIED, 'old-session');
    expect(texts(c).filter((t) => t === LOCK_USER)).toHaveLength(2);
    expect(texts(c).filter((t) => t === LOCK_PASSWORD)).toHaveLength(2);
    expect(texts(c).filter((t) => t === READ_USER)).toHaveLength(1);
    expect(texts(c).filter((t) => t === 'ROLLBACK')).toHaveLength(1);
    const inserts = c.statements.filter((s) => s.text.startsWith('INSERT INTO sessions'));
    // The deadlock came before the first insert, so one insert, hashing the returned token.
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.values[2]).toBe(sha256(created?.token ?? ''));
    expectOneConnection(c);
  });

  it('after a deadlock that follows the insert, the retry makes another token and stores only that one', async () => {
    const c = connection([unchanged()], (text, attempt) =>
      text.startsWith('DELETE') && attempt === 0 ? deadlock() : undefined,
    );
    const created = await c.store.createVerifiedSession(NEW, VERIFIED, 'old-session');
    const inserts = c.statements.filter((s) => s.text.startsWith('INSERT INTO sessions'));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.values[2]).not.toBe(inserts[1]?.values[2]);
    // The rolled-back attempt's token is not the one handed back; the committed attempt's is.
    expect(inserts[1]?.values[2]).toBe(sha256(created?.token ?? ''));
    expect(inserts[0]?.values[2]).not.toBe(sha256(created?.token ?? ''));
    expect(texts(c).at(-1)).toBe('COMMIT');
    expectOneConnection(c);
  });

  it('refuses after a deadlock retry finds that the password changed meanwhile', async () => {
    const c = connection(
      [unchanged(), { ...unchanged(), storedHash: '$argon2id$new' }],
      (text, attempt) => (text === LOCK_PASSWORD && attempt === 0 ? deadlock() : undefined),
    );
    expect(await c.store.createVerifiedSession(NEW, VERIFIED, 'old-session')).toBeUndefined();
    expect(texts(c).some((t) => t.startsWith('INSERT') || t.startsWith('DELETE'))).toBe(false);
    expectOneConnection(c);
  });

  it('never puts the hash or the token in a statement’s text or parameters', async () => {
    const c = connection([unchanged()]);
    const created = await c.store.createVerifiedSession(NEW, VERIFIED, 'old-session');
    const everything = JSON.stringify(c.statements);
    expect(everything).not.toContain(VERIFIED.passwordHash);
    expect(everything).not.toContain(created?.token ?? 'no token');
  });

  it('cannot sign in without a transaction runner, and inserts nothing', async () => {
    const db = recordingPool();
    await expect(pgAuthStore(db.pool).createVerifiedSession(NEW, VERIFIED)).rejects.toThrow(
      'needs a transaction runner',
    );
    expect(db.statements).toEqual([]);
  });
});
