// The whole app with fakes behind it, for the API key tests (PLAN-060 S4): sessions in memory, a
// key store in memory with counters, an executor that echoes who called, and a sync hub over the
// in-memory log. Every route that `buildApp` can register is registered, so a test can compare the
// route table with the app's routes.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { registry } from '@surface/operations';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { hashApiKeyToken, newApiKeyToken } from '../src/auth/api-keys.js';
import { csrfToken } from '../src/auth/csrf.js';
import type { Config } from '../src/config.js';
import { CredentialAuth, type ApiKeyRecord, type ApiKeyStore } from '../src/auth/key-auth.js';
import { SESSION_COOKIE, SESSION_TTL_MS } from '../src/auth/session.js';
import { SessionAuth } from '../src/auth/sessions.js';
import {
  createExecutor,
  type ExecuteOptions,
  type ExecuteResult,
  type Executor,
} from '../src/executor/execute.js';
import type { Pool } from '../src/db/pool.js';
import { HANDLERS } from '../src/handlers/index.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { SetupGate } from '../src/setup/routes.js';
import type { SetupStore } from '../src/setup/store.js';
import { SyncHub } from '../src/sync/hub.js';
import { syncRegistry } from '../src/sync/registry.js';
import { FakeAttempts, FakeAuthStore, WORKSPACE } from './auth-fakes.js';
import { captureLogs, fakeWebDir, testConfig } from './helpers.js';
import { FakeLog } from './sync-fake-log.js';

export type StoredKey = { -readonly [K in keyof ApiKeyRecord]: ApiKeyRecord[K] } & {
  revoked: boolean;
  ownerActive: boolean;
};

/** `api_keys` in memory, with what the tests count: lookups and `last_used_at` writes. */
export class FakeKeyStore implements ApiKeyStore {
  readonly keys = new Map<string, StoredKey>();
  /** Every token hash looked up, in order. */
  readonly lookups: string[] = [];
  readonly touches: { keyId: string; now: Date }[] = [];
  failTouch = false;
  /** When set, `lookup` rejects with this error. */
  failLookup: Error | undefined;

  /** A key with its token, which is never stored. */
  add(over: Partial<StoredKey> = {}): { token: string; key: StoredKey } {
    const { token, keyHash } = newApiKeyToken();
    const key: StoredKey = {
      keyId: randomUUID(),
      userId: randomUUID(),
      role: 'member',
      memberships: [],
      publicTeams: [],
      permissions: null,
      teamIds: null,
      allowDestructive: false,
      lastUsedAt: null,
      revoked: false,
      ownerActive: true,
      ...over,
    };
    this.keys.set(keyHash, key);
    return { token, key };
  }

  lookup = (keyHash: string): Promise<ApiKeyRecord | undefined> => {
    this.lookups.push(keyHash);
    if (this.failLookup) return Promise.reject(this.failLookup);
    const key = this.keys.get(keyHash);
    if (key === undefined || key.revoked || !key.ownerActive) return Promise.resolve(undefined);
    return Promise.resolve({ ...key });
  };

  touch = (keyId: string, now: Date, olderThan: Date): Promise<void> => {
    if (this.failTouch) return Promise.reject(new Error('connection lost'));
    for (const key of this.keys.values()) {
      if (key.keyId === keyId && !key.revoked) {
        if (key.lastUsedAt === null || key.lastUsedAt < olderThan) {
          key.lastUsedAt = now;
          this.touches.push({ keyId, now });
        }
      }
    }
    return Promise.resolve();
  };

  hashOf = hashApiKeyToken;
}

/** Everything a test needs from `keyApp`. */
export interface KeyApp {
  readonly app: FastifyInstance;
  readonly keys: FakeKeyStore;
  readonly sessions: FakeAuthStore;
  readonly credentials: CredentialAuth;
  readonly session: SessionAuth;
  readonly logs: ReturnType<typeof captureLogs>;
  readonly clock: { now: Date };
  /** `Workspace.mcpEnabled`, read by the MCP routes on every request. */
  readonly workspace: { mcpEnabled: boolean; reads: number };
  /** `takeQuery` calls, and how to make the next ones refuse (seconds to retry after). */
  readonly queryLimit: { taken: number; denyForSeconds: number | undefined };
  /** How many times a session was looked up by its cookie. */
  readonly counts: { sessionLookups: number };
  /** The calls the executor stub received: who, for which operation. */
  readonly calls: {
    name: string;
    userId?: string;
    kind: string;
    apiKeyId?: string;
    role?: string;
    memberOf: readonly string[];
  }[];
  /** What each `execute` call was given beyond who called (same order as `calls`). */
  readonly executions: {
    name: string;
    input: unknown;
    options?: ExecuteOptions;
    readOnly?: true;
  }[];
  /** What the next `execute` answers (default: `{ ok: true, result: { calledBy } }`). */
  readonly exec: {
    answer:
      | ((
          name: string,
          input: unknown,
          actor: Actor,
          options: ExecuteOptions | undefined,
        ) => ExecuteResult | Promise<ExecuteResult>)
      | undefined;
    /** Throws this from `execute` when set. */
    throws: Error | undefined;
  };
  /** A live session, as the headers a browser sends: cookie, and the CSRF token it must echo. */
  signIn(userId?: string): { userId: string; cookie: string; csrf: string; sessionId: string };
  close(): Promise<void>;
}

const noSetup: SetupStore = {
  isComplete: () => Promise.resolve(true),
  tokenValid: () => Promise.resolve(false),
  issueToken: () => Promise.resolve(false),
  complete: () => Promise.resolve({ ok: false, reason: 'complete' }),
};

export async function keyApp({
  ready = true,
  config: overrides = {},
  released = true,
  releaseDecidedByCode = false,
  realCatalog = false,
}: {
  ready?: boolean;
  config?: Partial<Config>;
  released?: boolean;
  /** Leave `released` out of the MCP deps, so the code constant decides (it is false until S6). */
  releaseDecidedByCode?: boolean;
  /** List the real registry through the real executor's `operations(actor)` (no database needed). */
  realCatalog?: boolean;
} = {}): Promise<KeyApp> {
  const config = testConfig({ logLevel: 'info', webDir: fakeWebDir(), ...overrides });
  const logs = captureLogs();
  const logger = createLogger(config, logs.stream);
  const lifecycle = new Lifecycle();
  const clock = { now: new Date('2026-12-16T10:00:00Z') };
  const now = () => clock.now;
  const keys = new FakeKeyStore();
  const store = new FakeAuthStore();
  const counts = { sessionLookups: 0 };
  const lookUp = store.session;
  store.session = (tokenHash, at) => {
    counts.sessionLookups += 1;
    return lookUp(tokenHash, at);
  };
  const session = new SessionAuth(store, { now });
  const credentials = new CredentialAuth(session, keys, { now, log: logger });
  const workspace = { mcpEnabled: true, reads: 0 };
  const calls: KeyApp['calls'] = [];
  const executions: KeyApp['executions'] = [];
  const queryLimit: KeyApp['queryLimit'] = { taken: 0, denyForSeconds: undefined };
  const catalog = realCatalog
    ? createExecutor({
        pool: { connect: () => Promise.reject(new Error('no database')) } as unknown as Pool,
        registry,
        handlers: HANDLERS,
        log: logger,
        allowInternal: false,
        syncedModels: [],
      })
    : undefined;
  const exec: KeyApp['exec'] = { answer: undefined, throws: undefined };
  const executor: Executor = {
    operations: (actor) => catalog?.operations(actor) ?? [],
    takeQuery: () => {
      queryLimit.taken += 1;
      return queryLimit.denyForSeconds === undefined
        ? { allowed: true }
        : { allowed: false, retryAfterSeconds: queryLimit.denyForSeconds };
    },
    execute: (name, input, actor, options) => {
      if (exec.throws !== undefined) return Promise.reject(exec.throws);
      executions.push({
        name,
        input,
        ...(options === undefined ? {} : { options }),
        ...(actor.apiKey?.readOnly === true ? { readOnly: true as const } : {}),
      });
      calls.push({
        name,

        kind: actor.kind,
        ...(actor.role === undefined ? {} : { role: actor.role }),
        memberOf: actor.memberOf,
        ...(actor.userId === undefined ? {} : { userId: actor.userId }),
        ...(actor.apiKey === undefined ? {} : { apiKeyId: actor.apiKey.id }),
      });
      return Promise.resolve(
        exec.answer?.(name, input, actor, options) ?? {
          ok: true,
          result: { calledBy: actor.kind },
        },
      );
    },
    executeSynced: () => Promise.reject(new Error('the stub runs no synced mutation')),
  };
  const syncReg = syncRegistry({ includeFixtures: true });
  const log = new FakeLog();
  const hub = new SyncHub({ source: log, registry: syncReg, log: logger });
  // The bootstrap route needs a pool; nothing here reaches it.
  const pool = new pg.Pool({ connectionString: 'postgres://unused@127.0.0.1:1/unused' });
  const app = await buildApp({
    config,
    lifecycle,
    logger,
    setup: { store: noSetup, gate: new SetupGate(noSetup) },
    auth: {
      auth: session,
      credentials,
      store,
      attempts: new FakeAttempts(),
      now,
      // The routes that need a transaction are registered, and never called by these tests.
      withTransaction: () => Promise.reject(new Error('no database in this test')),
      email: { enabled: false, enqueue: () => Promise.resolve(true) },
    },
    mcp: {
      workspaceEnabled: () => {
        workspace.reads += 1;
        return Promise.resolve(workspace.mcpEnabled);
      },
      ...(releaseDecidedByCode ? {} : { released }),
    },
    ops: { registry, resolveActor: credentials.resolveActor, createExecutor: () => executor },
    sync: {
      pool,
      registry: syncReg,
      resolveActor: credentials.resolveActor,
      hub,
      clientOwner: () => Promise.resolve(undefined),
    },
  });
  await hub.start();
  if (ready) lifecycle.markReady();
  return {
    app,
    keys,
    sessions: store,
    credentials,
    session,
    logs,
    clock,
    workspace,
    counts,
    calls,
    executions,
    queryLimit,
    exec,
    signIn(userId = randomUUID()) {
      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const sessionId = `session-${randomUUID()}`;
      store.sessions.set(tokenHash, {
        id: sessionId,
        userId,
        workspaceId: WORKSPACE,
        role: 'member',
        memberships: [],
        publicTeams: [],
        lastUsedAt: clock.now,
        tokenHash,
        expiresAt: new Date(clock.now.getTime() + SESSION_TTL_MS),
      });
      return {
        userId,
        sessionId,
        cookie: `${SESSION_COOKIE}=${token}`,
        csrf: csrfToken(config.sessionSecret, sessionId),
      };
    },
    close: async () => {
      await app.close();
      await hub.stop();
      await pool.end();
    },
  };
}
