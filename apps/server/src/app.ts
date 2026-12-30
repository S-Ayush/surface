/**
 * Fastify app factory. Pure construction: no listening, no signal handlers,
 * so tests can build an app and drive it with `inject()`.
 */
import { randomUUID } from 'node:crypto';
import type { OperationRegistry } from '@surface/operations';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { Registry } from 'prom-client';
import { buildInfo, defaultWebDir, type BuildInfo } from './build-info.js';
import type { AttemptStore } from './auth/attempts.js';
import { keyResponseHeaders } from './auth/credential.js';
import { CredentialAuth } from './auth/key-auth.js';
import type { AuditRecorder } from './audit/store.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerAccountRoutes } from './handlers/account/routes.js';
import { uploadsDir } from './data-dir.js';
import { localBlobStore } from './files/blob-store.js';
import { diskSpace } from './files/limits.js';
import { registerFileRoutes } from './files/routes.js';
import type { FileStorageStats } from './files/store.js';
import type { SessionAuth } from './auth/sessions.js';
import type { AuthStore } from './auth/store.js';
import type { EmailOutbox } from './jobs/email.js';
import type { WithTransaction } from './executor/transaction.js';
import type { Config } from './config.js';
import type { Executor } from './executor/execute.js';
import { trustReverseProxy } from './http/client-address.js';
import { registerErrorHandler } from './http/errors.js';
import { registerHealthRoutes } from './http/health.js';
import { mcpMetrics } from './mcp/metrics.js';
import { keyAuthMetrics, registerFileMetrics, registerMetrics } from './http/metrics.js';
import { registerOpsRoutes, type ActorResolver } from './http/ops.js';
import { registerSecurityHeaders } from './http/security-headers.js';
import { readIndexHtml, registerWebApp } from './http/static.js';
import { registerSetupRoutes, type SetupGate } from './setup/routes.js';
import type { SetupStore } from './setup/store.js';
import { registerMcpRoutes } from './mcp/routes.js';
import { hubMetrics } from './sync/hub.js';
import { registerSyncRoutes, type SyncRoutesDeps } from './sync/routes.js';
import type { Lifecycle } from './lifecycle.js';

/** The operations API (SPEC-003 §9). Left out by tests that don't need a database. */
export interface OpsDeps {
  registry: OperationRegistry;
  resolveActor: ActorResolver;
  /** Built here so the executor records into the app's `/metrics` registry, when enabled. */
  createExecutor: (metrics: Registry | undefined) => Executor;
}

export interface AppDeps {
  config: Config;
  lifecycle: Lifecycle;
  logger: Logger;
  info?: BuildInfo;
  ops?: OpsDeps;
  /** The sync routes (PLAN-002 S3+). Left out by tests that don't need a database. */
  sync?: SyncDeps;
  /** First-run setup and its guard (PLAN-001 S2). Left out by tests that don't need it. */
  setup?: { store: SetupStore; gate: SetupGate; record?: AuditRecorder };
  /** Sign-in, sessions and CSRF (PLAN-001 S3). Left out by tests that don't need them. */
  auth?: AuthDeps;
  /** Stored bytes and the `blob_release` backlog, for `/metrics` (SPEC-014 §10). */
  fileStats?: () => Promise<FileStorageStats>;
  /**
   * `/mcp` and `/mcp/readonly` (PLAN-061 S2). Needs `auth` too: only an API key signs in there.
   * Left out by tests that don't need them.
   */
  mcp?: McpDeps;
}

/** What the MCP routes need from outside `src/mcp/`, which may not touch the database itself. */
export interface McpDeps {
  /** `Workspace.mcpEnabled`, read on every request. */
  workspaceEnabled: () => Promise<boolean>;
}

export interface AuthDeps {
  /** Logs and stores the sign-in routes' audit lines (SPEC-071 §4.4). Default: log only. */
  record?: AuditRecorder;
  auth: SessionAuth;
  /**
   * Session or API key (PLAN-060 S4): what the file routes and the key metric use. Without it
   * (tests with no key store) the file routes serve sessions only, and an `sfc_` header is an
   * invalid key there, never a session.
   */
  credentials?: CredentialAuth;
  store: AuthStore;
  attempts: AttemptStore;
  /** Closes sessions' sockets on sign-out (the sync hub, where it runs). */
  closeSessions?: (sessionIds: readonly string[]) => void;
  /** Queues email on a route's transaction (magic link, reset; PLAN-001 S4). */
  email?: EmailOutbox;
  /** A transaction for a route's writes and the email it queues, together. */
  withTransaction?: WithTransaction;
  now?: () => Date;
  /** Password checking, for tests that count the work (AC-5). */
  verify?: (hash: string, password: string) => Promise<boolean>;
}

/** The executor comes from `ops`, shared with the operations API. */
export type SyncDeps = Omit<SyncRoutesDeps, 'lifecycle' | 'executor'>;

/** Accept a caller's X-Request-Id only if it is short and safe to log. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

export async function buildApp({
  config,
  lifecycle,
  logger,
  info = buildInfo(),
  ops,
  sync,
  setup,
  auth,
  fileStats,
  mcp,
}: AppDeps): Promise<FastifyInstance> {
  // Widened to Fastify's base logger type so the instance keeps its default generics.
  const loggerInstance: FastifyBaseLogger = logger;
  const app = Fastify({
    loggerInstance,
    trustProxy: config.trustProxy ? trustReverseProxy : false, // SPEC-004 §7, D6
    requestIdHeader: false,
    logController: new LogController({ requestIdLogLabel: 'reqId' }),
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming)
        ? incoming
        : randomUUID();
    },
    return503OnClosing: true,
    forceCloseConnections: 'idle',
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
    // A request made with an API key is never cached, and says what the answer depends on.
    keyResponseHeaders(request, reply);
    // While draining, close keep-alive sockets after each response so shutdown
    // does not wait for idle connections that finished their last request.
    if (lifecycle.state === 'draining') reply.header('connection', 'close');
  });

  const webDir = config.webDir ?? defaultWebDir();
  const indexHtml = readIndexHtml(webDir);
  registerSecurityHeaders(app, indexHtml, { https: config.secureCookies });
  registerErrorHandler(app);
  const metrics = config.metricsEnabled ? registerMetrics(app) : undefined;
  if (metrics && fileStats) registerFileMetrics(metrics, fileStats, logger);
  registerHealthRoutes(app, lifecycle, info);
  // Its guard is an `onRequest` hook: registered before the routes it closes until setup is done.
  if (setup) {
    registerSetupRoutes(app, {
      ...setup,
      lifecycle,
      secureCookies: config.secureCookies,
      sessionSecret: config.sessionSecret,
    });
  }
  // After the setup guard, before the routes: the CSRF check is an `onRequest` hook too.
  const credentials =
    auth?.credentials ?? (auth ? new CredentialAuth(auth.auth, undefined) : undefined);
  if (metrics && credentials) credentials.useMetrics(keyAuthMetrics(metrics));
  if (auth && credentials) {
    registerAuthRoutes(app, {
      ...auth,
      lifecycle,
      secureCookies: config.secureCookies,
      sessionSecret: config.sessionSecret,
      allowedOrigin: new URL(config.publicUrl).origin,
      smtpEnabled: config.smtp !== null,
      setupComplete: setup ? () => setup.gate.isComplete() : () => Promise.resolve(true),
    });
    // Magic links and password reset (PLAN-001 S4, session E): they need the email outbox and a
    // transaction, so tests that build the app without them get no such routes.
    if (auth.email && auth.withTransaction) {
      registerAccountRoutes(app, {
        auth: auth.auth,
        lifecycle,
        secureCookies: config.secureCookies,
        sessionSecret: config.sessionSecret,
        allowedOrigin: new URL(config.publicUrl).origin,
        publicUrl: config.publicUrl,
        email: auth.email,
        withTransaction: auth.withTransaction,
        attempts: auth.attempts,
        ...(auth.record ? { record: auth.record } : {}),
        ...(auth.closeSessions ? { closeSessions: auth.closeSessions } : {}),
        ...(auth.now ? { now: auth.now } : {}),
      });
    }
    // Avatars and the logo (PLAN-001 S6, session E; ADR-0014): bytes on the uploads volume.
    if (auth.withTransaction) {
      registerFileRoutes(app, {
        auth: credentials,
        lifecycle,
        withTransaction: auth.withTransaction,
        blobs: localBlobStore(uploadsDir(config.dataDir)),
        log: logger,
        uploadMaxMb: config.uploadMaxMb,
        diskSpace: diskSpace(uploadsDir(config.dataDir)),
      });
    }
  }
  // One executor for the operations API and `POST /sync/mutate`: one rate limiter, one set of metrics.
  const executor = ops?.createExecutor(metrics);
  if (ops && executor) {
    registerOpsRoutes(app, {
      executor,
      registry: ops.registry,
      resolveActor: ops.resolveActor,
      lifecycle,
      version: info.version,
    });
  }
  if (sync) {
    if (sync.hub && metrics) sync.hub.useMetrics(hubMetrics(metrics));
    registerSyncRoutes(app, {
      ...sync,
      ...(executor ? { executor } : {}),
      lifecycle,
      allowedOrigin: new URL(config.publicUrl).origin,
    });
  }
  if (mcp && credentials) {
    registerMcpRoutes(app, {
      lifecycle,
      enabled: config.mcpEnabled,
      allowedOrigin: new URL(config.publicUrl).origin,
      version: info.version,
      caller: (request) => credentials.caller(request),
      workspaceEnabled: mcp.workspaceEnabled,
      ...(executor ? { executor } : {}),
      ...(metrics ? { metrics: mcpMetrics(metrics) } : {}),
    });
  }
  await registerWebApp(app, webDir, indexHtml !== undefined);

  return app;
}
