// PLAN-060 S3a, SPEC-060 §4.5, §4.6 and §6.2: a password reset revokes every API key of the user,
// a password change does only when asked, in the order of locks and writes the spec requires.
// AC-14 and the recovery lines of AC-15. No Postgres: the in-memory stand-ins below run the real
// `revokeUserApiKeys` and `lockUserRow` through a fake that reads the statements they send, so a
// change to the SQL's shape or parameter order fails here.
//
// A unit test can pin the order of the locks and writes, but it can't prove the locks work: that is
// `api-key-races.int.test.ts` (AC-21), which needs migration 0019. Results, including the one test
// that failed first (the audit lines' exact field list lacked `reqId`, which Fastify's request
// logger adds): PLAN-060's S3a "As built" note.
import { userActor } from '@surface/domain';
import { userChangePassword } from '@surface/operations';
import { CSRF_COOKIE, CSRF_HEADER } from '@surface/sync-protocol';
import { getTableName } from 'drizzle-orm';
import { PgDialect, type PgTable } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { revokeUserApiKeys, type RunSql } from '../src/auth/api-keys.js';
import { lockUserRow } from '../src/auth/api-keys.js';
import { cancelMagicLinks } from '../src/mail/link-tokens.js';
import type { AttemptStore } from '../src/auth/attempts.js';
import { csrfToken } from '../src/auth/csrf.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { SESSION_COOKIE, type NewSession } from '../src/auth/session.js';
import { SessionAuth } from '../src/auth/sessions.js';
import type { SessionSelection } from '../src/auth/store.js';
import type { HandlerContext } from '../src/executor/context.js';
import type { WithTransaction } from '../src/executor/transaction.js';
import { PG_ACCOUNT_STORE, registerAccountRoutes } from '../src/handlers/account/routes.js';
import type { AccountStore } from '../src/handlers/account/routes.js';
import changePassword from '../src/handlers/users/change-password.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { hashLinkToken, type LinkKind } from '../src/mail/link-tokens.js';
import { FakeAttempts, FakeAuthStore } from './auth-fakes.js';
import { captureLogs, fakeWebDir, testConfig } from './helpers.js';

const ADA = '01930000-0000-7000-8000-00000000ada1';
const BEN = '01930000-0000-7000-8000-00000000be01';
const NOW = new Date('2026-11-30T10:00:00Z');
const NEW_PASSWORD = 'a brand new passphrase';
const OLD_PASSWORD = 'an old enough passphrase';
const DIALECT = new PgDialect({ casing: 'snake_case' });

// What a leak would look like: every one of these is planted in the stored rows and must never
// appear in a log line, an audit line or an error body.
const ADA_TOKEN = 'sfc_ADAADAADAADAADAADAADAADAADAADAADAADAADAADAA';
const ADA_HASH = 'a'.repeat(63) + '1';
const BEN_HASH = 'b'.repeat(63) + '2';
const KEY_NAME = 'Deploy script (private name)';

interface KeyRow {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  keyHash: string;
  permissions: string[] | null;
  allowDestructive: boolean;
  revokedAt: Date | null;
  revokedById: string | null;
}

function key(id: number, userId: string, overrides: Partial<KeyRow> = {}): KeyRow {
  return {
    id: `01930000-0000-7000-8000-0000000000${String(id).padStart(2, '0')}`,
    userId,
    name: KEY_NAME,
    prefix: 'sfc_ADAA',
    keyHash: userId === ADA ? ADA_HASH : BEN_HASH,
    permissions: null,
    allowDestructive: false,
    revokedAt: null,
    revokedById: null,
    ...overrides,
  };
}

interface StoredLink {
  kind: LinkKind;
  userId: string;
  token: string;
  used: boolean;
  expired: boolean;
}

/**
 * The tables a recovery touches, in memory, with a step log. A statement that reaches `run` is
 * read as the SQL it is: the lock, or the revoke with its parameters in order.
 */
class Tables {
  steps: string[] = [];
  keys: KeyRow[] = [];
  links: StoredLink[] = [];
  passwords = new Map<string, string>();
  /** The users table, as far as the link lookups read it: who exists and who is active. */
  users = new Map([
    [ADA, { active: true }],
    [BEN, { active: true }],
  ]);
  statements: { text: string; params: unknown[] }[] = [];
  /**
   * Runs when `lockUser` is called, before it answers: the other transactions that commit while
   * this one waits for the row lock (a key created, a new link issued).
   */
  whileWaitingForLock: (() => void) | undefined;
  /** Makes the transaction fail after this step, to see everything roll back. */
  failAfter: string | undefined;
  /**
   * Runs at the commit: a separate step after the transaction's callback has returned, so a test
   * can see what had been written at that moment. It doesn't run when the callback throws.
   */
  atCommit: (() => void) | undefined;
  /** How many transactions returned from their callback, so committed. */
  commits = 0;

  constructor(readonly sessions: FakeAuthStore) {}

  run: RunSql = (statement: SQL) => {
    const { sql: text, params } = DIALECT.sqlToQuery(statement);
    this.statements.push({ text, params });
    const flat = text.replace(/\s+/g, ' ').trim();
    if (/^SELECT 1 AS locked FROM users WHERE id = \$1 FOR NO KEY UPDATE$/.test(flat)) {
      this.steps.push(`lock user ${String(params[0])}`);
      this.whileWaitingForLock?.();
      return Promise.resolve(this.users.has(String(params[0])) ? [{ locked: 1 }] : []);
    }
    if (flat === 'DELETE FROM magic_link_tokens WHERE user_id = $1 AND used_at IS NULL') {
      this.steps.push('cancel magic links');
      return Promise.resolve([]);
    }
    if (flat === 'DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL') {
      this.steps.push('cancel reset links');
      return Promise.resolve([]);
    }
    if (flat.startsWith('UPDATE api_keys SET revoked_at = $1, revoked_by_id = $2 WHERE id IN')) {
      const [at, revokedById, userId] = params as [Date, string | null, string];
      this.steps.push(`revoke keys of ${userId}`);
      const rows = this.keys
        .filter((k) => k.userId === userId && k.revokedAt === null)
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      for (const k of rows) {
        k.revokedAt = at;
        k.revokedById = revokedById;
      }
      return Promise.resolve(
        rows.map((k) => ({
          id: k.id,
          user_id: k.userId,
          permissions: k.permissions,
          allow_destructive: k.allowDestructive,
        })),
      );
    }
    throw new Error(`unexpected statement: ${flat}`);
  };

  /** A transaction: if `fn` throws, every table is put back and the step log keeps its steps. */
  withTransaction: WithTransaction = async (fn) => {
    const keys = this.keys.map((k) => ({ ...k }));
    const links = this.links.map((l) => ({ ...l }));
    const passwords = new Map(this.passwords);
    const sessions = new Map(this.sessions.sessions);
    try {
      const result = await fn(Object.create(null) as never);
      this.commits += 1; // not a step: the refusal tests pin `steps` exactly
      this.atCommit?.();
      return result;
    } catch (error) {
      Object.assign(this, { keys, links, passwords });
      this.sessions.sessions.clear();
      for (const [k, v] of sessions) this.sessions.sessions.set(k, v);
      throw error;
    }
  };

  /** A deactivated user (SPEC-060 §4.5: `u.active` is part of both link lookups). */
  deactivate(userId: string): void {
    const user = this.users.get(userId);
    if (user === undefined) throw new Error(`no user ${userId}`);
    user.active = false;
  }

  /** A stored link by its token. Throws if there is none, so a setup can't silently skip. */
  link(token: string): StoredLink {
    const found = this.links.find((l) => l.token === token);
    if (found === undefined) throw new Error(`no link ${token}`);
    return found;
  }

  /**
   * What both real lookups (`linkUser`, `useLink`) match: an unused, unexpired link whose user
   * exists (the JOIN) and is active (`u.active`). The real SQL of both is pinned further down.
   */
  private usableLink(kind: LinkKind, token: string): StoredLink | undefined {
    return this.links.find(
      (l) =>
        l.kind === kind &&
        l.token === token &&
        !l.used &&
        !l.expired &&
        this.users.get(l.userId)?.active === true,
    );
  }

  private step(name: string): void {
    this.steps.push(name);
    if (this.failAfter === name) throw new Error('boom after ' + name);
  }

  store: AccountStore = {
    activeUserByEmail: () => Promise.resolve(undefined),
    workspaceName: () => Promise.resolve('Acme'),
    issueLink: () => Promise.reject(new Error('not used here')),
    linkUser: (_db, kind, token) => {
      this.steps.push('read link user');
      return Promise.resolve(this.usableLink(kind, token)?.userId);
    },
    lockUser: (_db, userId) => lockUserRow(this.run, userId),
    // The real locks and cancel of E16 are pinned in account-magic-link-race.test.ts.
    lockCredentials: () => Promise.resolve(),
    lockPasswordRow: () => Promise.resolve(),
    cancelMagicLinks: (_db, userId) => cancelMagicLinks(this.run, userId),
    useLink: (_db, kind, token) => {
      this.steps.push('use link');
      const link = this.usableLink(kind, token);
      if (link === undefined) return Promise.resolve(undefined);
      link.used = true;
      return Promise.resolve(link.userId);
    },
    setPasswordHash: (_db, userId, hash) => {
      this.step('set password');
      this.passwords.set(userId, hash);
      return Promise.resolve();
    },
    endSessions: (_db, userId: string, which: SessionSelection) => {
      this.step(`end sessions ${'all' in which ? 'all' : 'one'}`);
      const ended: string[] = [];
      for (const [hash, s] of this.sessions.sessions) {
        const matches =
          s.userId === userId &&
          ('all' in which || ('only' in which ? s.id === which.only : s.id !== which.except));
        if (matches) {
          ended.push(s.id);
          this.sessions.sessions.delete(hash);
        }
      }
      return Promise.resolve(ended);
    },
    revokeApiKeys: async (_db, userId, options) => {
      const revoked = await revokeUserApiKeys(this.run, userId, options);
      this.step(`revoked ${String(revoked.length)}`);
      return revoked;
    },
    createSession: (_db, session: NewSession) => {
      this.step('create session');
      return this.sessions.createSession(session);
    },
  };

  addLink(token: string, userId = ADA, flags: Partial<StoredLink> = {}): void {
    this.links.push({
      kind: 'passwordReset',
      userId,
      token,
      used: false,
      expired: false,
      ...flags,
    });
  }
}

let apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.map((a) => a.close()));
  apps = [];
});

async function recoveryApp() {
  const config = testConfig({ logLevel: 'info', webDir: fakeWebDir() });
  const origin = new URL(config.publicUrl).origin;
  const logs = captureLogs();
  const lifecycle = new Lifecycle();
  const sessions = new FakeAuthStore();
  const tables = new Tables(sessions);
  const now = () => NOW;
  const auth = new SessionAuth(sessions, { now });
  const closed: string[] = [];
  const app = await buildApp({
    config,
    lifecycle,
    logger: createLogger(config, logs.stream),
    auth: { auth, store: sessions, attempts: new FakeAttempts(), now },
  });
  registerAccountRoutes(app, {
    auth,
    attempts: new FakeAttempts(),
    lifecycle,
    secureCookies: config.secureCookies,
    sessionSecret: config.sessionSecret,
    allowedOrigin: origin,
    publicUrl: config.publicUrl,
    email: { enabled: false, enqueue: () => Promise.resolve(false) },
    withTransaction: tables.withTransaction,
    store: tables.store,
    closeSessions: (ids) => void closed.push(...ids),
    now,
  });
  apps.push(app);
  lifecycle.markReady();
  const reset = (token: string, password = NEW_PASSWORD, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: '/auth/reset',
      payload: { token, password },
      headers: { origin, ...headers },
    });
  const browserOf = async (userId: string) => {
    const session = await sessions.createSession({
      userId,
      userAgent: undefined,
      ip: undefined,
      now: NOW,
    });
    const csrf = csrfToken(config.sessionSecret, session.id);
    return {
      id: session.id,
      headers: {
        cookie: `${SESSION_COOKIE}=${session.token}; ${CSRF_COOKIE}=${csrf}`,
        [CSRF_HEADER]: csrf,
      },
    };
  };
  const auditLines = () => logs.lines.filter((l) => l['audit'] === true);
  return { app, logs, tables, sessions, closed, reset, browserOf, auditLines };
}

const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);
const cookieNames = (res: { headers: { 'set-cookie'?: string | string[] | undefined } }) =>
  [res.headers['set-cookie'] ?? []].flat().map((c) => c.split('=')[0]);

describe('POST /auth/reset revokes API keys (SPEC-060 §4.5, Q4; AC-14)', () => {
  it('revokes every active key of the user, and only that user’s', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [
      key(1, ADA),
      key(2, ADA, { permissions: ['read'] }),
      key(3, ADA, { permissions: ['write'], allowDestructive: true }),
      key(4, BEN),
    ];
    const res = await reset('reset-1');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, result: { userId: ADA } });
    const [a1, a2, a3, b4] = tables.keys;
    for (const k of [a1, a2, a3]) {
      expect(k?.revokedAt).toEqual(NOW);
      // A reset has no signed-in actor, so nobody is recorded as having revoked them (§4.1).
      expect(k?.revokedById).toBeNull();
    }
    expect(b4?.revokedAt).toBeNull();
  });

  it('leaves keys that were already revoked as they were, and writes no line for them', async () => {
    const { tables, reset, auditLines } = await recoveryApp();
    tables.addLink('reset-1');
    const earlier = new Date('2026-11-01T00:00:00Z');
    tables.keys = [key(1, ADA, { revokedAt: earlier, revokedById: ADA }), key(2, ADA)];
    await reset('reset-1');
    expect(tables.keys[0]).toMatchObject({ revokedAt: earlier, revokedById: ADA });
    expect(tables.keys[1]?.revokedAt).toEqual(NOW);
    const lines = auditLines().filter((l) => l['event'] === 'api_key.revoked');
    expect(lines.map((l) => l['apiKeyId'])).toEqual([tables.keys[1]?.id]);
  });

  it('works for a user with no keys', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    expect((await reset('reset-1')).statusCode).toBe(200);
    expect(tables.steps).toContain('revoked 0');
  });

  it('reads the link’s user, locks that user’s row, uses the link, then writes (§4.6 rule 3, 4)', async () => {
    const { tables, reset, browserOf } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    await browserOf(ADA);
    await reset('reset-1');
    expect(tables.steps).toEqual([
      // Nothing is locked or used before the user's row is.
      'read link user',
      `lock user ${ADA}`,
      'use link',
      'set password',
      'end sessions all',
      'cancel magic links',
      `revoke keys of ${ADA}`,
      'revoked 1',
      'create session',
    ]);
  });

  it('locks the row of the link’s user with FOR NO KEY UPDATE, and nothing stronger', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    await reset('reset-1');
    // Exactly one statement reads `users`, it is this one, and it is for the link's user.
    const onUsers = tables.statements.filter((s) => /\bFROM users\b/.test(s.text));
    expect(onUsers.map((s) => s.text.replace(/\s+/g, ' ').trim())).toEqual([
      'SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE',
    ]);
    expect(onUsers[0]?.params).toEqual([ADA]);
  });

  it('revokes a key created under the lock while the reset waited for it (E13, first half)', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    // `apiKey.create` held the user's row, inserted this key and committed; the reset got the
    // lock after, so its revoke (a new statement) sees it.
    tables.whileWaitingForLock = () =>
      void tables.keys.push(key(2, ADA, { permissions: ['read'] }));
    const res = await reset('reset-1');
    expect(res.statusCode).toBe(200);
    expect(tables.keys.every((k) => k.revokedAt !== null)).toBe(true);
  });

  it('is all or nothing: a failure after the revoke puts the keys, password and link back', async () => {
    const { tables, reset, sessions, closed, auditLines, logs } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    tables.passwords.set(ADA, 'old-hash');
    const phone = await sessions.createSession({
      userId: ADA,
      userAgent: undefined,
      ip: undefined,
      now: NOW,
    });
    tables.failAfter = 'create session';
    const res = await reset('reset-1');
    expect(res.statusCode).toBe(500);
    expect(tables.keys[0]?.revokedAt).toBeNull();
    expect(tables.passwords.get(ADA)).toBe('old-hash');
    expect(tables.links[0]?.used).toBe(false);
    expect([...sessions.sessions.values()].map((s) => s.id)).toContain(phone.id);
    // Nothing was announced for a change that didn't happen.
    expect(closed).toEqual([]);
    expect(auditLines().filter((l) => l['event'] === 'api_key.revoked')).toEqual([]);
    expect(logs.text()).not.toContain('auth.password_reset"');
  });

  it('writes the audit lines only after the transaction commits', async () => {
    const { tables, reset, auditLines } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA), key(2, ADA, { permissions: ['read'] })];
    // The commit is its own step, after the callback returned. A call moved to the end of the
    // callback would already have written its lines by then.
    let atCommit = -1;
    tables.atCommit = () => {
      atCommit = auditLines().length;
    };
    await reset('reset-1');
    expect(atCommit).toBe(0);
    expect(tables.commits).toBe(1);
    const lines = auditLines();
    expect(lines.map((l) => l['event'])).toEqual([
      'auth.password_reset',
      'api_key.revoked',
      'api_key.revoked',
    ]);
    expect(lines.slice(1).map((l) => l['apiKeyId'])).toEqual(ids(tables.keys));
  });
});

describe('POST /auth/reset refuses a link that is not usable (E18)', () => {
  const REFUSED = {
    ok: false,
    error: {
      code: 'UNAUTHENTICATED',
      message: 'This reset link has expired or was already used. Ask for a new one.',
    },
  };
  const withoutId = (body: { error: object } & Record<string, unknown>) => ({
    ...body,
    error: { ...body.error, correlationId: undefined },
  });

  async function untouched(setup: (t: Tables) => void) {
    const app = await recoveryApp();
    app.tables.keys = [key(1, ADA)];
    app.tables.passwords.set(ADA, 'old-hash');
    setup(app.tables);
    const phone = await app.browserOf(ADA);
    const sessionsBefore = [...app.sessions.sessions.keys()];
    const res = await app.reset('the-token');
    expect(res.statusCode).toBe(401);
    expect(withoutId(res.json())).toEqual(withoutId({ ...REFUSED }));
    // No key revoked, no password written, no session ended or made, no cookie, no line about keys.
    expect(app.tables.keys[0]?.revokedAt).toBeNull();
    expect(app.tables.passwords.get(ADA)).toBe('old-hash');
    expect(app.tables.steps).not.toContain('set password');
    expect(app.tables.steps).not.toContain('end sessions all');
    expect(app.tables.steps).not.toContain('create session');
    expect([...app.sessions.sessions.keys()]).toEqual(sessionsBefore);
    expect([...app.sessions.sessions.values()].map((x) => x.id)).toContain(phone.id);
    expect(app.closed).toEqual([]);
    expect(cookieNames(res)).not.toContain(SESSION_COOKIE);
    expect(app.auditLines().filter((l) => l['event'] === 'api_key.revoked')).toEqual([]);
    return app;
  }

  it('an unknown link: nothing is locked, used or revoked', async () => {
    const { tables } = await untouched(() => undefined);
    expect(tables.steps).toEqual(['read link user']);
  });

  it('a used link: nothing is locked, used or revoked', async () => {
    const { tables } = await untouched((t) => t.addLink('the-token', ADA, { used: true }));
    expect(tables.steps).toEqual(['read link user']);
  });

  it('an expired link: nothing is locked, used or revoked', async () => {
    const { tables } = await untouched((t) => t.addLink('the-token', ADA, { expired: true }));
    expect(tables.steps).toEqual(['read link user']);
  });

  it('a link replaced while the reset waited for the lock fails at use, changing nothing', async () => {
    const { tables } = await untouched((t) => {
      t.addLink('the-token');
      // `issueLink` held the user's row, issued a new link and committed: the old one is gone.
      t.whileWaitingForLock = () => {
        t.link('the-token').used = true;
        t.addLink('the-new-token');
      };
    });
    // It did lock, and then the link check failed; it wrote nothing.
    expect(tables.steps).toEqual(['read link user', `lock user ${ADA}`, 'use link']);
    expect(tables.links.find((l) => l.token === 'the-new-token')?.used).toBe(false);
  });

  it('a link that expires while the reset waited for the lock fails at use', async () => {
    const { tables } = await untouched((t) => {
      t.addLink('the-token');
      t.whileWaitingForLock = () => {
        t.link('the-token').expired = true;
      };
    });
    expect(tables.steps.at(-1)).toBe('use link');
  });

  it('a link whose user row is gone when the lock is taken uses nothing', async () => {
    const { tables } = await untouched((t) => {
      t.addLink('the-token');
      // Gone between the first read and the lock: the lock finds no row, so the link is not used.
      t.whileWaitingForLock = () => void t.users.delete(ADA);
    });
    expect(tables.steps).toEqual(['read link user', `lock user ${ADA}`]);
    expect(tables.links.map((l) => l.used)).toEqual([false]);
  });

  it('a link whose user was deactivated before the first read: nothing is locked, used or revoked', async () => {
    const { tables } = await untouched((t) => {
      t.addLink('the-token');
      t.deactivate(ADA);
    });
    expect(tables.steps).toEqual(['read link user']);
    expect(tables.statements).toEqual([]);
    expect(tables.links.map((l) => l.used)).toEqual([false]);
  });

  it('a user deactivated while the reset waited for the lock: it locked, then the link check refused', async () => {
    const { tables } = await untouched((t) => {
      t.addLink('the-token');
      t.whileWaitingForLock = () => t.deactivate(ADA);
    });
    // The lock was taken and the link looked at again; the link stays unused.
    expect(tables.steps).toEqual(['read link user', `lock user ${ADA}`, 'use link']);
    expect(tables.links.map((l) => l.used)).toEqual([false]);
  });

  it('the second use of a link revokes nothing, so a key made after the first reset stays', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    expect((await reset('reset-1')).statusCode).toBe(200);
    // Made after the reset, by the person who recovered the account.
    tables.keys.push(key(2, ADA));
    expect((await reset('reset-1', 'another passphrase')).statusCode).toBe(401);
    expect(tables.keys[1]?.revokedAt).toBeNull();
  });

  it('answers an unknown, used, expired and replaced link in one way', async () => {
    const bodies: unknown[] = [];
    for (const setup of [
      (_t: Tables) => undefined,
      (t: Tables) => t.addLink('the-token', ADA, { used: true }),
      (t: Tables) => t.addLink('the-token', ADA, { expired: true }),
      (t: Tables) => {
        t.addLink('the-token');
        t.deactivate(ADA);
      },
      (t: Tables) => {
        t.addLink('the-token');
        t.whileWaitingForLock = () => t.deactivate(ADA);
      },
      (t: Tables) => {
        t.addLink('the-token');
        t.whileWaitingForLock = () => void t.users.delete(ADA);
      },
      (t: Tables) => {
        t.addLink('the-token');
        t.whileWaitingForLock = () => {
          t.link('the-token').used = true;
          t.addLink('the-new-token');
        };
      },
    ]) {
      const app = await recoveryApp();
      setup(app.tables);
      const res = await app.reset('the-token');
      bodies.push({
        status: res.statusCode,
        body: withoutId(res.json()),
        type: res.headers['content-type'],
        cookies: cookieNames(res),
        // The one line it writes says the same, whatever the reason.
        audit: app.auditLines().map((l) => [l['event'], l['reason']]),
      });
    }
    expect(bodies[0]).toMatchObject({ status: 401 });
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
  });

  it('refuses a link that names another user than the one it locked, rolling back', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    // A broken store: it read Ada's link but `useLink` says Ben's.
    const original = tables.store.useLink;
    tables.store.useLink = async (...args) => {
      await original(...args);
      return BEN;
    };
    const res = await reset('reset-1');
    expect(res.statusCode).toBe(500);
    expect(tables.keys[0]?.revokedAt).toBeNull();
    expect(tables.passwords.size).toBe(0);
  });

  it('refuses a too-short password before anything is read or locked, keeping the link', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    const res = await reset('reset-1', 'short');
    expect(res.statusCode).toBe(400);
    expect(tables.steps).toEqual([]);
    expect(tables.links[0]?.used).toBe(false);
    expect(tables.keys[0]?.revokedAt).toBeNull();
  });

  it('refuses another site’s page before anything is read or locked', async () => {
    const { tables, reset } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    const res = await reset('reset-1', NEW_PASSWORD, { origin: 'https://evil.example' });
    expect(res.statusCode).toBe(403);
    expect(tables.steps).toEqual([]);
    expect(tables.keys[0]?.revokedAt).toBeNull();
  });
});

describe('the audit lines of a reset (SPEC-060 §6.2; AC-15)', () => {
  it('writes one api_key.revoked line per key, with the reason and no secret', async () => {
    const { tables, reset, auditLines, logs } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [
      key(1, ADA),
      key(2, ADA, { permissions: ['read', 'create_issues'] }),
      key(3, ADA, { permissions: ['admin'], allowDestructive: true }),
      key(4, BEN),
    ];
    await reset('reset-1');
    const lines = auditLines().filter((l) => l['event'] === 'api_key.revoked');
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => l['apiKeyId'])).toEqual(ids(tables.keys.slice(0, 3)));
    for (const line of lines) {
      expect(line).toMatchObject({
        audit: true,
        level: 'info',
        userId: ADA,
        reason: 'password_reset',
      });
      // A reset has no actor.
      expect(line).not.toHaveProperty('actorId');
      expect(Object.keys(line).sort()).toEqual(
        [
          'allowDestructive',
          'apiKeyId',
          'audit',
          'event',
          'level',
          'msg',
          'permissions',
          'reason',
          // Fastify's request logger adds the request id to every line of the request
          // (`requestIdLogLabel: 'reqId'`, app.ts), so the audit lines carry it too.
          'reqId',
          'time',
          'userId',
        ].sort(),
      );
    }
    // One request: the same non-empty id on the three key lines and on its password_reset line.
    const resetLine = auditLines().find((l) => l['event'] === 'auth.password_reset');
    const reqId = lines[0]?.['reqId'];
    expect(typeof reqId).toBe('string');
    expect(reqId).not.toBe('');
    expect(resetLine?.['reqId']).toBe(reqId);
    expect(lines.map((l) => l['reqId'])).toEqual([reqId, reqId, reqId]);
    expect(lines.map((l) => l['permissions'])).toEqual([
      'full',
      ['read', 'create_issues'],
      ['admin'],
    ]);
    expect(lines.map((l) => l['allowDestructive'])).toEqual([false, false, true]);
    // Never the name, prefix, hash or secret.
    const text = logs.text();
    for (const secret of [KEY_NAME, 'sfc_ADAA', ADA_HASH, BEN_HASH, ADA_TOKEN]) {
      expect(text).not.toContain(secret);
    }
  });

  it('writes the key lines after the password_reset line, and none when there are no keys', async () => {
    const { tables, reset, auditLines } = await recoveryApp();
    tables.addLink('reset-1');
    tables.keys = [key(1, ADA)];
    await reset('reset-1');
    expect(auditLines().map((l) => l['event'])).toEqual(['auth.password_reset', 'api_key.revoked']);
    const second = await recoveryApp();
    second.tables.addLink('reset-1');
    await second.reset('reset-1');
    expect(second.auditLines().map((l) => l['event'])).toEqual(['auth.password_reset']);
  });

  it('never logs the link token, the password or a key hash, in success or failure', async () => {
    const { tables, reset, logs } = await recoveryApp();
    tables.addLink('reset-link-token-xyz');
    tables.keys = [key(1, ADA)];
    const ok = await reset('reset-link-token-xyz', 'the new password phrase');
    const failed = await reset('reset-link-token-xyz', 'another password phrase');
    for (const res of [ok, failed]) {
      expect(res.body).not.toContain(ADA_HASH);
      expect(res.body).not.toContain('reset-link-token-xyz');
    }
    const text = logs.text();
    for (const secret of [
      'reset-link-token-xyz',
      'the new password phrase',
      'another password phrase',
      ADA_HASH,
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('the real SQL of a reset (PG_ACCOUNT_STORE), as the statements it sends', () => {
  function recordingDb(answers: Record<string, Record<string, unknown>[]> = {}) {
    const sent: { text: string; params: unknown[] }[] = [];
    const db = {
      query: (text: string, params: unknown[] = []) => {
        sent.push({ text: text.replace(/\s+/g, ' ').trim(), params });
        const rows = Object.entries(answers).find(([needle]) => text.includes(needle))?.[1] ?? [];
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    };
    return { db: db as never, sent };
  }

  it('reads the link’s user without locking anything', async () => {
    const { db, sent } = recordingDb({ password_reset_tokens: [{ user_id: ADA }] });
    const user = await PG_ACCOUNT_STORE.linkUser(db, 'passwordReset', 'a-token', NOW);
    expect(user).toBe(ADA);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toMatch(/^SELECT t\.user_id FROM password_reset_tokens t/);
    expect(sent[0]?.text).not.toMatch(/\bFOR\b/);
    // The token is hashed: the text of it never reaches the database.
    expect(sent[0]?.params).toEqual([hashLinkToken('a-token'), NOW]);
  });

  // The two lookups must join `users` on the link's user and require `u.active`, besides an unused
  // and unexpired link. The whole text is compared (whitespace collapsed): a looser match would
  // pass for a statement that only mentions "active". If the SQL is reworded on purpose, change
  // the text here with it.
  it('reads the link’s user through a JOIN on users, requiring an active user and a usable link', async () => {
    const { db, sent } = recordingDb({ password_reset_tokens: [{ user_id: ADA }] });
    await PG_ACCOUNT_STORE.linkUser(db, 'passwordReset', 'a-token', NOW);
    expect(sent[0]?.text).toBe(
      'SELECT t.user_id FROM password_reset_tokens t JOIN users u ON u.id = t.user_id ' +
        'WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > $2 AND u.active',
    );
  });

  it('uses the link in one UPDATE joined to users, requiring an active user and a usable link', async () => {
    const { db, sent } = recordingDb({ password_reset_tokens: [{ user_id: ADA }] });
    expect(await PG_ACCOUNT_STORE.useLink(db, 'passwordReset', 'a-token', NOW)).toBe(ADA);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe(
      'UPDATE password_reset_tokens t SET used_at = $2 FROM users u ' +
        'WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > $2 ' +
        'AND u.id = t.user_id AND u.active RETURNING t.user_id',
    );
    expect(sent[0]?.params).toEqual([hashLinkToken('a-token'), NOW]);
  });

  it('locks the user’s row FOR NO KEY UPDATE', async () => {
    const { db, sent } = recordingDb({ 'FROM users': [{ locked: 1 }] });
    expect(await PG_ACCOUNT_STORE.lockUser(db, ADA)).toBe(true);
    expect(sent).toEqual([
      { text: 'SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE', params: [ADA] },
    ]);
    expect(await PG_ACCOUNT_STORE.lockUser(recordingDb().db, ADA)).toBe(false);
  });

  it('revokes in one statement scoped to the user, active keys only, locking in id order', async () => {
    const { db, sent } = recordingDb({
      'UPDATE api_keys': [
        { id: 'k2', user_id: ADA, permissions: ['read'], allow_destructive: false },
        { id: 'k1', user_id: ADA, permissions: null, allow_destructive: true },
      ],
    });
    const revoked = await PG_ACCOUNT_STORE.revokeApiKeys(db, ADA, { at: NOW, revokedById: null });
    expect(revoked).toEqual([
      { id: 'k1', userId: ADA, permissions: null, allowDestructive: true },
      { id: 'k2', userId: ADA, permissions: ['read'], allowDestructive: false },
    ]);
    expect(sent).toHaveLength(1);
    const [statement] = sent;
    expect(statement?.params).toEqual([NOW, null, ADA]);
    expect(statement?.text).toBe(
      'UPDATE api_keys SET revoked_at = $1, revoked_by_id = $2 ' +
        'WHERE id IN (SELECT id FROM api_keys WHERE user_id = $3 AND revoked_at IS NULL ORDER BY id FOR NO KEY UPDATE) ' +
        'AND revoked_at IS NULL RETURNING id, user_id, permissions, allow_destructive',
    );
    // It deletes nothing and never reads the hash, name or prefix.
    expect(statement?.text).not.toMatch(/DELETE|key_hash|\bname\b|prefix/);
  });

  it('sets revoked_by_id to the owner for a password change', async () => {
    const { db, sent } = recordingDb();
    await PG_ACCOUNT_STORE.revokeApiKeys(db, ADA, { at: NOW, revokedById: ADA });
    expect(sent[0]?.params).toEqual([NOW, ADA, ADA]);
  });

  it('keeps a bad row’s values out of the error', async () => {
    const run: RunSql = () => Promise.resolve([{ id: 12, user_id: ADA_HASH, key_hash: ADA_HASH }]);
    const error = await revokeUserApiKeys(run, ADA, { at: NOW, revokedById: null }).catch(
      (e: unknown) => e,
    );
    // It must have thrown: a call that returned would make `message` undefined and pass below.
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain(ADA_HASH);
  });
});

// --- user.changePassword with revokeApiKeys -------------------------------------------------------

function changePasswordCtx(
  tables: Tables,
  { passwordHash, locked = false }: { passwordHash: string; locked?: boolean },
) {
  const steps = tables.steps;
  let hash = passwordHash;
  const audits: { event: string; fields: Record<string, unknown>; message: string }[] = [];
  const logged: { line: Record<string, unknown>; message: string }[] = [];
  const select = () => ({
    from: (table: PgTable) => {
      const name = getTableName(table);
      const builder = {
        where: () => builder,
        for: (strength: string) => {
          steps.push(`lock ${name} ${strength}`);
          return builder;
        },
        then: (resolve: (rows: unknown[]) => unknown) =>
          Promise.resolve(
            name === 'user_credentials' ? [{ passwordHash: hash }] : [{ id: ADA }],
          ).then(resolve),
      };
      return builder;
    },
  });
  const attempts: AttemptStore = {
    reserve: () => {
      steps.push('reserve attempt');
      return Promise.resolve(
        locked ? { ok: false, lockedForSeconds: 60 } : { ok: true, attempt: [1] },
      );
    },
    succeeded: () => {
      steps.push('clear attempts');
      return Promise.resolve();
    },
  };
  const ctx = {
    log: {
      info: (line: Record<string, unknown>, message: string) => void logged.push({ line, message }),
      warn: (line: Record<string, unknown>, message: string) => void logged.push({ line, message }),
    },
    attempts,
    actor: userActor({ userId: ADA, role: 'member', memberships: [], sessionId: 'session-1' }),
    now: () => NOW,
    query: { get: () => Promise.resolve({ id: ADA, email: 'ada@example.com' }) },
    tx: {
      select,
      update: () => ({
        set: (patch: { passwordHash: string }) => {
          steps.push('write password');
          hash = patch.passwordHash;
          return { where: () => Promise.resolve([]) };
        },
      }),
      execute: async (statement: SQL) => ({ rows: await tables.run(statement) }),
    },
    closeSessions: () => {
      steps.push('close sessions');
      return Promise.resolve(1);
    },
    audit: (event: string, fields: Record<string, unknown>, message: string) =>
      void audits.push({ event, fields, message }),
  } as unknown as HandlerContext;
  return { ctx, steps, audits, logged, hash: () => hash };
}

describe('user.changePassword and revokeApiKeys (SPEC-060 §4.5, §4.6 rule 1, Q4)', () => {
  it('is optional in the input and off by default', () => {
    const base = { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD };
    expect(userChangePassword.input.safeParse(base).success).toBe(true);
    expect(userChangePassword.input.safeParse({ ...base, revokeApiKeys: true }).success).toBe(true);
    expect(userChangePassword.input.safeParse({ ...base, revokeApiKeys: false }).success).toBe(
      true,
    );
    expect(userChangePassword.input.safeParse({ ...base, revokeApiKeys: 'yes' }).success).toBe(
      false,
    );
    // Still session-only (SPEC-060 §5.2) and destructive.
    expect(userChangePassword.sessionOnly).toBe(true);
  });

  it('locks the user first, then the password, then revokes the keys, in this transaction', async () => {
    const tables = new Tables(new FakeAuthStore());
    tables.keys = [
      key(1, ADA),
      key(2, ADA, { permissions: ['write'], allowDestructive: true }),
      key(3, BEN),
    ];
    const { ctx, steps, audits } = changePasswordCtx(tables, {
      passwordHash: await hashPassword(OLD_PASSWORD),
    });
    await changePassword.run(ctx, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      revokeApiKeys: true,
    });
    expect(steps).toEqual([
      // Reserved before any lock, on its own connection.
      'reserve attempt',
      `lock user ${ADA}`,
      'lock user_credentials update',
      'clear attempts',
      'write password',
      'close sessions',
      // SPEC-001 E16: after the password row's lock and the check, before the keys.
      'cancel magic links',
      'cancel reset links',
      `revoke keys of ${ADA}`,
    ]);
    // Revoked by the owner (§4.1). Ben's key is not touched.
    expect(tables.keys.map((k) => [k.revokedAt, k.revokedById])).toEqual([
      [NOW, ADA],
      [NOW, ADA],
      [null, null],
    ]);
    expect(audits.map((a) => a.event)).toEqual([
      'auth.password_changed',
      'api_key.revoked',
      'api_key.revoked',
    ]);
    expect(audits[1]).toEqual({
      event: 'api_key.revoked',
      fields: {
        apiKeyId: tables.keys[0]?.id,
        userId: ADA,
        actorId: ADA,
        permissions: 'full',
        allowDestructive: false,
        reason: 'password_change',
      },
      message: 'api key revoked',
    });
    expect(audits[2]?.fields).toMatchObject({ permissions: ['write'], allowDestructive: true });
  });

  it.each([
    ['off', { revokeApiKeys: false }],
    ['left out', {}],
  ])('with it %s, takes no user lock and touches no key', async (_label, extra) => {
    const tables = new Tables(new FakeAuthStore());
    tables.keys = [key(1, ADA)];
    const { ctx, steps, audits } = changePasswordCtx(tables, {
      passwordHash: await hashPassword(OLD_PASSWORD),
    });
    await changePassword.run(ctx, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      ...extra,
    });
    expect(steps).toEqual([
      'reserve attempt',
      'lock user_credentials update',
      'clear attempts',
      'write password',
      'close sessions',
      'cancel magic links',
      'cancel reset links',
    ]);
    // The two link cancels are all it sends through the raw SQL path: no user lock, no keys.
    expect(tables.statements.map((s) => s.text.replace(/\s+/g, ' ').trim())).toEqual([
      'DELETE FROM magic_link_tokens WHERE user_id = $1 AND used_at IS NULL',
      'DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL',
    ]);
    expect(tables.keys[0]?.revokedAt).toBeNull();
    expect(audits.map((a) => a.event)).toEqual(['auth.password_changed']);
  });

  it('revokes nothing, and writes no key line, when the current password is wrong', async () => {
    const tables = new Tables(new FakeAuthStore());
    tables.keys = [key(1, ADA)];
    const { ctx, steps, audits, hash } = changePasswordCtx(tables, {
      passwordHash: await hashPassword(OLD_PASSWORD),
    });
    const before = hash();
    await expect(
      changePassword.run(ctx, {
        currentPassword: 'not it at all',
        newPassword: NEW_PASSWORD,
        revokeApiKeys: true,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(steps).not.toContain('write password');
    expect(steps.some((s) => s.startsWith('revoke keys'))).toBe(false);
    expect(tables.keys[0]?.revokedAt).toBeNull();
    expect(audits).toEqual([]);
    expect(hash()).toBe(before);
  });

  it('refuses a locked-out account before it locks anything or revokes anything', async () => {
    const tables = new Tables(new FakeAuthStore());
    tables.keys = [key(1, ADA)];
    const { ctx, steps } = changePasswordCtx(tables, {
      passwordHash: await hashPassword(OLD_PASSWORD),
      locked: true,
    });
    await expect(
      changePassword.run(ctx, {
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
        revokeApiKeys: true,
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(steps).toEqual(['reserve attempt']);
    expect(tables.keys[0]?.revokedAt).toBeNull();
  });

  it('skips keys that are already revoked, and writes no line when none were active', async () => {
    const tables = new Tables(new FakeAuthStore());
    const earlier = new Date('2026-11-01T00:00:00Z');
    tables.keys = [key(1, ADA, { revokedAt: earlier, revokedById: ADA })];
    const { ctx, audits } = changePasswordCtx(tables, {
      passwordHash: await hashPassword(OLD_PASSWORD),
    });
    await changePassword.run(ctx, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      revokeApiKeys: true,
    });
    expect(tables.keys[0]?.revokedAt).toEqual(earlier);
    expect(audits.map((a) => a.event)).toEqual(['auth.password_changed']);
  });

  it('puts neither the passwords nor a key’s hash, name or prefix in any audit or log line', async () => {
    const tables = new Tables(new FakeAuthStore());
    tables.keys = [key(1, ADA)];
    const { ctx, audits, logged, hash } = changePasswordCtx(tables, {
      passwordHash: await hashPassword(OLD_PASSWORD),
    });
    await changePassword.run(ctx, {
      currentPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      revokeApiKeys: true,
    });
    const text = JSON.stringify([audits, logged]);
    for (const secret of [
      OLD_PASSWORD,
      NEW_PASSWORD,
      ADA_HASH,
      KEY_NAME,
      'sfc_ADAA',
      ADA_TOKEN,
      hash(),
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(await verifyPassword(hash(), NEW_PASSWORD)).toBe(true);
  });
});
