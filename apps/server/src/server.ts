/**
 * Server startup (SPEC-004 §8). `startServer()` listens first, so `/healthz`
 * answers and `/readyz` reports 503 while the database is prepared, then runs
 * the startup sequence. `serve()` adds signal handling and exits on failure.
 */
import { registry } from '@surface/operations';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { Registry } from 'prom-client';
import { buildApp } from './app.js';
import { buildInfo, type BuildInfo } from './build-info.js';
import { checkDataDir, uploadsDir } from './data-dir.js';
import type { Config } from './config.js';
import { loadMigrations, migrationStatus, type Migration } from './db/migrate.js';
import { createPool, waitForDatabase, withoutApplicationName, type Pool } from './db/pool.js';
import { prepareDatabase } from './db/prepare.js';
import { auditRecorder, poolAuditWriter } from './audit/store.js';
import { createExecutor, missingHandlers, type Executor } from './executor/execute.js';
import { tokenBucket } from './executor/rate-limit.js';
import { transactionRunner } from './executor/transaction.js';
import { localBlobStore } from './files/blob-store.js';
import { fileStorageStats } from './files/store.js';
import { HANDLERS } from './handlers/index.js';
import { createSystemService } from './handlers/system/service.js';
import { notificationsAfterOperation } from './notifications/after-operation.js';
import { pgAttemptStore } from './auth/attempts.js';
import { CredentialAuth, pgApiKeyStore } from './auth/key-auth.js';
import { SessionAuth } from './auth/sessions.js';
import { pgAuthStore } from './auth/store.js';
import type { ActorResolver } from './http/ops.js';
import { emailOutbox } from './jobs/email.js';
import { automationOutbox } from './jobs/automation-queue.js';
import { notificationOutbox } from './jobs/notification-queue.js';
import { previewOutbox } from './jobs/preview-queue.js';
import { startJobs, type Jobs } from './jobs/index.js';
import { backupDeps } from './backup/deps.js';
import { Lifecycle, startUnlessDraining } from './lifecycle.js';
import { createLogger } from './logger.js';
import { installProcessHandlers } from './shutdown.js';
import { StartupError } from './startup-error.js';
import pg from 'pg';
import { acceptedTeams, type TeamAccess } from './sync/groups.js';
import { presenceAccess } from './sync/presence.js';
import { SyncHub } from './sync/hub.js';
import { pgSyncLogSource, sessionCloser } from './sync/hub-source.js';
import { announceSetup } from './setup/announce.js';
import { SetupGate } from './setup/routes.js';
import { pgSetupStore } from './setup/store.js';
import { clientOwner } from './sync/client-mutations.js';
import { serverSyncRegistry } from './sync/registry.js';

export interface StartOptions {
  logger?: Logger;
  info?: BuildInfo;
  migrations?: Migration[];
  /** How long to wait for the database before giving up (E1). */
  databaseWaitMs?: number;
  /** Who sent a request, instead of the session cookie (tests that sign in without it). */
  resolveActor?: ActorResolver;
  /**
   * Sync the engine fixtures (`DebugItem`) too, for tests of the sync engine (session D's
   * real-server entry). Off by default in every `NODE_ENV`: the web app syncs the production
   * models only, and a schema hash that counted the fixtures would refuse it (SPEC-002 Q8).
   */
  syncFixtures?: boolean;
  /**
   * Tests only, no environment variable: a smaller issue order key limit than 128, to reach
   * re-space mode with few moves (SPEC-020 §4.3 item 6; PLAN-020 S12).
   */
  orderKeyMaxLength?: number;
}

export interface RunningServer {
  app: FastifyInstance;
  lifecycle: Lifecycle;
  pool: Pool;
  logger: Logger;
  /** Resolves when the server is ready; rejects with a StartupError otherwise. */
  ready: Promise<void>;
  /**
   * The app's executor. Only tests use it: they run a system operation the way a job does
   * (PLAN-015 S3). Throws before the app has built it.
   */
  executor: Pick<Executor, 'execute'>;
}

export async function startServer(
  config: Config,
  options: StartOptions = {},
): Promise<RunningServer> {
  const logger = options.logger ?? createLogger(config);
  const info = options.info ?? buildInfo();
  const startedAt = new Date();
  const migrations = options.migrations ?? loadMigrations();
  const lifecycle = new Lifecycle();
  const pool = createPool(config.databaseUrl, logger);
  // One lockout store for sign-in and for handlers that check a password (AC-6; PLAN-001 S6),
  // on a pool of its own: `user.changePassword` reserves an attempt while its transaction holds a
  // connection of `pool`, so sharing it would let concurrent calls take every connection and wait
  // on each other (PLAN-001 S9 security review, M1). Reservations are short, so 2 are enough at
  // our size; a burst of sign-ins queues on them, and one still waiting after the pool's connect
  // timeout fails as a 500, not RATE_LIMITED.
  const attemptsPool = createPool(config.databaseUrl, logger, { max: 2 });
  const attempts = pgAttemptStore(attemptsPool);

  // Hooks run in registration order: the job worker stops before the pool its handlers use.
  let jobs: Jobs | undefined;
  lifecycle.onShutdown('resources', 'job queue', () => jobs?.stop());
  lifecycle.onShutdown('resources', 'database pool', () => pool.end());
  lifecycle.onShutdown('resources', 'lockout pool', () => attemptsPool.end());
  lifecycle.addReadinessCheck('db', async () => {
    await pool.query('SELECT 1');
    return 'ok';
  });
  lifecycle.addReadinessCheck('migrations', () => migrationStatus(pool, migrations));

  // Every registered operation needs a handler; a gap is a build mistake, caught before listening.
  const unhandled = missingHandlers(registry, HANDLERS);
  if (unhandled.length > 0) {
    throw new StartupError(`No handler is registered for: ${unhandled.join(', ')}.`);
  }
  const withTransaction = transactionRunner(pool);
  // The routes' audit entries, each on its own connection (SPEC-071 §4.4).
  const record = auditRecorder(poolAuditWriter(pool));
  const authStore = pgAuthStore(pool, withTransaction);
  const sessions = new SessionAuth(authStore, { log: logger });
  const credentials = new CredentialAuth(sessions, pgApiKeyStore(pool), { log: logger });
  const resolveActor = options.resolveActor ?? credentials.resolveActor;
  const sync = serverSyncRegistry(options);
  // Which teams a user may follow (SPEC-011 §5.7): one rule for the socket and the bootstrap.
  const teamAccess: TeamAccess = (userId, teamIds) => acceptedTeams(pool, userId, teamIds);
  // The hub serves WebSockets, so it runs where HTTP traffic is served (SPEC-004 §7 roles).
  const hub =
    config.role === 'worker'
      ? undefined
      : new SyncHub({
          source: pgSyncLogSource({
            pool,
            listenClient: () =>
              new pg.Client({
                connectionString: withoutApplicationName(config.databaseUrl),
                application_name: 'surface-sync-hub',
                // An idle LISTEN connection only notices a dead peer through TCP keepalive; the
                // hub's ping-round poll covers the time until it does.
                keepAlive: true,
                keepAliveInitialDelayMillis: 10_000,
                connectionTimeoutMillis: 10_000,
              }),
          }),
          registry: sync,
          presenceAccess: presenceAccess(pool, sync),
          log: logger.child({ component: 'sync-hub' }),
          teamAccess,
        });
  // Here at once (if this replica has a hub), and on every replica through `NOTIFY`.
  const closeSessions = sessionCloser({ hub, pool, log: logger });
  // Email is queued on the request's own transaction, in pg-boss once startup has started it.
  const email = emailOutbox({
    enabled: config.smtp !== null,
    sessionSecret: config.sessionSecret,
    sender: () => jobs?.boss,
  });
  // Previews are queued the same way, in every role (SPEC-014 §4.4).
  const previews = previewOutbox(() => jobs?.boss);
  const automations = automationOutbox(() => jobs?.boss);
  const notifications = notificationOutbox(() => jobs?.boss);
  // The uploads volume: the jobs read and write it; operations check bytes on it (§4.3).
  const blobs = localBlobStore(uploadsDir(config.dataDir));
  const setupStore = pgSetupStore(pool);
  const setupGate = new SetupGate(setupStore);
  // Before HTTP stops: clients reconnect elsewhere, or here once we are back (1012).
  if (hub) lifecycle.onShutdown('connections', 'sync hub', () => hub.stop());
  // The app builds the one executor (and the `/metrics` registry); the jobs run operations
  // through the same one (SPEC-015 §6.3), so they share its handlers and metrics.
  let appExecutor: Executor | undefined;
  let appMetrics: Registry | undefined;
  const app = await buildApp({
    config,
    lifecycle,
    logger,
    info,
    sync: {
      pool,
      registry: sync,
      resolveActor,
      sessionIdOf: sessions.sessionIdOf,
      sessionLive: sessions.sessionLive,
      clientOwner: (clientId) => clientOwner(pool, clientId),
      teamAccess,
      ...(hub ? { hub } : {}),
    },
    setup: { store: setupStore, gate: setupGate, record },
    fileStats: () => fileStorageStats(pool),
    mcp: {
      // One indexed read of the singleton row on every request, so a switch applies at once.
      workspaceEnabled: async () => {
        const { rows } = await pool.query<{ mcp_enabled: boolean }>(
          'SELECT mcp_enabled FROM workspace LIMIT 1',
        );
        return rows[0]?.mcp_enabled === true;
      },
    },
    auth: {
      auth: sessions,
      credentials,
      store: authStore,
      attempts,
      closeSessions,
      email,
      withTransaction,
      record,
    },
    ops: {
      registry,
      resolveActor,
      createExecutor: (metrics) => {
        appMetrics = metrics;
        appExecutor = createExecutor({
          pool,
          registry,
          handlers: HANDLERS,
          checks: [notificationsAfterOperation],
          log: logger,
          // Internal (debug) operations exist only outside production (SPEC-003 §6 step 2).
          allowInternal: config.nodeEnv !== 'production',
          rateLimiter: tokenBucket(),
          email,
          previews,
          automations,
          notifications,
          blobs,
          closeSessions,
          publicUrl: config.publicUrl,
          mcpAvailable: config.mcpEnabled,
          system: createSystemService({
            config,
            pool,
            build: info,
            startedAt,
            log: logger.child({ component: 'system' }),
          }),
          attempts,
          syncedModels: sync.models.map((model) => model.name),
          ...(options.orderKeyMaxLength === undefined
            ? {}
            : { orderKeyMaxLength: options.orderKeyMaxLength }),
          ...(hub
            ? { connectionGroups: (userId, clientId) => hub.connectionGroups(userId, clientId) }
            : {}),
          ...(metrics ? { metrics } : {}),
        });
        return appExecutor;
      },
    },
  });
  await app.listen({ port: config.port, host: config.host });

  const ready = (async () => {
    // SPEC-004 E5: a data volume Surface can't write to (DATA_DIR or its uploads folder) stops
    // startup with `surface doctor`'s message, before the database wait, not at the first upload.
    await checkDataDir(config.dataDir);

    await waitForDatabase(pool, {
      log: logger,
      databaseUrl: config.databaseUrl,
      ...(options.databaseWaitMs === undefined ? {} : { timeoutMs: options.databaseWaitMs }),
    });
    // Version check first, then extensions and migrations under one lock, so an
    // unsupported server is reported before anything changes (SPEC-004 §8).
    const { postgresVersion } = await prepareDatabase(pool, {
      log: logger,
      appVersion: info.version,
      migrations,
    });

    // Step 5: where people open the app, log the setup link while setup is incomplete.
    if (config.role !== 'worker') {
      await announceSetup(setupStore, {
        publicUrl: config.publicUrl,
        configuredToken: config.setupToken,
        log: logger,
      });
    }
    await hub?.start();
    // `all` and `worker` run the jobs; `web` starts the queue only to queue previews (SPEC-014
    // §4.4) and email (PLAN-001 S4), so every role starts it.
    if (appExecutor === undefined) throw new Error('The app built no executor for the jobs');
    const executor = appExecutor;
    // A shutdown while pg-boss starts finds no `jobs` to stop: stop it once it has started.
    jobs = await startUnlessDraining(lifecycle, () =>
      startJobs({
        databaseUrl: config.databaseUrl,
        pool,
        blobs,
        executor,
        ...(appMetrics ? { metrics: appMetrics } : {}),
        log: logger,
        work: config.role !== 'web',
        backup: {
          ...backupDeps(config, pool, logger.child({ component: 'backup' })),
          schedule: config.backup.schedule,
        },
        ...(config.smtp === null
          ? {}
          : { mail: { smtp: config.smtp, sessionSecret: config.sessionSecret } }),
      }),
    );

    lifecycle.markReady();
    // A shutdown that started during startup leaves us draining: don't claim ready.
    if (lifecycle.state !== 'ready') return;
    logger.info(
      {
        version: info.version,
        commit: info.commit,
        url: config.publicUrl,
        role: config.role,
        postgresVersion,
      },
      'Surface is ready',
    );
  })();

  // Mark as handled so a failure before the caller awaits `ready` is not reported
  // as an unhandled rejection. Awaiting `ready` still rejects.
  ready.catch(() => undefined);

  const executor: RunningServer['executor'] = {
    execute: (...args) => {
      if (appExecutor === undefined) throw new Error('The app built no executor yet');
      return appExecutor.execute(...args);
    },
  };
  return { app, lifecycle, pool, logger, ready, executor };
}

/** `surface serve`: run until a signal arrives; exit 1 if startup fails. */
export async function serve(config: Config): Promise<void> {
  const server = await startServer(config);
  const { app, lifecycle, logger } = server;
  installProcessHandlers({ app, lifecycle, log: logger });

  try {
    await server.ready;
  } catch (error) {
    if (error instanceof StartupError) logger.fatal(error.message);
    else logger.fatal({ err: error }, 'startup failed');
    lifecycle.beginDraining();
    await app.close().catch(() => undefined);
    await server.pool.end().catch(() => undefined);
    process.exit(1);
  }
}
