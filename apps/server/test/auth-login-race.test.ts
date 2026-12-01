// SPEC-001 E15 (2026-12-01): password sign-in against a reset or password change that commits
// after argon2 verified the password. The store is a fake that refuses a changed hash like the
// locked transaction does, so these tests pin what the route does with each answer and in which
// order. They can't show that real locks block each other (a Postgres test, held); the SQL itself
// is pinned in `auth-store.test.ts`. Nothing here runs a database.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { SESSION_COOKIE } from '../src/auth/session.js';
import { SessionAuth } from '../src/auth/sessions.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { FakeAttempts, FakeAuthStore } from './auth-fakes.js';
import { captureLogs, fakeWebDir, testConfig } from './helpers.js';

const ADA = 'ada-0000-0000-0000-000000000001';
const PASSWORD = 'correct horse battery';
const OLD_HASH = 'hash:correct horse battery';
const NEW_HASH = 'hash:a password set by a reset';

let apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.map((a) => a.close()));
  apps = [];
});

async function raceApp() {
  const config = testConfig({ logLevel: 'info', webDir: fakeWebDir() });
  const logs = captureLogs();
  const lifecycle = new Lifecycle();
  const store = new FakeAuthStore();
  store.users.set('ada@example.com', { userId: ADA, passwordHash: OLD_HASH });
  const attempts = new FakeAttempts();
  const clock = { now: new Date('2026-12-01T10:00:00Z') };
  const now = () => clock.now;
  const auth = new SessionAuth(store, { now });
  const closed: string[] = [];
  let signalClosed!: () => void;
  /** Resolves when the hub is first told to close sockets. */
  const closedFirst = new Promise<void>((resolve) => (signalClosed = resolve));
  /** What happened, in order, across the store, the attempts and the response. */
  const order: string[] = [];
  const hooks: { afterVerify?: () => void; failClear?: boolean } = {};
  const verifiedHashes: string[] = [];
  const succeeded = attempts.succeeded;
  attempts.succeeded = (attempt, key) => {
    order.push('attempts cleared');
    if (hooks.failClear) return Promise.reject(new Error('attempts store down'));
    return succeeded(attempt, key);
  };
  const create = store.createVerifiedSession;
  store.createVerifiedSession = (session, verified, replaces) => {
    order.push('locks, checks, insert');
    return create(session, verified, replaces);
  };
  const app = await buildApp({
    config,
    lifecycle,
    logger: createLogger(config, logs.stream),
    auth: {
      auth,
      store,
      attempts,
      now,
      closeSessions: (ids) => {
        closed.push(...ids);
        signalClosed();
        order.push('sockets closed');
      },
      // Cheap and controllable; the real argon2 is covered by auth-routes.test.ts.
      verify: (hash, password) => {
        verifiedHashes.push(hash);
        order.push('verify');
        const ok = hash === `hash:${password}`;
        // The window in which a reset can commit: after the check, before the locks.
        hooks.afterVerify?.();
        return Promise.resolve(ok);
      },
    },
  });
  app.addHook('onSend', async (request, _reply, payload) => {
    if (request.url === '/auth/login') order.push('response');
    return payload;
  });
  apps.push(app);
  lifecycle.markReady();
  const login = (password: string, cookie?: string, url = '/auth/login') =>
    app.inject({
      method: 'POST',
      url,
      payload: { email: 'ada@example.com', password },
      headers: cookie === undefined ? {} : { cookie },
    });
  const tokenOf = (res: { headers: Record<string, unknown> }) => {
    const set = [res.headers['set-cookie'] ?? []].flat().map(String);
    return (
      set
        .find((c) => c.startsWith(`${SESSION_COOKIE}=`))
        ?.split(';')[0]
        ?.split('=')[1] ?? ''
    );
  };
  /**
   * Ada signs in once, so the browser has a session that a second sign-in would replace. Then
   * forgets what that setup sign-in recorded in the order, the attempts and the log lines (emptied
   * in place, since `logs.text()` reads the same array), so a test sees only its own sign-in.
   */
  const withPreviousSession = async () => {
    const first = await login(PASSWORD);
    expect(first.statusCode).toBe(200);
    order.length = 0;
    attempts.rows = [];
    logs.lines.length = 0;
    return `${SESSION_COOKIE}=${tokenOf(first)}`;
  };
  /** What a reset does to the password and the sessions, in one step. */
  const reset = () => {
    store.users.set('ada@example.com', { userId: ADA, passwordHash: NEW_HASH });
  };
  return {
    app,
    store,
    attempts,
    clock,
    logs,
    closed,
    closedFirst,
    order,
    hooks,
    verifiedHashes,
    login,
    tokenOf,
    withPreviousSession,
    reset,
  };
}

/** The part of a response a client can see, without the per-request id and date. */
function visible(res: { statusCode: number; headers: Record<string, unknown>; json: <T>() => T }) {
  const { 'x-request-id': _id, date: _date, ...headers } = res.headers;
  const body = res.json<{ error?: { correlationId?: string } }>();
  if (body.error) delete body.error.correlationId;
  return { status: res.statusCode, headers, body };
}

/** Waits for `promise`, or fails with `message` after 5 s (a deadline, not a pause). */
async function within(promise: Promise<unknown>, message: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), 5000);
  });
  try {
    await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** One turn of the event loop, so a response's 'close' event has fired before a "never closed" check. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Ada signed in, then 10 minutes passed: her session is past `TOUCH_EVERY_MS`, so a lookup extends it. */
async function staleBrowser() {
  const t = await raceApp();
  const cookie = await t.withPreviousSession();
  const previousId = [...t.store.sessions.values()][0]?.id;
  t.clock.now = new Date(t.clock.now.getTime() + 10 * 60_000);
  t.store.touches.length = 0;
  return { t, cookie, previousId };
}

/** The old session's times as plain numbers, copied now (the fake's rows are mutated in place). */
function sessionTimes(t: Awaited<ReturnType<typeof raceApp>>, id: string | undefined) {
  const row = [...t.store.sessions.values()].find((s) => s.id === id);
  if (row === undefined) throw new Error('the previous session is gone');
  return { lastUsedAt: row.lastUsedAt.getTime(), expiresAt: row.expiresAt.getTime() };
}

describe('POST /auth/login with a session that is due to be extended (E15)', () => {
  // On the old code at f9acf86 (2026-12-01) this test got a 200 instead of a 401 (SPEC-001 D14).
  it('answers a refusal after the locks exactly like a wrong password, though it extended the old session, and sends no cookie', async () => {
    const wrongSide = await staleBrowser();
    const wrongBefore = sessionTimes(wrongSide.t, wrongSide.previousId);
    const wrong = await wrongSide.t.login('not the password', wrongSide.cookie);

    const raceSide = await staleBrowser();
    raceSide.t.hooks.afterVerify = () => raceSide.t.reset();
    const raceBefore = sessionTimes(raceSide.t, raceSide.previousId);
    const refused = await raceSide.t.login(PASSWORD, raceSide.cookie);

    expect(wrong.statusCode).toBe(401);
    expect(refused.statusCode).toBe(401);
    // The lookup really happened and moved the session, so this isn't passing for lack of one.
    expect(raceSide.t.store.touches).toEqual([raceSide.previousId]);
    // A wrong password never looks the session up.
    expect(wrongSide.t.store.touches).toEqual([]);
    expect(wrong.headers['set-cookie']).toBeUndefined();
    expect(refused.headers['set-cookie']).toBeUndefined();
    expect(visible(refused)).toEqual(visible(wrong));
    // `visible` drops the correlation id; each is still there, and they are the only difference.
    for (const res of [wrong, refused]) {
      expect(res.json<{ error: { correlationId: string } }>().error.correlationId).toMatch(/\S/);
    }
    expect(refused.json<{ error: { correlationId: string } }>().error.correlationId).not.toBe(
      wrong.json<{ error: { correlationId: string } }>().error.correlationId,
    );
    // The refusal moved the old session in the database (the fake mutates its object in place, so
    // the values were copied before each sign-in); a wrong password left it alone. This is the
    // difference E15 admits to, and the reason the refusal must not send that session's cookies.
    const raceAfter = sessionTimes(raceSide.t, raceSide.previousId);
    expect(raceAfter.lastUsedAt).toBeGreaterThan(raceBefore.lastUsedAt);
    expect(raceAfter.expiresAt).toBeGreaterThan(raceBefore.expiresAt);
    expect(sessionTimes(wrongSide.t, wrongSide.previousId)).toEqual(wrongBefore);
  });

  it('sends no old cookie when the URL has a query string either', async () => {
    const { t, cookie } = await staleBrowser();
    t.hooks.afterVerify = () => t.reset();
    const res = await t.login(PASSWORD, cookie, '/auth/login?next=%2Fissues');
    expect(res.statusCode).toBe(401);
    expect(t.store.touches).toHaveLength(1);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('sends no old cookie when the transaction fails (500)', async () => {
    const { t, cookie } = await staleBrowser();
    t.store.failNextCreate = true;
    const res = await t.login(PASSWORD, cookie);
    expect(res.statusCode).toBe(500);
    expect(t.store.touches).toHaveLength(1);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('on success sets only the new session’s cookies, whether or not the URL has a query string', async () => {
    for (const url of ['/auth/login', '/auth/login?next=%2Fissues']) {
      const { t, cookie, previousId } = await staleBrowser();
      const res = await t.login(PASSWORD, cookie, url);
      expect(res.statusCode).toBe(200);
      const set = [res.headers['set-cookie'] ?? []].flat().map(String);
      expect(set).toHaveLength(2);
      expect(set[0]?.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
      expect(set[1]?.startsWith('surface_csrf=')).toBe(true);
      const token = t.tokenOf(res);
      expect(token).not.toBe(cookie.split('=')[1]);
      // The one stored session is the new one, and its hash is the new token's.
      const stored = [...t.store.sessions.entries()];
      expect(stored).toHaveLength(1);
      expect(stored[0]?.[1].id).not.toBe(previousId);
      expect(stored[0]?.[0]).toBe(createHash('sha256').update(token).digest('hex'));
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  // Other routes still send a session's cookies again when they extend it: see
  // auth-routes.test.ts, 'sends the cookies again when it extends the session…'.
});

describe('POST /auth/login when the password changes after it was verified (E15)', () => {
  it('refuses with exactly the answer of a wrong password: no cookie, no session, no success line', async () => {
    const baseline = await raceApp();
    const wrong = await baseline.login('not the password');

    const t = await raceApp();
    t.hooks.afterVerify = () => t.reset(); // the reset commits between argon2 and the lock
    const res = await t.login(PASSWORD);

    expect(visible(res)).toEqual(visible(wrong));
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(t.store.sessions.size).toBe(0);
    expect(t.store.inserted).toEqual([]);
    expect(t.logs.lines.some((l) => l['event'] === 'auth.login')).toBe(false);
    const failed = t.logs.lines.filter((l) => l['event'] === 'auth.login_failed');
    expect(failed.map((l) => l['reason'])).toEqual(['incorrect']);
  });

  it('leaves the reserved attempt in place as a failure and clears nothing', async () => {
    const t = await raceApp();
    t.hooks.afterVerify = () => t.reset();
    await t.login(PASSWORD);
    expect(t.attempts.rows).toHaveLength(2); // the account's and the IP's
    expect(t.order).not.toContain('attempts cleared');
  });

  it('keeps the browser’s existing session and its sockets', async () => {
    const t = await raceApp();
    const cookie = await t.withPreviousSession();
    const previousId = [...t.store.sessions.values()][0]?.id;
    t.hooks.afterVerify = () => t.reset();
    const res = await t.login(PASSWORD, cookie);
    await flush();
    expect(res.statusCode).toBe(401);
    expect([...t.store.sessions.values()].map((s) => s.id)).toEqual([previousId]);
    expect(t.closed).toEqual([]);
    expect(t.order).not.toContain('sockets closed');
  });

  // The fake has one row per user, so a deactivated user and a deleted password row look like a
  // deleted user here; `auth-store.test.ts` tells all five apart in SQL.
  it.each([
    [
      'the user was deleted or deactivated',
      (t: Awaited<ReturnType<typeof raceApp>>) => t.store.users.delete('ada@example.com'),
    ],
    [
      'the user got a new email',
      (t: Awaited<ReturnType<typeof raceApp>>) => {
        const row = t.store.users.get('ada@example.com');
        t.store.users.delete('ada@example.com');
        if (row) t.store.users.set('ada@new.example', row);
      },
    ],
  ])('refuses alike when %s', async (_name, change) => {
    const baseline = await raceApp();
    const wrong = await baseline.login('not the password');
    const t = await raceApp();
    t.hooks.afterVerify = () => change(t);
    const res = await t.login(PASSWORD);
    expect(visible(res)).toEqual(visible(wrong));
    expect(t.store.sessions.size).toBe(0);
    expect(t.logs.lines.some((l) => l['event'] === 'auth.login')).toBe(false);
  });
});

describe('POST /auth/login when nothing changed (E15)', () => {
  it('verifies, then locks and inserts, then clears the attempts, answers, and only then closes sockets', async () => {
    const t = await raceApp();
    const cookie = await t.withPreviousSession();
    const previousId = [...t.store.sessions.values()][0]?.id;
    const res = await t.login(PASSWORD, cookie);
    expect(res.statusCode).toBe(200);
    const set = [res.headers['set-cookie'] ?? []].flat().map(String);
    expect(set).toHaveLength(2);
    // Q11: the previous session is gone, the new one is the only one, and its sockets closed.
    expect(t.store.sessions.size).toBe(1);
    expect([...t.store.sessions.values()][0]?.id).not.toBe(previousId);
    await within(t.closedFirst, 'the previous session’s sockets were never closed');
    expect(t.closed).toEqual([previousId]);
    expect(t.order).toEqual([
      'verify',
      'locks, checks, insert',
      'attempts cleared',
      'response',
      'sockets closed',
    ]);
    expect(t.attempts.rows).toEqual([]);
    expect(t.logs.lines.filter((l) => l['event'] === 'auth.login')).toHaveLength(1);
  });

  it('hands the store the email, the user and the very hash that argon2 was given, and runs argon2 once', async () => {
    const t = await raceApp();
    const cookie = await t.withPreviousSession();
    const previousId = [...t.store.sessions.values()][0]?.id;
    t.verifiedHashes.length = 0;
    t.store.verifiedCalls.length = 0;
    await t.login(PASSWORD, cookie);
    expect(t.verifiedHashes).toEqual([OLD_HASH]);
    const [call] = t.store.verifiedCalls;
    expect(call?.verified).toEqual({
      userId: ADA,
      email: 'ada@example.com',
      passwordHash: OLD_HASH,
    });
    expect(call?.replaces).toBe(previousId);
    expect(previousId).toBeDefined();
  });

  it('with no previous session ends and closes nothing', async () => {
    const t = await raceApp();
    await t.login(PASSWORD);
    expect(t.store.verifiedCalls[0]?.replaces).toBeUndefined();
    expect(t.closed).toEqual([]);
  });
});

describe('POST /auth/login when the transaction fails (E15)', () => {
  it('sends no cookie, clears no attempts, keeps the previous session and logs no success', async () => {
    const t = await raceApp();
    const cookie = await t.withPreviousSession();
    const previousId = [...t.store.sessions.values()][0]?.id;
    t.store.failNextCreate = true;
    const res = await t.login(PASSWORD, cookie);
    await flush();
    expect(res.statusCode).toBe(500);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(t.order).not.toContain('attempts cleared');
    expect(t.attempts.rows).toHaveLength(2);
    expect([...t.store.sessions.values()].map((s) => s.id)).toEqual([previousId]);
    expect(t.closed).toEqual([]);
    expect(t.logs.lines.some((l) => l['event'] === 'auth.login')).toBe(false);
  });

  it('still signs in when only clearing the attempts fails after the commit, and logs the failure', async () => {
    const t = await raceApp();
    t.hooks.failClear = true;
    const res = await t.login(PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toBeDefined();
    expect(t.store.sessions.size).toBe(1);
    expect(t.logs.text()).toContain('could not clear the sign-in attempts');
  });
});

describe('POST /auth/login logs and answers without secrets (E15)', () => {
  it('never carries the password, a hash or the session token, on success, refusal or failure', async () => {
    const outcomes: { text: string; secrets: string[] }[] = [];
    const run = async (setup: (t: Awaited<ReturnType<typeof raceApp>>) => void) => {
      const t = await raceApp();
      setup(t);
      const res = await t.login(PASSWORD);
      const token = t.tokenOf(res);
      outcomes.push({
        text: `${t.logs.text()}\n${res.body}`,
        secrets: [PASSWORD, OLD_HASH, NEW_HASH, ...(token ? [token] : [])],
      });
    };
    await run(() => undefined);
    await run((t) => (t.hooks.afterVerify = () => t.reset()));
    await run((t) => (t.store.failNextCreate = true));
    expect(outcomes).toHaveLength(3);
    for (const { text, secrets } of outcomes) {
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });
});
