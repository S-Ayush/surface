// SPEC-001 E16 (2026-12-01), SPEC-060 §4.6: using a magic link locks the user first, and a password
// reset or change cancels the user's unused magic links, so a link can't make a session that the
// reset or change misses. User decision ("Fix both (Recommended)", 2026-12-01): "A password reset or
// change cancels that person's unused login links. Using a link will lock their account first, so
// it can't create a session that the reset or change misses." and "New links can still be
// requested after a reset or change."
//
// No Postgres. `FakePg` below is a small model of what these code paths rely on: row locks with
// Postgres's conflict rules, one fresh snapshot per statement (READ COMMITTED, which is what
// `transactionRunner` and the executor really use: `BEGIN ISOLATION LEVEL READ COMMITTED READ
// WRITE`), and writes that other transactions see only after the commit. The REAL code runs on it:
// the route, `PG_ACCOUNT_STORE`, `useMagicLink`, `resetPassword`, `issueLink`, `deleteUserSessions`
// and the `user.changePassword` handler send their real SQL text, and the fake reads that text.
//
// WHAT THIS CAN'T PROVE: that Postgres behaves like this model. The model encodes the lock
// conflict table (FOR KEY SHARE conflicts with FOR UPDATE; FOR SHARE with FOR NO KEY UPDATE and
// FOR UPDATE; FOR NO KEY UPDATE with itself and stronger), the wait-then-new-snapshot rule, and
// visibility only after commit, as documented. Every write is fixed when its statement runs and
// applied at commit to exactly the rows its snapshot could see (a link or session committed later
// survives a delete); the tests in "the model itself" check that. It has no row-level locks on
// links or sessions, so **waits on link rows are not modelled**, and nor is the recheck of a row
// that changed during a wait. It has no foreign-key locks, no deadlock detection (the deadlock
// analysis for these paths, from reading the code, is in SPEC-060 §4.6), and it can't see an
// index, a plan or a real wait queue. Those need two real connections: a `*.int.test.ts`, held
// (docs/07-plans/README.md §6). If the SQL text of a statement below is reworded on purpose,
// change the text in `FakePg.run` with it.
import { userActor } from '@surface/domain';
import { CSRF_COOKIE, CSRF_HEADER } from '@surface/sync-protocol';
import type { SQL } from 'drizzle-orm';
import { PgDialect, type PgTable } from 'drizzle-orm/pg-core';
import { getTableName } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AttemptStore } from '../src/auth/attempts.js';
import { csrfToken } from '../src/auth/csrf.js';
import { hashPassword } from '../src/auth/password.js';
import { SESSION_COOKIE } from '../src/auth/session.js';
import { SessionAuth } from '../src/auth/sessions.js';
import type { HandlerContext } from '../src/executor/context.js';
import type { WithTransaction } from '../src/executor/transaction.js';
import { registerAccountRoutes } from '../src/handlers/account/routes.js';
import changePassword from '../src/handlers/users/change-password.js';
import type { EmailOutbox } from '../src/jobs/email.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import type { EmailJob } from '../src/mail/job.js';
import { hashLinkToken } from '../src/mail/link-tokens.js';
import { FakeAttempts, FakeAuthStore } from './auth-fakes.js';
import { captureLogs, fakeWebDir, testConfig } from './helpers.js';

const ADA = '01930000-0000-7000-8000-00000000ada1';
const BEN = '01930000-0000-7000-8000-00000000be01';
const NOW = new Date('2026-12-01T10:00:00Z');
const OLD_PASSWORD = 'an old enough passphrase';
const NEW_PASSWORD = 'a brand new passphrase';
const OLD_HASH_TEXT = 'stored-hash-of-the-old-password';
const MAGIC_TOKEN = 'magic-token-ada-one';
const MAGIC_TOKEN_BEN = 'magic-token-ben-one';
const RESET_TOKEN = 'reset-token-ada-one';
const DIALECT = new PgDialect({ casing: 'snake_case' });

// --- a small model of Postgres ----------------------------------------------------------------

type Mode = 'keyshare' | 'share' | 'nokey' | 'update';
/** Postgres's row-lock conflict table for the four modes this code, or a mutation of it, uses. */
const CONFLICTS: Record<Mode, readonly Mode[]> = {
  keyshare: ['update'],
  share: ['nokey', 'update'],
  nokey: ['share', 'nokey', 'update'],
  update: ['keyshare', 'share', 'nokey', 'update'],
};

interface LinkRow {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}
interface SessionRow {
  id: string;
  userId: string;
}
interface State {
  users: Map<string, { active: boolean; email: string }>;
  credentials: Map<string, string>;
  magic: LinkRow[];
  reset: LinkRow[];
  sessions: SessionRow[];
}

function cloneState(s: State): State {
  return {
    users: new Map([...s.users].map(([k, v]) => [k, { ...v }])),
    credentials: new Map(s.credentials),
    magic: s.magic.map((l) => ({ ...l })),
    reset: s.reset.map((l) => ({ ...l })),
    sessions: s.sessions.map((x) => ({ ...x })),
  };
}

type Op = (state: State) => void;
type Rows = Record<string, unknown>[];

interface Gate {
  readonly label: string | undefined;
  readonly when: RegExp;
  reached: boolean;
  readonly arrived: Promise<void>;
  readonly open: () => void;
  readonly signalArrived: () => void;
  readonly opened: Promise<void>;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

class Tx {
  label: string;
  ops: Op[] = [];
  held: { resource: string; mode: Mode }[] = [];
  done = false;
  constructor(
    readonly pg: FakePg,
    label: string,
  ) {
    this.label = label;
  }

  /** What this transaction sees now: the committed state, then its own writes. */
  view(): State {
    const view = cloneState(this.pg.committed);
    for (const op of this.ops) op(view);
    return view;
  }

  write(op: Op): void {
    this.ops.push(op);
  }

  async lock(resource: string, mode: Mode): Promise<void> {
    await this.pg.acquire(this, resource, mode);
  }

  /** The `pg` client interface the code under test uses. */
  query = async (
    text: string,
    params: unknown[] = [],
  ): Promise<{ rows: Rows; rowCount: number }> => {
    const flat = squash(text);
    if (this.label === '') this.label = labelOf(flat);
    await this.pg.passGates(this, flat);
    this.pg.log.push({ tx: this.label, text: flat, params });
    const rows = await this.pg.run(this, flat, params);
    return { rows, rowCount: rows.length };
  };

  async commit(): Promise<void> {
    await this.pg.passGates(this, 'COMMIT');
    this.pg.log.push({ tx: this.label, text: 'COMMIT', params: [] });
    for (const op of this.ops) op(this.pg.committed);
    this.finish();
  }

  rollback(): void {
    this.pg.log.push({ tx: this.label, text: 'ROLLBACK', params: [] });
    this.finish();
  }

  private finish(): void {
    this.done = true;
    this.pg.release(this);
  }
}

/** A transaction's name, from its first statement (the routes don't name their transactions). */
function labelOf(flat: string): string {
  if (flat.includes('magic_link_tokens')) return 'link use';
  if (flat.includes('password_reset_tokens')) return 'reset';
  if (flat.startsWith('SELECT id, email FROM users')) return 'link request';
  return 'other';
}

class FakePg {
  committed: State = {
    users: new Map([
      [ADA, { active: true, email: 'ada@example.com' }],
      [BEN, { active: true, email: 'ben@example.com' }],
    ]),
    credentials: new Map([[ADA, OLD_HASH_TEXT]]),
    magic: [],
    reset: [],
    sessions: [],
  };
  /** Every statement sent, in order, with the transaction that sent it. */
  log: { tx: string; text: string; params: unknown[] }[] = [];
  /** Transactions that are waiting for a lock, and what for. */
  waiting: { tx: Tx; resource: string }[] = [];
  private holders = new Map<string, Tx[]>();
  private queue: { tx: Tx; resource: string; mode: Mode; grant: () => void }[] = [];
  private gates: Gate[] = [];
  /** Makes the next statement that matches fail, as a broken connection would. */
  failOn: RegExp | undefined;
  txs: Tx[] = [];

  begin(label = ''): Tx {
    const tx = new Tx(this, label);
    this.txs.push(tx);
    return tx;
  }

  /** Stands for `transactionRunner`: one transaction, rolled back if `fn` throws. */
  withTransaction: WithTransaction = async (fn) => {
    const tx = this.begin();
    try {
      const result = await fn(tx as never);
      await tx.commit();
      return result;
    } catch (error) {
      if (!tx.done) tx.rollback();
      throw error;
    }
  };

  /** Holds the first statement (or `'COMMIT'`) that matches, before it is sent, until `open()`. */
  hold(when: RegExp, label?: string): Gate {
    let signalArrived!: () => void;
    let open!: () => void;
    const gate: Gate = {
      label,
      when,
      reached: false,
      arrived: new Promise<void>((resolve) => (signalArrived = resolve)),
      opened: new Promise<void>((resolve) => (open = resolve)),
      open: () => open(),
      signalArrived: () => signalArrived(),
    };
    this.gates.push(gate);
    return gate;
  }

  /** Waits until a held statement is reached, or fails at a deadline naming what never happened. */
  async arrived(gate: Gate, what: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`never happened: ${what}`)), 1500);
    });
    try {
      await Promise.race([gate.arrived, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  openAll(): void {
    for (const gate of this.gates) gate.open();
  }

  async passGates(tx: Tx, flat: string): Promise<void> {
    for (const gate of this.gates) {
      if (gate.reached || !gate.when.test(flat)) continue;
      if (gate.label !== undefined && gate.label !== tx.label) continue;
      gate.reached = true;
      gate.signalArrived();
      await gate.opened;
    }
  }

  async acquire(tx: Tx, resource: string, mode: Mode): Promise<void> {
    const others = () =>
      (this.holders.get(resource) ?? []).filter(
        (h) =>
          h !== tx &&
          h.held.some((l) => l.resource === resource && CONFLICTS[mode].includes(l.mode)),
      );
    if (others().length > 0) {
      await new Promise<void>((resolve) => {
        const entry = { tx, resource, mode, grant: resolve };
        this.queue.push(entry);
        this.waiting.push({ tx, resource });
      });
    }
    tx.held.push({ resource, mode });
    this.holders.set(resource, [...(this.holders.get(resource) ?? []), tx]);
  }

  release(tx: Tx): void {
    for (const { resource } of tx.held) {
      this.holders.set(
        resource,
        (this.holders.get(resource) ?? []).filter((h) => h !== tx),
      );
    }
    tx.held = [];
    // Wake every waiter that can now run; each re-checks in order of arrival.
    const queued = this.queue;
    this.queue = [];
    for (const entry of queued) {
      const blocked = (this.holders.get(entry.resource) ?? []).some((h) =>
        h.held.some((l) => l.resource === entry.resource && CONFLICTS[entry.mode].includes(l.mode)),
      );
      if (blocked) this.queue.push(entry);
      else {
        this.waiting = this.waiting.filter((w) => w.tx !== entry.tx);
        entry.grant();
      }
    }
  }

  isWaiting(label: string): boolean {
    return this.waiting.some((w) => w.tx.label === label);
  }

  /** Polls until `condition` holds, or fails at a deadline (a pause only to let others run). */
  async until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 1500;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** The statements of one transaction, as the short names the tests compare. */
  steps(label: string): string[] {
    return this.log.filter((s) => s.tx === label).map((s) => nameOf(s.text));
  }

  async run(tx: Tx, flat: string, params: unknown[]): Promise<Rows> {
    if (this.failOn?.test(flat)) {
      this.failOn = undefined;
      throw new Error('connection lost');
    }
    // Locks first. After a wait the statement reads a fresh snapshot, as READ COMMITTED does.
    let m: RegExpMatchArray | null;
    if (/^SELECT 1( AS locked)? FROM users WHERE id = \$1 FOR NO KEY UPDATE$/.test(flat)) {
      await tx.lock(`user:${String(params[0])}`, 'nokey');
      return tx.view().users.has(String(params[0])) ? [{ locked: 1 }] : [];
    }
    if (flat === 'SELECT 1 AS locked FROM user_credentials WHERE user_id = $1 FOR KEY SHARE') {
      await tx.lock(`credentials:${String(params[0])}`, 'keyshare');
      return tx.view().credentials.has(String(params[0])) ? [{ locked: 1 }] : [];
    }
    if (/^SELECT 1( AS locked)? FROM user_credentials WHERE user_id = \$1 FOR SHARE$/.test(flat)) {
      await tx.lock(`credentials:${String(params[0])}`, 'share');
      return tx.view().credentials.has(String(params[0])) ? [{ locked: 1 }] : [];
    }
    if (flat === 'SELECT 1 AS locked FROM user_credentials WHERE user_id = $1 FOR NO KEY UPDATE') {
      await tx.lock(`credentials:${String(params[0])}`, 'nokey');
      return tx.view().credentials.has(String(params[0])) ? [{ locked: 1 }] : [];
    }
    if (flat.startsWith('INSERT INTO user_credentials')) {
      const [userId, hash] = params as [string, string];
      await tx.lock(`credentials:${userId}`, 'nokey');
      tx.write((s) => void s.credentials.set(userId, hash));
      return [];
    }
    // linkUser
    if (
      (m = flat.match(
        /^SELECT t\.user_id FROM (\w+) t JOIN users u ON u\.id = t\.user_id WHERE t\.token_hash = \$1 AND t\.used_at IS NULL AND t\.expires_at > \$2 AND u\.active$/,
      ))
    ) {
      const view = tx.view();
      const [hash, now] = params as [string, Date];
      return this.links(view, m[1] ?? '')
        .filter(
          (l) =>
            l.tokenHash === hash &&
            l.usedAt === null &&
            l.expiresAt > now &&
            view.users.get(l.userId)?.active === true,
        )
        .map((l) => ({ user_id: l.userId }));
    }
    // useLink
    if (
      (m = flat.match(
        /^UPDATE (\w+) t SET used_at = \$2 FROM users u WHERE t\.token_hash = \$1 AND t\.used_at IS NULL AND t\.expires_at > \$2 AND u\.id = t\.user_id AND u\.active RETURNING t\.user_id$/,
      ))
    ) {
      const table = m[1] ?? '';
      const [hash, now] = params as [string, Date];
      const view = tx.view();
      const hit = this.links(view, table).find(
        (l) =>
          l.tokenHash === hash &&
          l.usedAt === null &&
          l.expiresAt > now &&
          view.users.get(l.userId)?.active === true,
      );
      if (hit === undefined) return [];
      tx.write((s) => {
        const row = this.links(s, table).find((l) => l.id === hit.id);
        if (row) row.usedAt = now;
      });
      return [{ user_id: hit.userId }];
    }
    // cancelMagicLinks
    if (flat === 'DELETE FROM magic_link_tokens WHERE user_id = $1 AND used_at IS NULL') {
      const userId = String(params[0]);
      // The rows this statement's snapshot can see, fixed now: a link committed later survives.
      const seen = new Set(
        tx
          .view()
          .magic.filter((l) => l.userId === userId && l.usedAt === null)
          .map((l) => l.id),
      );
      tx.write((s) => void (s.magic = s.magic.filter((l) => !seen.has(l.id))));
      return [];
    }
    // cancelResetLinks
    if (flat === 'DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL') {
      const userId = String(params[0]);
      const seen = new Set(
        tx
          .view()
          .reset.filter((l) => l.userId === userId && l.usedAt === null)
          .map((l) => l.id),
      );
      tx.write((s) => void (s.reset = s.reset.filter((l) => !seen.has(l.id))));
      return [];
    }
    // issueLink
    if (/^SELECT id, email FROM users WHERE email = \$1 AND active$/.test(flat)) {
      const email = String(params[0]);
      const found = [...tx.view().users].find(([, u]) => u.email === email && u.active);
      return found ? [{ id: found[0], email }] : [];
    }
    if (
      (m = flat.match(
        /^SELECT 1 FROM (\w+) WHERE user_id = \$1 AND used_at IS NULL AND expires_at > \$2 AND created_at > \$3 LIMIT 1$/,
      ))
    ) {
      const [userId, now, since] = params as [string, Date, Date];
      return this.links(tx.view(), m[1] ?? '')
        .filter(
          (l) =>
            l.userId === userId && l.usedAt === null && l.expiresAt > now && l.createdAt > since,
        )
        .slice(0, 1)
        .map(() => ({ '?column?': 1 }));
    }
    if ((m = flat.match(/^DELETE FROM (\w+) WHERE user_id = \$1$/))) {
      const table = m[1] ?? '';
      const userId = String(params[0]);
      const seen = new Set(
        this.links(tx.view(), table)
          .filter((l) => l.userId === userId)
          .map((l) => l.id),
      );
      tx.write((s) => {
        if (table === 'magic_link_tokens') s.magic = s.magic.filter((l) => !seen.has(l.id));
        else s.reset = s.reset.filter((l) => !seen.has(l.id));
      });
      return [];
    }
    if (
      (m = flat.match(
        /^INSERT INTO (\w+) \(id, user_id, token_hash, created_at, expires_at\) VALUES/,
      ))
    ) {
      const [id, userId, tokenHash, createdAt, expiresAt] = params as [
        string,
        string,
        string,
        Date,
        Date,
      ];
      const row: LinkRow = { id, userId, tokenHash, createdAt, expiresAt, usedAt: null };
      tx.write((s) => void this.links(s, m?.[1] ?? '').push(row));
      return [];
    }
    if (flat === 'SELECT name FROM workspace LIMIT 1') return [{ name: 'Acme' }];
    // sessions
    if (flat.startsWith('INSERT INTO sessions')) {
      const [id, userId] = params as [string, string];
      tx.write((s) => void s.sessions.push({ id, userId }));
      return [];
    }
    if (flat.startsWith('DELETE FROM sessions WHERE user_id = $1 AND')) {
      const [userId, only, except] = params as [string, string | null, string | null];
      const hit = tx
        .view()
        .sessions.filter(
          (x) =>
            x.userId === userId &&
            (only === null || x.id === only) &&
            (except === null || x.id !== except),
        );
      const ids = new Set(hit.map((x) => x.id));
      tx.write((s) => void (s.sessions = s.sessions.filter((x) => !ids.has(x.id))));
      return hit.map((x) => ({ id: x.id }));
    }
    if (flat.startsWith('UPDATE api_keys SET revoked_at')) return [];
    throw new Error(`FakePg: unexpected statement: ${flat}`);
  }

  private links(s: State, table: string): LinkRow[] {
    if (table === 'magic_link_tokens') return s.magic;
    if (table === 'password_reset_tokens') return s.reset;
    throw new Error(`FakePg: unexpected table ${table}`);
  }

  /** Adds a link row to the committed state, as an earlier request would have. */
  addLink(
    kind: 'magic' | 'reset',
    token: string,
    userId = ADA,
    overrides: Partial<LinkRow> = {},
  ): LinkRow {
    const row: LinkRow = {
      id: `link-${String(this.committed.magic.length + this.committed.reset.length + 1)}`,
      userId,
      tokenHash: hashLinkToken(token),
      createdAt: new Date(NOW.getTime() - 5 * 60_000),
      expiresAt: new Date(NOW.getTime() + 10 * 60_000),
      usedAt: null,
      ...overrides,
    };
    (kind === 'magic' ? this.committed.magic : this.committed.reset).push(row);
    return row;
  }

  magicOf(userId: string): LinkRow[] {
    return this.committed.magic.filter((l) => l.userId === userId);
  }
  sessionIds(userId?: string): string[] {
    return this.committed.sessions
      .filter((x) => userId === undefined || x.userId === userId)
      .map((x) => x.id);
  }
}

/** A short name for a statement, so a test reads as the order of steps. */
function nameOf(flat: string): string {
  if (flat.includes('FROM users WHERE id = $1 FOR NO KEY UPDATE'))
    return 'lock user (FOR NO KEY UPDATE)';
  if (flat.includes('FROM user_credentials WHERE user_id = $1 FOR SHARE'))
    return 'lock credentials (FOR SHARE)';
  if (flat.includes('FROM user_credentials WHERE user_id = $1 FOR NO KEY UPDATE'))
    return 'lock credentials (FOR NO KEY UPDATE)';
  if (flat.startsWith('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL'))
    return 'cancel reset links';
  if (flat.startsWith('SELECT t.user_id FROM')) return 'read link user';
  if (flat.startsWith('UPDATE magic_link_tokens')) return 'use link';
  if (flat.startsWith('UPDATE password_reset_tokens')) return 'use link';
  if (flat.startsWith('DELETE FROM magic_link_tokens WHERE user_id = $1 AND used_at IS NULL'))
    return 'cancel magic links';
  if (flat.startsWith('INSERT INTO sessions')) return 'insert session';
  if (flat.startsWith('DELETE FROM sessions')) return 'delete sessions';
  if (flat.startsWith('INSERT INTO user_credentials')) return 'set password';
  if (flat.startsWith('lock ')) return flat;
  if (flat.startsWith('UPDATE api_keys')) return 'revoke keys';
  return flat.split(' ').slice(0, 3).join(' ');
}

// --- the app on the model -----------------------------------------------------------------------

let apps: FastifyInstance[] = [];
let models: FakePg[] = [];
afterEach(async () => {
  // A test that failed while a transaction was held would leave its request hanging.
  for (const pg of models) pg.openAll();
  await Promise.all(apps.map((a) => a.close()));
  apps = [];
  models = [];
});

async function raceApp() {
  const config = testConfig({ logLevel: 'info', webDir: fakeWebDir() });
  const origin = new URL(config.publicUrl).origin;
  const logs = captureLogs();
  const lifecycle = new Lifecycle();
  const pg = new FakePg();
  models.push(pg);
  const sessions = new FakeAuthStore();
  const now = () => NOW;
  const auth = new SessionAuth(sessions, { now });
  const closed: string[] = [];
  const queued: EmailJob[] = [];
  const background: Promise<void>[] = [];
  const email: EmailOutbox = {
    enabled: true,
    enqueue: (_client, job) => {
      queued.push(job);
      return Promise.resolve(true);
    },
  };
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
    email,
    withTransaction: pg.withTransaction,
    closeSessions: (ids) => void closed.push(...ids),
    now,
    // Cheap and fixed; the real argon2 is covered by account-routes.test.ts and below.
    hashPassword: (password) => Promise.resolve(`hash-of:${password}`),
    background: (work) => void background.push(work),
  });
  apps.push(app);
  lifecycle.markReady();

  const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, payload, headers: { origin, ...headers } });
  const useLink = (token: string, headers: Record<string, string> = {}) =>
    post('/auth/magic', { token }, headers);
  const reset = (token: string, headers: Record<string, string> = {}) =>
    post('/auth/reset', { token, password: NEW_PASSWORD }, headers);
  const requestLink = async (emailAddress: string) => {
    const res = await post('/auth/magic-link', { email: emailAddress });
    await Promise.all(background);
    return res;
  };
  /** A signed-in browser of `userId`: a session in the model and the cookies that name it. */
  const browserOf = async (userId: string) => {
    const session = await sessions.createSession({
      userId,
      userAgent: undefined,
      ip: undefined,
      now: NOW,
    });
    pg.committed.sessions.push({ id: session.id, userId });
    const csrf = csrfToken(config.sessionSecret, session.id);
    return {
      id: session.id,
      headers: {
        cookie: `${SESSION_COOKIE}=${session.token}; ${CSRF_COOKIE}=${csrf}`,
        [CSRF_HEADER]: csrf,
      },
    };
  };
  const tokenOfEmail = (job: EmailJob | undefined) =>
    new URL(job?.link ?? '').searchParams.get('token') ?? '';
  return {
    app,
    pg,
    logs,
    closed,
    queued,
    post,
    useLink,
    reset,
    requestLink,
    browserOf,
    tokenOfEmail,
    config,
  };
}

type Race = Awaited<ReturnType<typeof raceApp>>;

const cookieNames = (res: { headers: { 'set-cookie'?: string | string[] | undefined } }) =>
  [res.headers['set-cookie'] ?? []].flat().map((c) => c.split('=')[0]);
const withoutId = (body: { error: object } & Record<string, unknown>) => ({
  ...body,
  error: { ...body.error, correlationId: undefined },
});

// --- user.changePassword on the model ---------------------------------------------------------

/**
 * The handler's context on a model transaction: its `FOR UPDATE` lock and its writes go to the
 * model, its raw SQL (`lockUserRow`, the link cancel and the key revoke) is sent as the SQL it is.
 */
function changeCtx(
  pg: FakePg,
  tx: Tx,
  { sessionId, locked = false }: { sessionId: string; locked?: boolean },
) {
  const audits: { event: string; fields: Record<string, unknown> }[] = [];
  const credentialsOf = () => tx.view().credentials.get(ADA);
  const select = () => ({
    from: (table: PgTable) => {
      const name = getTableName(table);
      const builder = {
        where: () => builder,
        for: async (strength: string) => {
          tx.label = 'change';
          pg.log.push({
            tx: 'change',
            text: `lock ${name} FOR ${strength.toUpperCase()}`,
            params: [],
          });
          if (name === 'user_credentials' && strength === 'update') {
            await tx.lock(`credentials:${ADA}`, 'update');
          }
          return builder;
        },
        then: (resolve: (rows: unknown[]) => unknown) =>
          Promise.resolve(
            name === 'user_credentials' ? [{ passwordHash: credentialsOf() }] : [{ id: ADA }],
          ).then(resolve),
      };
      return builder;
    },
  });
  const attempts: AttemptStore = {
    reserve: () =>
      Promise.resolve(locked ? { ok: false, lockedForSeconds: 60 } : { ok: true, attempt: [1] }),
    succeeded: () => Promise.resolve(),
  };
  const ctx = {
    log: { info: () => undefined, warn: () => undefined },
    attempts,
    actor: userActor({ userId: ADA, role: 'member', memberships: [], sessionId }),
    now: () => NOW,
    query: { get: () => Promise.resolve({ id: ADA, email: 'ada@example.com' }) },
    tx: {
      select,
      update: () => ({
        set: (patch: { passwordHash: string }) => ({
          where: () => {
            pg.log.push({ tx: 'change', text: 'set password', params: [] });
            tx.write((s) => void s.credentials.set(ADA, patch.passwordHash));
            return Promise.resolve([]);
          },
        }),
      }),
      execute: async (statement: SQL) => {
        const { sql: text, params } = DIALECT.sqlToQuery(statement);
        tx.label = 'change';
        return { rows: (await tx.query(text, params)).rows };
      },
    },
    closeSessions: async (userId: string, which: { all: true } | { except: string }) => {
      const { deleteUserSessions } = await import('../src/auth/store.js');
      tx.label = 'change';
      const ended = await deleteUserSessions(tx as never, userId, which);
      return ended.length;
    },
    audit: (event: string, fields: Record<string, unknown>) => void audits.push({ event, fields }),
  } as unknown as HandlerContext;
  return { ctx, audits };
}

/** Runs `user.changePassword` in its own model transaction; commits unless it throws. */
async function runChange(
  pg: FakePg,
  opts: {
    revokeApiKeys?: boolean | undefined;
    currentPassword?: string;
    sessionId: string;
    locked?: boolean;
  },
) {
  const tx = pg.begin('change');
  const { ctx, audits } = changeCtx(pg, tx, {
    sessionId: opts.sessionId,
    ...(opts.locked ? { locked: true } : {}),
  });
  const input = {
    currentPassword: opts.currentPassword ?? OLD_PASSWORD,
    newPassword: NEW_PASSWORD,
    ...(opts.revokeApiKeys === undefined ? {} : { revokeApiKeys: opts.revokeApiKeys }),
  };
  try {
    await changePassword.run(ctx, input);
    await tx.commit();
    return { ok: true as const, audits };
  } catch (error) {
    if (!tx.done) tx.rollback();
    return { ok: false as const, error, audits };
  }
}

/** The stored hash of the old password, as `user.changePassword` will find it. */
async function withOldPassword(t: Race) {
  t.pg.committed.credentials.set(ADA, await hashPassword(OLD_PASSWORD));
}

let otherHash = '';
beforeAll(async () => {
  otherHash = await hashPassword(NEW_PASSWORD);
});

const CHANGE_VARIANTS: [string, boolean | undefined][] = [
  ['revokeApiKeys true', true],
  ['revokeApiKeys false', false],
  ['revokeApiKeys left out', undefined],
];

// --- tests ------------------------------------------------------------------------------------

describe('using a magic link: the statements, in order, with their lock modes (E16)', () => {
  it('reads the link’s user, locks the user, then the credentials in a statement of its own, uses the link, inserts the session and ends the browser’s old session last', async () => {
    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const old = await browserOf(t, ADA);
    const res = await t.useLink(MAGIC_TOKEN, old.headers);
    expect(res.statusCode).toBe(200);
    expect(t.pg.steps('link use')).toEqual([
      'read link user',
      'lock user (FOR NO KEY UPDATE)',
      'lock credentials (FOR SHARE)',
      'use link',
      'insert session',
      'delete sessions',
      'COMMIT',
    ]);
    // The two locks are two statements, so the second takes a new snapshot after the first's wait.
    const sent = t.pg.log.filter((s) => s.tx === 'link use').map((s) => s.text);
    expect(sent[1]).toBe('SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE');
    expect(sent[2]).toBe('SELECT 1 AS locked FROM user_credentials WHERE user_id = $1 FOR SHARE');
    expect(t.pg.log.filter((s) => s.tx === 'link use')[1]?.params).toEqual([ADA]);
    expect(t.pg.log.filter((s) => s.tx === 'link use')[2]?.params).toEqual([ADA]);
    // The old session is gone, and the new one is the only session.
    expect(t.pg.sessionIds(ADA)).toHaveLength(1);
    expect(t.pg.sessionIds(ADA)).not.toContain(old.id);
  });

  it('ends a previous session that belongs to another user last too, and closes its sockets after the commit', async () => {
    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const ben = await browserOf(t, BEN);
    const res = await t.useLink(MAGIC_TOKEN, ben.headers);
    expect(res.statusCode).toBe(200);
    const steps = t.pg.steps('link use');
    expect(steps.slice(-3)).toEqual(['insert session', 'delete sessions', 'COMMIT']);
    expect(
      t.pg.log.filter((s) => s.tx === 'link use' && s.text.startsWith('DELETE FROM sessions'))[0]
        ?.params,
    ).toEqual([BEN, ben.id, null]);
    expect(t.pg.sessionIds(BEN)).toEqual([]);
    expect(t.closed).toEqual([ben.id]);
  });

  it('signs in a user who has no password row (the credentials lock finds nothing and is not a refusal)', async () => {
    const t = await raceApp();
    t.pg.committed.credentials.delete(ADA);
    t.pg.addLink('magic', MAGIC_TOKEN);
    const res = await t.useLink(MAGIC_TOKEN);
    expect(res.statusCode).toBe(200);
    expect(t.pg.sessionIds(ADA)).toHaveLength(1);
  });

  it('takes no lock and writes nothing for an unknown link', async () => {
    const t = await raceApp();
    const res = await t.useLink('no-such-token');
    expect(res.statusCode).toBe(401);
    expect(t.pg.steps('link use')).toEqual(['read link user', 'COMMIT']);
  });
});

/** `browserOf` on a Race, so the tests above read in order. */
function browserOf(t: Race, userId: string) {
  return t.browserOf(userId);
}

describe('a link refused after the locks answers exactly as an unknown link does (E16)', () => {
  /** What the browser sees, minus the per-request id. */
  const seen = (res: {
    statusCode: number;
    headers: Record<string, unknown>;
    json: <T>() => T;
  }) => ({
    status: res.statusCode,
    cookies: cookieNames(res),
    body: withoutId(res.json()),
  });

  async function whileWaiting(change: (t: Race) => void) {
    const baseline = await raceApp();
    const unknown = await baseline.useLink('no-such-token');

    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const old = await browserOf(t, ADA);
    // The link use is held just before it takes the user's lock: the time it would spend waiting.
    const gate = t.pg.hold(/FROM users WHERE id = \$1 FOR NO KEY UPDATE/, 'link use');
    const pending = t.useLink(MAGIC_TOKEN, old.headers);
    await t.pg.arrived(gate, 'the link use takes the user lock');
    change(t);
    gate.open();
    const res = await pending;
    return { t, res, unknown, old };
  }

  it.each([
    ['cancelled by a reset or change', (t: Race) => void (t.pg.committed.magic = [])],
    ['used by someone else', (t: Race) => void (t.pg.magicOf(ADA)[0]!.usedAt = NOW)],
    [
      'replaced by a newer link',
      (t: Race) => {
        t.pg.committed.magic = [];
        t.pg.addLink('magic', 'a-newer-token');
      },
    ],
    ['expired', (t: Race) => void (t.pg.magicOf(ADA)[0]!.expiresAt = new Date(NOW.getTime() - 1))],
    [
      'for a user who was deactivated',
      (t: Race) => void (t.pg.committed.users.get(ADA)!.active = false),
    ],
    ['for a user who was removed', (t: Race) => void t.pg.committed.users.delete(ADA)],
  ])('%s: a 401 like an unknown link, no session, the old session kept', async (_what, change) => {
    const { t, res, unknown, old } = await whileWaiting(change);
    expect(res.statusCode).toBe(401);
    expect(seen(res)).toEqual(seen(unknown));
    expect(cookieNames(res)).not.toContain(SESSION_COOKIE);
    expect(t.pg.sessionIds()).toEqual(t.pg.committed.users.has(ADA) ? [old.id] : [old.id]);
    expect(t.pg.log.some((s) => s.text.startsWith('INSERT INTO sessions'))).toBe(false);
    expect(t.closed).toEqual([]);
    expect(t.logs.lines.some((l) => l['event'] === 'auth.login')).toBe(false);
    expect(
      t.logs.lines.filter((l) => l['event'] === 'auth.login_failed').map((l) => l['reason']),
    ).toEqual(['invalid_link']);
  });

  it('a link that names another user than the one locked throws and rolls back, keeping the old session', async () => {
    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const old = await browserOf(t, ADA);
    // The link was read as Ada's, but its use says Ben's, so the writes would not be under the
    // lock that was taken: nothing is written, and the link stays unused.
    const used = hashLinkToken(MAGIC_TOKEN);
    t.pg.committed.magic[0]!.tokenHash = used;
    const original = t.pg.run.bind(t.pg);
    t.pg.run = async (tx, flat, params) => {
      const rows = await original(tx, flat, params);
      return flat.startsWith('UPDATE magic_link_tokens') ? [{ user_id: BEN }] : rows;
    };
    const res = await t.useLink(MAGIC_TOKEN, old.headers);
    expect(res.statusCode).toBe(500);
    expect(t.pg.log.some((s) => s.text.startsWith('INSERT INTO sessions'))).toBe(false);
    expect(t.pg.steps('link use').at(-1)).toBe('ROLLBACK');
    expect(t.pg.sessionIds()).toEqual([old.id]);
    expect(t.pg.magicOf(ADA)[0]?.usedAt).toBeNull();
    expect(t.closed).toEqual([]);
    expect(cookieNames(res)).not.toContain(SESSION_COOKIE);
  });

  it('a failure after the session insert rolls back the link use, the session and the old session’s end', async () => {
    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const old = await browserOf(t, ADA);
    t.pg.failOn = /^DELETE FROM sessions/;
    const res = await t.useLink(MAGIC_TOKEN, old.headers);
    expect(res.statusCode).toBe(500);
    expect(t.pg.sessionIds()).toEqual([old.id]);
    expect(t.pg.magicOf(ADA)[0]?.usedAt).toBeNull();
    expect(t.closed).toEqual([]);
  });
});

describe('a reset cancels the user’s unused magic links, in its own transaction (E16)', () => {
  it('cancels Ada’s unused links after ending her sessions, and only hers; reset links keep working', async () => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    t.pg.addLink('magic', MAGIC_TOKEN);
    t.pg.addLink('magic', 'a-second-magic-token');
    t.pg.addLink('magic', MAGIC_TOKEN_BEN, BEN);
    const used = t.pg.addLink('magic', 'an-already-used-token', ADA, { usedAt: new Date(0) });
    const otherReset = t.pg.addLink('reset', 'another-reset-token', ADA);
    const res = await t.reset(RESET_TOKEN);
    expect(res.statusCode).toBe(200);
    // Ada's unused magic links are gone, Ben's is not; a used row is left as it was.
    expect(t.pg.magicOf(ADA).map((l) => l.id)).toEqual([used.id]);
    expect(t.pg.magicOf(BEN)).toHaveLength(1);
    // A reset link is used as before, and the user's other reset link is not touched.
    expect(
      t.pg.committed.reset.find((l) => l.tokenHash === hashLinkToken(RESET_TOKEN))?.usedAt,
    ).toEqual(NOW);
    expect(t.pg.committed.reset.find((l) => l.id === otherReset.id)?.usedAt).toBeNull();
    // After the link, the password and the sessions: all under the user's lock.
    const steps = t.pg.steps('reset');
    expect(steps.indexOf('cancel magic links')).toBeGreaterThan(steps.indexOf('delete sessions'));
    expect(steps.indexOf('cancel magic links')).toBeGreaterThan(
      steps.indexOf('lock user (FOR NO KEY UPDATE)'),
    );
    expect(steps.filter((s) => s === 'cancel magic links')).toHaveLength(1);
    expect(
      t.pg.log.find((s) => s.text.startsWith('DELETE FROM magic_link_tokens'))?.params,
    ).toEqual([ADA]);
    // The old magic link no longer signs anyone in.
    const old = await t.useLink(MAGIC_TOKEN);
    expect(old.statusCode).toBe(401);
  });

  it.each([
    ['an unknown reset link', (t: Race) => void (t.pg.committed.reset.length = 0)],
    ['an expired reset link', (t: Race) => void (t.pg.committed.reset[0]!.expiresAt = new Date(0))],
    ['a used reset link', (t: Race) => void (t.pg.committed.reset[0]!.usedAt = new Date(0))],
    ['a deactivated user', (t: Race) => void (t.pg.committed.users.get(ADA)!.active = false)],
  ])('cancels nothing for %s', async (_what, setup) => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    t.pg.addLink('magic', MAGIC_TOKEN);
    setup(t);
    const res = await t.reset(RESET_TOKEN);
    expect(res.statusCode).toBe(401);
    expect(t.pg.magicOf(ADA)).toHaveLength(1);
    expect(t.pg.steps('reset')).not.toContain('cancel magic links');
  });

  it('cancels nothing when the reset rolls back', async () => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    t.pg.addLink('magic', MAGIC_TOKEN);
    t.pg.failOn = /^INSERT INTO sessions/; // the last write of a reset
    const res = await t.reset(RESET_TOKEN);
    expect(res.statusCode).toBe(500);
    expect(t.pg.steps('reset')).toContain('cancel magic links');
    expect(t.pg.magicOf(ADA)).toHaveLength(1);
    expect(t.pg.committed.credentials.get(ADA)).toBe(OLD_HASH_TEXT);
  });

  it('cancels nothing for a password the form refuses', async () => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    t.pg.addLink('magic', MAGIC_TOKEN);
    const res = await t.post('/auth/reset', { token: RESET_TOKEN, password: 'short' });
    expect(res.statusCode).toBe(400);
    expect(t.pg.magicOf(ADA)).toHaveLength(1);
  });
});

describe('a password change cancels the user’s unused magic links, after its checks (E16)', () => {
  it.each(CHANGE_VARIANTS)(
    'with %s: cancels Ada’s, not Ben’s, after the password check and the write',
    async (_label, revokeApiKeys) => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('magic', MAGIC_TOKEN);
      t.pg.addLink('magic', MAGIC_TOKEN_BEN, BEN);
      const own = await browserOf(t, ADA);
      const done = await runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      expect(done.ok).toBe(true);
      expect(t.pg.magicOf(ADA)).toEqual([]);
      expect(t.pg.magicOf(BEN)).toHaveLength(1);
      const steps = t.pg.steps('change');
      const cancel = steps.indexOf('cancel magic links');
      expect(cancel).toBeGreaterThan(steps.indexOf('lock user_credentials FOR UPDATE'));
      expect(cancel).toBeGreaterThan(steps.indexOf('set password'));
      expect(cancel).toBeGreaterThan(steps.indexOf('delete sessions'));
      // The user's own session stays (E10).
      expect(t.pg.sessionIds(ADA)).toEqual([own.id]);
    },
  );

  it('takes the user lock only when keys are revoked, and the cancel is the same statement in all three', async () => {
    const seenSteps: string[][] = [];
    for (const [, revokeApiKeys] of CHANGE_VARIANTS) {
      const t = await raceApp();
      await withOldPassword(t);
      const own = await browserOf(t, ADA);
      await runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      seenSteps.push(t.pg.steps('change'));
    }
    const [withKeys, without, leftOut] = seenSteps;
    expect(withKeys).toEqual([
      'lock user (FOR NO KEY UPDATE)',
      'lock user_credentials FOR UPDATE',
      'set password',
      'delete sessions',
      'cancel magic links',
      'cancel reset links',
      'revoke keys',
      'COMMIT',
    ]);
    // SPEC-060 deliberately does not lock the user's row when keys are left alone.
    expect(without).toEqual([
      'lock user_credentials FOR UPDATE',
      'set password',
      'delete sessions',
      'cancel magic links',
      'cancel reset links',
      'COMMIT',
    ]);
    expect(leftOut).toEqual(without);
  });

  it.each(CHANGE_VARIANTS)(
    'with %s: a wrong current password cancels nothing',
    async (_label, revokeApiKeys) => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('magic', MAGIC_TOKEN);
      const own = await browserOf(t, ADA);
      const done = await runChange(t.pg, {
        revokeApiKeys,
        sessionId: own.id,
        currentPassword: 'not it at all',
      });
      expect(done.ok).toBe(false);
      expect(t.pg.magicOf(ADA)).toHaveLength(1);
      expect(t.pg.steps('change')).not.toContain('cancel magic links');
    },
  );

  it('a locked-out account cancels nothing', async () => {
    const t = await raceApp();
    await withOldPassword(t);
    t.pg.addLink('magic', MAGIC_TOKEN);
    const own = await browserOf(t, ADA);
    const done = await runChange(t.pg, { sessionId: own.id, locked: true });
    expect(done.ok).toBe(false);
    expect(t.pg.magicOf(ADA)).toHaveLength(1);
  });

  it.each(CHANGE_VARIANTS)(
    'with %s: a change that rolls back cancels nothing',
    async (_label, revokeApiKeys) => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('magic', MAGIC_TOKEN);
      const own = await browserOf(t, ADA);
      // After the cancel in the model's order: the key revoke, or for the other two the commit's first write.
      t.pg.failOn = revokeApiKeys === true ? /^UPDATE api_keys/ : /^NEVER$/;
      const tx = t.pg.begin('change');
      const { ctx } = changeCtx(t.pg, tx, { sessionId: own.id });
      const run = changePassword.run(ctx, {
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
        ...(revokeApiKeys === undefined ? {} : { revokeApiKeys }),
      });
      if (revokeApiKeys === true) {
        await expect(run).rejects.toThrow('connection lost');
        tx.rollback();
      } else {
        await run;
        tx.rollback(); // the commit failed
      }
      expect(t.pg.steps('change')).toContain('cancel magic links');
      expect(t.pg.magicOf(ADA)).toHaveLength(1);
      expect(t.pg.committed.credentials.get(ADA)).not.toBe(`hash-of:${NEW_PASSWORD}`);
    },
  );
});

describe('a new link can be requested and used after a reset or a change (E16)', () => {
  it('after a reset: the request answers as before, is not held back by the cooldown, and the new link signs in', async () => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    // A link requested a moment ago: inside the 60-second cooldown if its row were still there.
    t.pg.committed.magic.length = 0;
    const first = await t.requestLink('ada@example.com');
    expect(first.json()).toEqual({ ok: true, result: {} });
    const oldToken = t.tokenOfEmail(t.queued[0]);
    expect((await t.reset(RESET_TOKEN)).statusCode).toBe(200);
    expect((await t.useLink(oldToken)).statusCode).toBe(401);
    const again = await t.requestLink('ada@example.com');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ ok: true, result: {} });
    expect(t.queued).toHaveLength(2);
    const fresh = t.tokenOfEmail(t.queued[1]);
    expect(fresh).not.toBe(oldToken);
    expect((await t.useLink(fresh)).statusCode).toBe(200);
  });

  it.each(CHANGE_VARIANTS)('after a change with %s: the same', async (_label, revokeApiKeys) => {
    const t = await raceApp();
    await withOldPassword(t);
    const own = await browserOf(t, ADA);
    await t.requestLink('ada@example.com');
    const oldToken = t.tokenOfEmail(t.queued[0]);
    expect((await runChange(t.pg, { revokeApiKeys, sessionId: own.id })).ok).toBe(true);
    expect((await t.useLink(oldToken)).statusCode).toBe(401);
    const again = await t.requestLink('ada@example.com');
    expect(again.json()).toEqual({ ok: true, result: {} });
    expect(t.queued).toHaveLength(2);
    expect((await t.useLink(t.tokenOfEmail(t.queued[1]))).statusCode).toBe(200);
  });
});

// --- the races ---------------------------------------------------------------------------------
// In each pair, the first test holds the link use after it has inserted its session and before it
// commits, then starts the reset or change: that one must wait, and then end the session. The
// second holds the reset or change before its commit, then starts the link use: that one must
// wait, and then find its link cancelled. Either way: no session survives that the reset or change
// misses.

describe('a link use against a password reset, in both orders (E16)', () => {
  it('link use first: the reset waits for the user’s lock and then ends the session the link made', async () => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    t.pg.addLink('magic', MAGIC_TOKEN);
    const commit = t.pg.hold(/^COMMIT$/, 'link use');
    const link = t.useLink(MAGIC_TOKEN);
    await t.pg.arrived(commit, 'the link use reaches its commit'); // inserted its session; not committed
    expect(t.pg.sessionIds(ADA)).toEqual([]); // nobody else can see it yet
    const resetting = t.reset(RESET_TOKEN);
    await t.pg.until(() => t.pg.isWaiting('reset'), 'the reset waits for the link use');
    // While it waits, the reset has not ended any session or written anything.
    expect(t.pg.steps('reset')).toEqual(['read link user', 'lock user (FOR NO KEY UPDATE)']);
    commit.open();
    expect((await link).statusCode).toBe(200);
    const linkSession = t.pg.log.find(
      (s) => s.tx === 'link use' && s.text.startsWith('INSERT INTO sessions'),
    )?.params[0];
    const res = await resetting;
    expect(res.statusCode).toBe(200);
    // The session the link made is gone: only the reset's own session is left.
    expect(t.pg.sessionIds(ADA)).toHaveLength(1);
    expect(t.pg.sessionIds(ADA)).not.toContain(linkSession);
  });

  it('reset first: the link use waits, then finds its link cancelled and makes no session', async () => {
    const t = await raceApp();
    t.pg.addLink('reset', RESET_TOKEN);
    t.pg.addLink('magic', MAGIC_TOKEN);
    const commit = t.pg.hold(/^COMMIT$/, 'reset');
    const resetting = t.reset(RESET_TOKEN);
    await t.pg.arrived(commit, 'the reset reaches its commit');
    const link = t.useLink(MAGIC_TOKEN);
    await t.pg.until(() => t.pg.isWaiting('link use'), 'the link use waits for the reset');
    expect(
      t.pg.log.some((s) => s.tx === 'link use' && s.text.startsWith('INSERT INTO sessions')),
    ).toBe(false);
    commit.open();
    expect((await resetting).statusCode).toBe(200);
    const res = await link;
    expect(res.statusCode).toBe(401);
    expect(cookieNames(res)).not.toContain(SESSION_COOKIE);
    expect(t.pg.sessionIds(ADA)).toHaveLength(1); // only the reset's
    expect(t.pg.steps('link use')).toContain('use link');
    expect(t.pg.steps('link use')).not.toContain('insert session');
  });
});

// The user's decision of 2026-12-16 (SPEC-001 E16, D15): a link requested during a password change
// counts as a new link. Only on the model: this race hasn't been tested on Postgres.
describe.each(CHANGE_VARIANTS.filter(([, revokeApiKeys]) => revokeApiKeys !== true))(
  'a link requested during a password change with %s (E16)',
  (_label, revokeApiKeys) => {
    it('is cancelled when it is saved before the change’s cancel statement starts', async () => {
      const t = await raceApp();
      await withOldPassword(t);
      const own = await browserOf(t, ADA);
      const cancel = t.pg.hold(
        /^DELETE FROM magic_link_tokens WHERE user_id = \$1 AND used_at IS NULL$/,
        'change',
      );
      const changing = runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      await t.pg.arrived(cancel, 'the change reaches its cancel statement');
      expect((await t.requestLink('ada@example.com')).statusCode).toBe(200);
      expect(t.pg.magicOf(ADA)).toHaveLength(1); // saved, while the change is still open
      cancel.open();
      expect((await changing).ok).toBe(true);
      expect(t.pg.magicOf(ADA)).toEqual([]);
      expect((await t.useLink(t.tokenOfEmail(t.queued[0]))).statusCode).toBe(401);
    });

    it('survives when its request commits after the cancel statement ran, and signs in once the change has committed', async () => {
      const t = await raceApp();
      await withOldPassword(t);
      const own = await browserOf(t, ADA);
      const commit = t.pg.hold(/^COMMIT$/, 'change');
      const changing = runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      await t.pg.arrived(commit, 'the change reaches its commit');
      expect(t.pg.steps('change')).toContain('cancel magic links');
      expect((await t.requestLink('ada@example.com')).statusCode).toBe(200);
      expect(t.pg.magicOf(ADA)).toHaveLength(1);
      commit.open();
      expect((await changing).ok).toBe(true);
      expect(t.pg.magicOf(ADA)).toHaveLength(1);
      const used = await t.useLink(t.tokenOfEmail(t.queued[0]));
      expect(used.statusCode).toBe(200);
      expect(cookieNames(used)).toContain(SESSION_COOKIE);
    });
  },
);

describe('a password change cancels the user’s unused reset links (E17)', () => {
  it.each(CHANGE_VARIANTS)(
    'with %s: cancels Ada’s, not Ben’s or a used row, and the old link no longer resets',
    async (_label, revokeApiKeys) => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('reset', RESET_TOKEN);
      const ben = t.pg.addLink('reset', 'reset-token-ben', BEN);
      const used = t.pg.addLink('reset', 'an-already-used-reset', ADA, { usedAt: new Date(0) });
      const own = await browserOf(t, ADA);
      expect((await runChange(t.pg, { revokeApiKeys, sessionId: own.id })).ok).toBe(true);
      expect(t.pg.committed.reset.map((l) => l.id).sort()).toEqual([ben.id, used.id].sort());
      const changed = t.pg.committed.credentials.get(ADA);
      expect((await t.reset(RESET_TOKEN)).statusCode).not.toBe(200);
      expect(t.pg.committed.credentials.get(ADA)).toBe(changed);
      expect(t.pg.sessionIds(ADA)).toEqual([own.id]);
    },
  );

  it.each(CHANGE_VARIANTS)(
    'with %s: a wrong current password cancels nothing',
    async (_label, revokeApiKeys) => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('reset', RESET_TOKEN);
      const own = await browserOf(t, ADA);
      const done = await runChange(t.pg, {
        revokeApiKeys,
        sessionId: own.id,
        currentPassword: 'not it at all',
      });
      expect(done.ok).toBe(false);
      expect(t.pg.committed.reset).toHaveLength(1);
    },
  );

  it('cancels nothing when the change fails to commit its cancel', async () => {
    const t = await raceApp();
    await withOldPassword(t);
    t.pg.addLink('reset', RESET_TOKEN);
    const own = await browserOf(t, ADA);
    t.pg.failOn = /^DELETE FROM password_reset_tokens/;
    expect((await runChange(t.pg, { sessionId: own.id })).ok).toBe(false);
    expect(t.pg.committed.reset).toHaveLength(1);
  });

  it('a new reset link issued after the change works', async () => {
    const t = await raceApp();
    await withOldPassword(t);
    const own = await browserOf(t, ADA);
    expect((await runChange(t.pg, { sessionId: own.id })).ok).toBe(true);
    t.pg.addLink('reset', 'a-reset-link-made-later');
    expect((await t.reset('a-reset-link-made-later')).statusCode).toBe(200);
  });
});

describe.each(CHANGE_VARIANTS)(
  'a password reset against a password change with %s, in both orders (E17)',
  (_label, revokeApiKeys) => {
    it('locks the user, then the password row, and only then uses its link', async () => {
      const t = await raceApp();
      t.pg.addLink('reset', RESET_TOKEN);
      expect((await t.reset(RESET_TOKEN)).statusCode).toBe(200);
      expect(t.pg.steps('reset').slice(0, 5)).toEqual([
        'read link user',
        'lock user (FOR NO KEY UPDATE)',
        'lock credentials (FOR NO KEY UPDATE)',
        'use link',
        'set password',
      ]);
    });

    it('change first: the reset waits without having touched its link, then finds it cancelled', async () => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('reset', RESET_TOKEN);
      const own = await browserOf(t, ADA);
      const commit = t.pg.hold(/^COMMIT$/, 'change');
      const changing = runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      await t.pg.arrived(commit, 'the change reaches its commit');
      const resetting = t.reset(RESET_TOKEN);
      await t.pg.until(() => t.pg.isWaiting('reset'), 'the reset waits for a lock');
      expect(t.pg.steps('reset')).not.toContain('use link');
      commit.open();
      expect((await changing).ok).toBe(true);
      expect((await resetting).statusCode).not.toBe(200);
      expect(t.pg.steps('reset')).not.toContain('set password');
      expect(t.pg.sessionIds(ADA)).toEqual([own.id]);
    });

    it('reset first: the change waits, then refuses the old password', async () => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('reset', RESET_TOKEN);
      const own = await browserOf(t, ADA);
      const commit = t.pg.hold(/^COMMIT$/, 'reset');
      const resetting = t.reset(RESET_TOKEN);
      await t.pg.arrived(commit, 'the reset reaches its commit');
      const changing = runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      await t.pg.until(() => t.pg.isWaiting('change'), 'the change waits for a lock');
      // The reset's hash in the model is not an argon2 string, so make it one: of another password.
      t.pg.txs
        .find((x) => x.label === 'reset')
        ?.write((s) => void s.credentials.set(ADA, otherHash));
      commit.open();
      expect((await resetting).statusCode).toBe(200);
      expect((await changing).ok).toBe(false);
      expect(t.pg.committed.credentials.get(ADA)).toBe(otherHash);
    });
  },
);

describe('two uses of the same link at once (E16)', () => {
  it('the second waits for the user’s lock, then gets the usual 401 with no session, no new cookie and its old session kept', async () => {
    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const old = await browserOf(t, ADA);
    const commit = t.pg.hold(/^COMMIT$/, 'link use');
    const first = t.useLink(MAGIC_TOKEN);
    await t.pg.arrived(commit, 'the first use reaches its commit');
    // The second browser has a session of its own, which a success would have ended.
    const second = t.useLink(MAGIC_TOKEN, old.headers);
    await t.pg.until(() => t.pg.isWaiting('link use'), 'the second use waits for the user’s lock');
    // It read the link as unused before the lock, and has locked nothing and written nothing yet.
    expect(
      t.pg.log.filter((s) => s.tx === 'link use' && s.text.startsWith('INSERT INTO sessions')),
    ).toHaveLength(1);
    commit.open();
    const [one, two] = [await first, await second];
    expect(one.statusCode).toBe(200);
    expect(cookieNames(one)).toContain(SESSION_COOKIE);
    expect(two.statusCode).toBe(401);
    expect(cookieNames(two)).not.toContain(SESSION_COOKIE);
    expect(two.headers['set-cookie']).toBeUndefined();
    // The refusal is the one an unknown link gets.
    const unknown = await (await raceApp()).useLink('no-such-token');
    expect(withoutId(two.json())).toEqual(withoutId(unknown.json()));
    // Exactly one new session, and the second browser's old one is kept, with no sockets closed.
    const inserted = t.pg.log.filter(
      (s) => s.tx === 'link use' && s.text.startsWith('INSERT INTO sessions'),
    );
    expect(inserted).toHaveLength(1);
    expect(t.pg.sessionIds(ADA)).toHaveLength(2);
    expect(t.pg.sessionIds(ADA)).toContain(old.id);
    expect(t.closed).toEqual([]);
    expect(t.logs.lines.filter((l) => l['event'] === 'auth.login')).toHaveLength(1);
  });
});

describe.each(CHANGE_VARIANTS)(
  'a link use against a password change with %s, in both orders (E16)',
  (_label, revokeApiKeys) => {
    it('link use first: the change waits and then ends the session the link made', async () => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('magic', MAGIC_TOKEN);
      const own = await browserOf(t, ADA);
      const commit = t.pg.hold(/^COMMIT$/, 'link use');
      const link = t.useLink(MAGIC_TOKEN);
      await t.pg.arrived(commit, 'the link use reaches its commit');
      const changing = runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      await t.pg.until(() => t.pg.isWaiting('change'), 'the change waits for the link use');
      // It has changed nothing yet.
      expect(t.pg.committed.credentials.get(ADA)).not.toBe(`hash-of:${NEW_PASSWORD}`);
      expect(t.pg.steps('change')).not.toContain('delete sessions');
      commit.open();
      expect((await link).statusCode).toBe(200);
      const linkSession = t.pg.log.find(
        (s) => s.tx === 'link use' && s.text.startsWith('INSERT INTO sessions'),
      )?.params[0];
      expect((await changing).ok).toBe(true);
      // The change ends every session but its own, including the one the link made.
      expect(t.pg.sessionIds(ADA)).toEqual([own.id]);
      expect(t.pg.sessionIds(ADA)).not.toContain(linkSession);
    });

    it('change first: the link use waits, then finds its link cancelled and makes no session', async () => {
      const t = await raceApp();
      await withOldPassword(t);
      t.pg.addLink('magic', MAGIC_TOKEN);
      const own = await browserOf(t, ADA);
      const commit = t.pg.hold(/^COMMIT$/, 'change');
      const changing = runChange(t.pg, { revokeApiKeys, sessionId: own.id });
      await t.pg.arrived(commit, 'the change reaches its commit');
      const link = t.useLink(MAGIC_TOKEN);
      await t.pg.until(() => t.pg.isWaiting('link use'), 'the link use waits for the change');
      expect(t.pg.steps('link use')).not.toContain('insert session');
      commit.open();
      expect((await changing).ok).toBe(true);
      const res = await link;
      expect(res.statusCode).toBe(401);
      expect(cookieNames(res)).not.toContain(SESSION_COOKIE);
      expect(t.pg.sessionIds(ADA)).toEqual([own.id]);
    });
  },
);

describe('the model itself: a DELETE removes only the rows its statement could see', () => {
  // Postgres's READ COMMITTED snapshot is taken when a statement starts; a row committed after
  // that is not deleted by it, even if the delete then waits and the transaction commits later.
  // These tests check `FakePg`, not the code under test. They are what makes the cancel's
  // "a link added after the delete started survives" result in SPEC-001 E16 trustworthy.
  const cancel = 'DELETE FROM magic_link_tokens WHERE user_id = $1 AND used_at IS NULL';
  const issueDelete = 'DELETE FROM magic_link_tokens WHERE user_id = $1';

  it.each([
    ['the cancel of a reset or change', cancel],
    ['issueLink’s delete of the user’s links', issueDelete],
  ])('%s leaves a link that was committed after the statement started', async (_what, text) => {
    const t = await raceApp();
    const old = t.pg.addLink('magic', MAGIC_TOKEN);
    const tx = t.pg.begin('deleter');
    await tx.query(text, [ADA]);
    // Another transaction commits a new link while the delete is still open.
    const added = t.pg.addLink('magic', 'a-link-added-later');
    await tx.commit();
    expect(t.pg.magicOf(ADA).map((l) => l.id)).toEqual([added.id]);
    expect(t.pg.magicOf(ADA).map((l) => l.id)).not.toContain(old.id);
  });

  it('a session delete leaves a session that was committed after the statement started', async () => {
    const t = await raceApp();
    const first = await browserOf(t, ADA);
    const tx = t.pg.begin('deleter');
    await tx.query(
      'DELETE FROM sessions WHERE user_id = $1 AND ($2::text IS NULL OR id::text = $2) AND ($3::text IS NULL OR id::text <> $3)',
      [ADA, null, null],
    );
    const later = await browserOf(t, ADA);
    await tx.commit();
    expect(t.pg.sessionIds(ADA)).toEqual([later.id]);
    expect(t.pg.sessionIds(ADA)).not.toContain(first.id);
  });

  it('an update of a link is invisible to other transactions until its commit', async () => {
    const t = await raceApp();
    t.pg.addLink('magic', MAGIC_TOKEN);
    const tx = t.pg.begin('user');
    const used = await tx.query(
      'UPDATE magic_link_tokens t SET used_at = $2 FROM users u WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > $2 AND u.id = t.user_id AND u.active RETURNING t.user_id',
      [hashLinkToken(MAGIC_TOKEN), NOW],
    );
    expect(used.rows).toEqual([{ user_id: ADA }]);
    // Not visible to others before the commit.
    expect(t.pg.magicOf(ADA)[0]?.usedAt).toBeNull();
    await tx.commit();
    expect(t.pg.magicOf(ADA)[0]?.usedAt).toEqual(NOW);
  });
});

describe('the model itself: a change that leaves keys alone does not wait for a link use that holds only the user’s lock', () => {
  // This is NOT a test of the fix and does not run the code under test for the link use: it builds
  // the old link use (user lock only) by hand, so it passes on the old code and the new code alike.
  // It only shows what the model does without the second lock, which is why the model can tell
  // the new order (the tests above) from the old one.
  it('the change finishes without waiting, and the stray session is left', async () => {
    const t = await raceApp();
    await withOldPassword(t);
    const own = await browserOf(t, ADA);
    const stray = t.pg.begin('link use (user lock only)');
    await stray.query('SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE', [ADA]);
    await stray.query('INSERT INTO sessions (id, user_id) VALUES ($1, $2)', ['stray-session', ADA]);
    const done = await runChange(t.pg, { sessionId: own.id });
    expect(done.ok).toBe(true); // it did not wait
    await stray.commit();
    expect(t.pg.sessionIds(ADA)).toContain('stray-session');
  });
});

describe('no token, hash, email or password in a log, an error or an SQL text (E16)', () => {
  it('holds across a link use, a refusal, a failure, a reset and a change', async () => {
    const t = await raceApp();
    await withOldPassword(t);
    t.pg.addLink('magic', MAGIC_TOKEN);
    t.pg.addLink('reset', RESET_TOKEN);
    const own = await browserOf(t, ADA);
    const bodies: string[] = [];
    bodies.push((await t.useLink(MAGIC_TOKEN)).body);
    bodies.push((await t.useLink(MAGIC_TOKEN)).body); // refused
    t.pg.addLink('magic', 'second-magic-token');
    t.pg.failOn = /^INSERT INTO sessions/;
    bodies.push((await t.useLink('second-magic-token')).body); // 500
    bodies.push((await t.reset(RESET_TOKEN)).body);
    await runChange(t.pg, { sessionId: own.id });
    const secrets = [
      MAGIC_TOKEN,
      'second-magic-token',
      RESET_TOKEN,
      hashLinkToken(MAGIC_TOKEN),
      hashLinkToken(RESET_TOKEN),
      'ada@example.com',
      OLD_PASSWORD,
      NEW_PASSWORD,
      OLD_HASH_TEXT,
    ];
    const sqlTexts = t.pg.log.map((s) => s.text).join('\n');
    const everywhere = `${t.logs.text()}\n${bodies.join('\n')}\n${sqlTexts}`;
    for (const secret of secrets) expect(everywhere).not.toContain(secret);
  });
});
