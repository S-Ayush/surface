/**
 * `@surface/server/testing`: the real server for the sync simulation (PLAN-002 S9 part 2; the
 * session-d2 file's "Real-server test entry"). `tests/sync-sim` wraps it in its `SimServer`, so
 * the convergence and exactly-once properties also run against the executor, the repo layer,
 * `sync_log`, the hub and Postgres.
 *
 * - Starts the server through `startServer` on `127.0.0.1:0` with the engine fixtures synced
 *   (`syncFixtures`), completes first-run setup once, and signs in N users with real sessions
 *   and CSRF tokens (PLAN-001 S3), all members of the setup's team.
 * - `restart()` shuts the server down the way a signal does and starts a new one on the same
 *   database; sessions, rows and `client_mutations` survive, the port may change.
 * - Reads (`head`, `items`) go to the database directly.
 *
 * Config is built in code, never from `process.env` (CLAUDE.md rule 7). Only `tests/` and this
 * app's own tests import it (dependency-cruiser `server-testing-only-in-tests`), and it is not
 * part of the build (`tsconfig.build.json` includes `src` only).
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_VIEW_STATE, systemActor } from '@surface/domain';
import { registry } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { pino, type Logger } from 'pino';
import { z } from 'zod';
import { csrfToken } from '../../src/auth/csrf.js';
import { SESSION_COOKIE } from '../../src/auth/session.js';
import { pgAuthStore } from '../../src/auth/store.js';
import { loadConfig, type Config } from '../../src/config.js';
import { createPool } from '../../src/db/pool.js';
import { createLogger } from '../../src/logger.js';
import { uuidv7 } from '../../src/db/uuidv7.js';
import { createExecutor, type Executor } from '../../src/executor/execute.js';
import { transactionRunner } from '../../src/executor/transaction.js';
import { HANDLERS } from '../../src/handlers/index.js';
import { startServer, type RunningServer } from '../../src/server.js';
import { gracefulShutdown } from '../../src/shutdown.js';
import { setupInputSchema } from '../../src/setup/input.js';
import { pgSetupStore } from '../../src/setup/store.js';
import { serverSyncRegistry } from '../../src/sync/registry.js';
import { pruneSyncLog, syncRepo } from '../../src/sync/repo.js';
import { CSRF_COOKIE, CSRF_HEADER } from '@surface/sync-protocol';

export {
  createDatabaseFrom,
  createTemplateDatabase,
  startTestPostgres,
  type TestDatabaseHandle,
  type TestPostgres,
} from './postgres.js';

export interface TestServerOptions {
  /**
   * A database on a running PostgreSQL that has not been set up yet: empty or migrated (startup
   * migrates it), such as `createTestDatabase()`. One that an earlier entry set up is refused.
   */
  readonly databaseUrl: string;
  /** Users to sign in (default 1). The first is the workspace's Admin. */
  readonly users?: number;
  /** Defaults to a silent logger; `errorLogger` reports the server's errors to a harness. */
  readonly logger?: Logger;
  /** A smaller issue order key limit than 128, to reach re-space mode (PLAN-020 S12). */
  readonly orderKeyMaxLength?: number;
}

/** A signed-in user: send `cookie` with every request, and `csrfToken` with every POST. */
export interface TestUser {
  readonly id: string;
  readonly email: string;
  /** A `Cookie` header value carrying the session and CSRF cookies. */
  readonly cookie: string;
  /** For the `X-CSRF-Token` header (`CSRF_HEADER`). */
  readonly csrfToken: string;
}

/** A `debug_items` row as stored. A deleted item has no row. */
export interface DebugItemRow {
  readonly id: string;
  readonly title: string;
  readonly counter: number;
  readonly archived: boolean;
  /** ISO 8601 with milliseconds, as clients receive it (protocol v0.7), or null. */
  readonly archivedAt: string | null;
  readonly syncGroups: readonly string[];
}

/** An `issues` row as stored, the fields the issue properties compare (PLAN-011 S4). */
export interface IssueRow {
  readonly id: string;
  readonly teamId: string;
  readonly number: number;
  readonly title: string;
  readonly statusId: string;
  readonly priority: number;
  readonly labelIds: readonly string[];
  readonly sortOrder: string;
  readonly syncGroups: readonly string[];
  /** The `sync_id` of the issue's `I` row: commit order (null once retention pruned it). */
  readonly insertedAt: number | null;
}

/** A `drafts` row as stored (PLAN-012 S5): what the draft property compares. */
export interface DraftRow {
  readonly id: string;
  readonly userId: string;
  readonly kind: string;
  readonly teamId: string | null;
  readonly issueId: string | null;
  readonly data: unknown;
  readonly syncGroups: readonly string[];
}

/** A `custom_views` row as stored (PLAN-021 S4): what the view property compares. */
export interface ViewRow {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
  readonly teamId: string | null;
  readonly ownerId: string;
  readonly syncGroups: readonly string[];
}

/** A `view_preferences` row as stored (PLAN-021 S5): what the preference property compares. */
export interface ViewPreferenceRow {
  readonly id: string;
  readonly userId: string;
  readonly target: string;
  readonly teamId: string | null;
  readonly viewId: string | null;
  readonly labelId: string | null;
  readonly tab: string | null;
  readonly syncGroups: readonly string[];
}

/** A `comments` row as stored, the fields the comment property compares (PLAN-013 S3). */
export interface CommentRow {
  readonly id: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly parentCommentId: string | null;
  readonly userId: string;
  readonly actorKind: string;
  readonly body: unknown;
  readonly version: number;
  readonly editedAt: string | null;
  readonly deletedAt: string | null;
  readonly resolvedAt: string | null;
  readonly resolvedById: string | null;
  readonly syncGroups: readonly string[];
}

/**
 * A stored attachment (PLAN-014 S4a), timestamps as ISO strings, with `fileIssueId`: the issue its
 * `files` row belongs to (null for a link), so the sync suite checks a claim landed on the issue.
 */
export interface AttachmentRow {
  readonly id: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly kind: string;
  readonly title: string;
  readonly url: string | null;
  readonly fileId: string | null;
  readonly fileName: string | null;
  readonly mimeType: string | null;
  readonly size: number | null;
  readonly imageWidth: number | null;
  readonly imageHeight: number | null;
  readonly previewFileId: string | null;
  readonly creatorId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly syncGroups: readonly string[];
  readonly fileIssueId: string | null;
}

/** An unclaimed `attachment` upload of one user (PLAN-014 S4a), as the upload route answers. */
export interface TestUpload {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly width: number;
  readonly height: number;
}

/** A stored reaction (PLAN-013 S4), timestamps as ISO strings. */
export interface ReactionRow {
  readonly id: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly commentId: string | null;
  readonly userId: string;
  readonly emoji: string;
  readonly createdAt: string;
  readonly syncGroups: readonly string[];
}

/** A stored `issue_content` row (PLAN-011 S6): the fields the description property compares. */
export interface IssueContentRow {
  readonly id: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly description: unknown;
  readonly version: number;
  readonly syncGroups: readonly string[];
}

/** A stored `issue_history` row (PLAN-011 S6), without its timestamps. */
export interface IssueHistoryRow {
  readonly id: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly actorKind: string;
  readonly actorId: string | null;
  readonly apiKeyId: string | null;
  readonly kind: string;
  readonly changes: unknown;
  readonly syncGroups: readonly string[];
}

/** The SPEC-003 response body of `POST /api/ops/:name`. */
export type OpResponse =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export interface TestServer {
  /**
   * `http://127.0.0.1:<port>`. Changes at each restart. The socket refuses an `Origin` other than
   * `http://127.0.0.1` (`SURFACE_URL`, without the port), so clients send none, as Node's do.
   */
  readonly url: string;
  readonly users: readonly TestUser[];
  /** The hash of the models the server syncs, the engine fixtures included. */
  readonly schemaHash: string;
  /** Run an operation as `user` over HTTP: session, CSRF, executor and repo, like a client. */
  run(user: TestUser, name: string, input: unknown): Promise<OpResponse>;
  /** The last committed `sync_id` (0 when nothing is logged yet). */
  head(): Promise<number>;
  /**
   * The last committed `sync_id` that may reach `userId`'s connections: rows held only by other
   * users' `user:` groups (their drafts, PLAN-012 S5) are left out. 0 when none.
   */
  headFor(userId: string): Promise<number>;
  /** Every `debug_items` row, by id. */
  items(): Promise<DebugItemRow[]>;
  /** Every `issues` row, by id (PLAN-011 S4). */
  issues(): Promise<IssueRow[]>;
  /** Every `drafts` row, by id (PLAN-012 S5). */
  drafts(): Promise<DraftRow[]>;
  /** Every `custom_views` row, by id (PLAN-021 S4). */
  views(): Promise<ViewRow[]>;
  /**
   * Seeds one workspace view, one view of the setup's team (SIM) and one personal view per user,
   * through the repo (the sim's view steps write more, PLAN-021 S7a). Not held: nothing here
   * needs a browser.
   */
  seedViews(): Promise<void>;
  /** Every `view_preferences` row, by id (PLAN-021 S5). */
  viewPreferences(): Promise<ViewPreferenceRow[]>;
  /**
   * Seeds each user's preferences for the setup team (SIM), a view and My issues, through the repo
   * (`viewPreference.set` is blocked until S7a's loader exists). Not held: no browser.
   */
  seedViewPreferences(): Promise<void>;
  /** Every `comments` row, by id (PLAN-013 S3). */
  comments(): Promise<CommentRow[]>;
  /** How many `reactions` rows are stored (PLAN-013 S3: none until `reaction.set`, S4). */
  reactionCount(): Promise<number>;
  /** Every `reactions` row, by id (PLAN-013 S4). */
  reactions(): Promise<ReactionRow[]>;
  /** Every `attachments` row, by id (PLAN-014 S4a). */
  attachments(): Promise<AttachmentRow[]>;
  /**
   * `count` unclaimed `attachment` uploads (640×480 PNGs) for each user, by user id (PLAN-014
   * S4a): `files` rows only, as the upload route leaves them, without bytes (nothing here reads
   * them). `files` is server-only and unsynced, so the rows log nothing.
   */
  seedUploads(count: number): Promise<Record<string, readonly TestUpload[]>>;
  /**
   * What the `files-preview` job does for a file attachment (PLAN-014 S4a; the job is S4b): a
   * `preview` row for its file, then `attachment.setPreview` as the system actor. Resolves false
   * for a link or a gone attachment, or when the operation refused.
   */
  previewAttachment(attachmentId: string): Promise<boolean>;
  /** Every `issue_content` row, by id (PLAN-011 S6). */
  issueContents(): Promise<IssueContentRow[]>;
  /** Every `issue_history` row, by id (PLAN-011 S6). */
  issueHistories(): Promise<IssueHistoryRow[]>;
  /**
   * The `event_outbox` events of `type`, oldest first, with their `data` (PLAN-013 S4: the sync
   * suite counts `reaction.removed`, emitted only when a clear removed a row).
   */
  events(type: string): Promise<OutboxEventRow[]>;
  /** Every team's default status, and every `workflow_statuses` and `labels` row (PLAN-010 S5). */
  workflow(): Promise<WorkflowRows>;
  /**
   * Every issue's lifecycle, by id (PLAN-015 S2): `archivedAt` and `deletedAt` as ISO strings or
   * null, so the lifecycle property tells live issues from archived and deleted ones.
   */
  issueLifecycles(): Promise<IssueLifecycleRow[]>;
  /**
   * Closes a live issue with a logged `issue.update` (to the team's first Completed status, by
   * position) when it is open, then runs `issue.autoArchive` as the system actor through an
   * executor whose clock is 13 months ahead, as the job would (PLAN-015 S3). Resolves true only
   * when the issue was archived: false for one that is not live, or that an edit reopened first.
   */
  autoArchive(issueId: string): Promise<boolean>;
  /**
   * One operation as the system actor through an executor with `retries: 0`, so a deadlock
   * (`40P01`) or serialization failure surfaces as `CONFLICT` instead of being retried away
   * (PLAN-022 S1). The system actor skips permission checks.
   */
  runOnce(
    name: string,
    input: unknown,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /**
   * Retention runs now: `sync_log` keeps only its newest row, so a client behind it gets
   * `resync(too_old)` when it next connects (SPEC-002 E8). The job's own pruning, all at once.
   */
  compactLog(): Promise<void>;
  /** Shut down like `SIGTERM` (sockets close with 1012), then start again on the same database. */
  restart(): Promise<void>;
  /** Shut down and release the database; a second call does nothing. The caller drops its database afterwards. */
  stop(): Promise<void>;
}

const OpResponseSchema = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

/** The rows the workflow property reads (PLAN-010 S5, SPEC-010 AC-19). */
export interface WorkflowRows {
  readonly teams: readonly { id: string; key: string; defaultStatusId: string }[];
  readonly statuses: readonly { id: string; teamId: string; name: string; category: string }[];
  readonly labels: readonly { id: string; teamId: string | null; name: string }[];
}

const WorkflowTeamRow = z.object({
  id: z.string(),
  key: z.string(),
  default_status_id: z.string(),
});
const WorkflowStatusRow = z.object({
  id: z.string(),
  team_id: z.string(),
  name: z.string(),
  category: z.string(),
});
const WorkflowLabelRow = z.object({
  id: z.string(),
  team_id: z.string().nullable(),
  name: z.string(),
});

/** An issue's lifecycle fields (PLAN-015 S2). */
export interface IssueLifecycleRow {
  readonly id: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
}

const IssueLifecycleDbRow = z.object({
  id: z.string(),
  archived_at: z.string().nullable(),
  deleted_at: z.string().nullable(),
});

const IssueDbRow = z.object({
  id: z.string(),
  team_id: z.string(),
  number: z.number(),
  title: z.string(),
  status_id: z.string(),
  priority: z.number(),
  label_ids: z.array(z.string()),
  sort_order: z.string(),
  sync_groups: z.array(z.string()),
  inserted_at: z.string().nullable(),
});

const DraftDbRow = z.object({
  id: z.string(),
  user_id: z.string(),
  kind: z.string(),
  team_id: z.string().nullable(),
  issue_id: z.string().nullable(),
  data: z.unknown(),
  sync_groups: z.array(z.string()),
});

const instantText = z
  .date()
  .nullable()
  .transform((value) => value?.toISOString() ?? null);

const CommentDbRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  team_id: z.string(),
  parent_comment_id: z.string().nullable(),
  user_id: z.string(),
  actor_kind: z.string(),
  body: z.unknown(),
  version: z.number(),
  edited_at: instantText,
  deleted_at: instantText,
  resolved_at: instantText,
  resolved_by_id: z.string().nullable(),
  sync_groups: z.array(z.string()),
});

const ReactionDbRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  team_id: z.string(),
  comment_id: z.string().nullable(),
  user_id: z.string(),
  emoji: z.string(),
  created_at: z.date().transform((value) => value.toISOString()),
  sync_groups: z.array(z.string()),
});

const AttachmentDbRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  team_id: z.string(),
  kind: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  file_id: z.string().nullable(),
  file_name: z.string().nullable(),
  mime_type: z.string().nullable(),
  size: z.number().nullable(),
  image_width: z.number().nullable(),
  image_height: z.number().nullable(),
  preview_file_id: z.string().nullable(),
  creator_id: z.string(),
  created_at: z.date().transform((value) => value.toISOString()),
  updated_at: z.date().transform((value) => value.toISOString()),
  sync_groups: z.array(z.string()),
  file_issue_id: z.string().nullable(),
});

const IssueContentDbRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  team_id: z.string(),
  description: z.unknown(),
  version: z.number(),
  sync_groups: z.array(z.string()),
});

const IssueHistoryDbRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  team_id: z.string(),
  actor_kind: z.string(),
  actor_id: z.string().nullable(),
  api_key_id: z.string().nullable(),
  kind: z.string(),
  changes: z.unknown(),
  sync_groups: z.array(z.string()),
});

const OutboxEventDbRow = z.object({ type: z.string(), data: z.unknown() });

/** One `event_outbox` row's name and data. */
export type OutboxEventRow = z.infer<typeof OutboxEventDbRow>;

const ItemRow = z.object({
  id: z.string(),
  title: z.string(),
  counter: z.number(),
  archived: z.boolean(),
  archived_at: z.date().nullable(),
  sync_groups: z.array(z.string()),
});

export async function startTestServer(options: TestServerOptions): Promise<TestServer> {
  const userCount = options.users ?? 1;
  if (!Number.isInteger(userCount) || userCount < 1) {
    throw new RangeError(`users must be a whole number of at least 1 (got ${userCount}).`);
  }
  const logger = options.logger ?? pino({ level: 'silent' });
  const setupToken = randomBytes(24).toString('hex');
  // Its own DATA_DIR, so servers running at once (sync-sim's parallel files) never share uploads.
  const dataDir = await mkdtemp(path.join(tmpdir(), 'surface-test-server-'));
  const config = testServerConfig(options.databaseUrl, setupToken, dataDir);
  // Reads and sign-ins outlive restarts, so they get a pool of their own, built like the server's
  // (an idle connection that fails is logged, not an uncaught 'error').
  const db = createPool(options.databaseUrl, logger, { max: 2 });
  let stopped = false;

  let server: RunningServer | undefined;
  let url = '';
  const start = async (): Promise<void> => {
    if (stopped) throw new Error('This test server was stopped. Start a new one.');
    const started = await startServer(config, {
      logger,
      syncFixtures: true,
      ...(options.orderKeyMaxLength === undefined
        ? {}
        : { orderKeyMaxLength: options.orderKeyMaxLength }),
    });
    server = started;
    await started.ready;
    const address = started.app.server.address();
    if (address === null || typeof address === 'string') throw new Error('no TCP port assigned');
    url = `http://127.0.0.1:${address.port}`;
  };
  const shutdown = async (): Promise<void> => {
    const running = server;
    server = undefined;
    if (running === undefined) return;
    await gracefulShutdown({ app: running.app, lifecycle: running.lifecycle, log: logger });
  };

  try {
    await start();
    const users = await signIn(db, config, setupToken, userCount);
    const runOp = async (user: TestUser, name: string, input: unknown): Promise<OpResponse> => {
      const response = await fetch(`${url}/api/ops/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: {
          cookie: user.cookie,
          [CSRF_HEADER]: user.csrfToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ input }),
      });
      return OpResponseSchema.parse(await response.json());
    };
    // A second executor on the same database whose clock runs 13 months ahead: `issue.autoArchive`
    // through it finds a just-closed issue due (the default period is 6), with no raw write. Its
    // commits reach the hub through `NOTIFY` like any other (PLAN-015 S3).
    let ahead: Executor | undefined;
    const dueExecutor = (): Executor =>
      (ahead ??= createExecutor({
        pool: db,
        registry,
        handlers: HANDLERS,
        log: logger,
        allowInternal: true,
        publicUrl: config.publicUrl,
        syncedModels: serverSyncRegistry({ syncFixtures: true }).models.map((m) => m.name),
        clock: () => new Date(Date.now() + 13 * 30 * 24 * 60 * 60 * 1000),
      }));
    // The same on the real clock, for the system-only operations a job runs now (PLAN-014 S4a:
    // `attachment.setPreview`, as the `files-preview` job will).
    let now: Executor | undefined;
    const systemExecutor = (): Executor =>
      (now ??= createExecutor({
        pool: db,
        registry,
        handlers: HANDLERS,
        log: logger,
        allowInternal: true,
        publicUrl: config.publicUrl,
        syncedModels: serverSyncRegistry({ syncFixtures: true }).models.map((m) => m.name),
      }));
    // No retries: PLAN-022 S1 needs to see the failure a retry would hide.
    let once: Executor | undefined;
    const noRetryExecutor = (): Executor =>
      (once ??= createExecutor({
        pool: db,
        registry,
        handlers: HANDLERS,
        log: logger,
        allowInternal: true,
        publicUrl: config.publicUrl,
        syncedModels: serverSyncRegistry({ syncFixtures: true }).models.map((m) => m.name),
        retries: 0,
      }));
    return {
      get url() {
        return url;
      },
      users,
      runOnce: async (name, input) => {
        const result = await noRetryExecutor().execute(name, input, systemActor());
        return result.ok ? { ok: true } : { ok: false, code: result.error.code };
      },
      schemaHash: serverSyncRegistry({ syncFixtures: true }).schemaHash,
      run: runOp,
      head: async () => {
        const { rows } = await db.query<{ head: string | null }>(
          'SELECT max(sync_id)::text AS head FROM sync_log',
        );
        return Number(rows[0]?.head ?? 0);
      },
      headFor: async (userId) => {
        // A row only other users' `user:` groups hold never reaches this user's connections.
        const { rows } = await db.query<{ head: string | null }>(
          `SELECT max(sync_id)::text AS head FROM sync_log
            WHERE EXISTS (SELECT 1 FROM unnest(groups) g WHERE g NOT LIKE 'user:%' OR g = $1)`,
          [`user:${userId}`],
        );
        return Number(rows[0]?.head ?? 0);
      },
      items: async () => {
        const { rows } = await db.query(
          `SELECT id, title, counter, archived_at IS NOT NULL AS archived, archived_at, sync_groups
             FROM debug_items ORDER BY id`,
        );
        return rows.map((row) => {
          const item = ItemRow.parse(row);
          return {
            id: item.id,
            title: item.title,
            counter: item.counter,
            archived: item.archived,
            archivedAt: item.archived_at?.toISOString() ?? null,
            syncGroups: item.sync_groups,
          };
        });
      },
      issues: async () => {
        const { rows } = await db.query(
          `SELECT i.id, i.team_id, i.number, i.title, i.status_id, i.priority, i.label_ids,
                  i.sort_order, i.sync_groups,
                  (SELECT min(l.sync_id)::text FROM sync_log l
                    WHERE l.model = 'Issue' AND l.model_id = i.id AND l.action = 'I') AS inserted_at
             FROM issues i ORDER BY i.id`,
        );
        return rows.map((row) => {
          const issue = IssueDbRow.parse(row);
          return {
            id: issue.id,
            teamId: issue.team_id,
            number: issue.number,
            title: issue.title,
            statusId: issue.status_id,
            priority: issue.priority,
            labelIds: issue.label_ids,
            sortOrder: issue.sort_order,
            syncGroups: issue.sync_groups,
            insertedAt: issue.inserted_at === null ? null : Number(issue.inserted_at),
          };
        });
      },
      drafts: async () => {
        const { rows } = await db.query(
          `SELECT id, user_id, kind, team_id, issue_id, data, sync_groups FROM drafts ORDER BY id`,
        );
        return rows.map((row) => {
          const draft = DraftDbRow.parse(row);
          return {
            id: draft.id,
            userId: draft.user_id,
            kind: draft.kind,
            teamId: draft.team_id,
            issueId: draft.issue_id,
            data: draft.data,
            syncGroups: draft.sync_groups,
          };
        });
      },
      comments: async () => {
        const { rows } = await db.query(
          `SELECT id, issue_id, team_id, parent_comment_id, user_id, actor_kind, body, version,
                  edited_at, deleted_at, resolved_at, resolved_by_id, sync_groups
             FROM comments ORDER BY id`,
        );
        return rows.map((row) => {
          const c = CommentDbRow.parse(row);
          return {
            id: c.id,
            issueId: c.issue_id,
            teamId: c.team_id,
            parentCommentId: c.parent_comment_id,
            userId: c.user_id,
            actorKind: c.actor_kind,
            body: c.body,
            version: c.version,
            editedAt: c.edited_at,
            deletedAt: c.deleted_at,
            resolvedAt: c.resolved_at,
            resolvedById: c.resolved_by_id,
            syncGroups: c.sync_groups,
          };
        });
      },
      views: async () => {
        const { rows } = await db.query<{
          id: string;
          name: string;
          scope: string;
          team_id: string | null;
          owner_id: string;
          sync_groups: string[];
        }>(`SELECT id, name, scope, team_id, owner_id, sync_groups FROM custom_views ORDER BY id`);
        return rows.map((row) => ({
          id: row.id,
          name: row.name,
          scope: row.scope,
          teamId: row.team_id,
          ownerId: row.owner_id,
          syncGroups: row.sync_groups,
        }));
      },
      viewPreferences: async () => {
        const { rows } = await db.query<{
          id: string;
          user_id: string;
          target: string;
          team_id: string | null;
          view_id: string | null;
          label_id: string | null;
          tab: string | null;
          sync_groups: string[];
        }>(
          `SELECT id, user_id, target, team_id, view_id, label_id, tab, sync_groups FROM view_preferences ORDER BY id`,
        );
        return rows.map((row) => ({
          id: row.id,
          userId: row.user_id,
          target: row.target,
          teamId: row.team_id,
          viewId: row.view_id,
          labelId: row.label_id,
          tab: row.tab,
          syncGroups: row.sync_groups,
        }));
      },
      seedViewPreferences: async () => {
        const { rows } = await db.query<{ id: string }>(`SELECT id FROM teams WHERE key = 'SIM'`);
        const teamId = rows[0]?.id;
        if (teamId === undefined) throw new Error('The setup team SIM is missing.');
        await transactionRunner(db)(async (client) => {
          const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
          const none = { teamId: null, viewId: null, labelId: null, tab: null };
          for (const user of users) {
            const own = { id: uuidv7(), userId: user.id, display: DEFAULT_VIEW_STATE, ...none };
            await repo.insert('ViewPreference', {
              ...own,
              target: 'team',
              teamId,
              tab: 'all',
            });
            await repo.insert('ViewPreference', {
              ...own,
              id: uuidv7(),
              target: 'view',
              viewId: uuidv7(),
            });
            await repo.insert('ViewPreference', {
              ...own,
              id: uuidv7(),
              target: 'myIssues',
              tab: 'assigned',
            });
          }
          await repo.flush({});
        });
      },
      seedViews: async () => {
        const owner = users[0];
        if (owner === undefined) throw new Error('The test server has no users.');
        const { rows } = await db.query<{ id: string }>(`SELECT id FROM teams WHERE key = 'SIM'`);
        const teamId = rows[0]?.id;
        if (teamId === undefined) throw new Error('The setup team SIM is missing.');
        await transactionRunner(db)(async (client) => {
          const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
          const put = (
            name: string,
            scope: 'workspace' | 'team' | 'personal',
            ownerId: string,
            team: string | null,
          ) =>
            repo.insert('CustomView', {
              id: uuidv7(),
              name,
              model: 'issue' as const,
              description: '',
              icon: null,
              color: null,
              scope,
              teamId: team,
              ownerId,
              creatorId: ownerId,
              filters: { and: [] },
              display: DEFAULT_VIEW_STATE,
              syncGroups: [],
            });
          await put('Everyone', 'workspace', owner.id, null);
          await put('SIM board', 'team', owner.id, teamId);
          for (const [n, user] of users.entries())
            await put(`Mine ${n}`, 'personal', user.id, null);
          await repo.flush({});
        });
      },
      reactionCount: async () => {
        const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM reactions');
        return rows[0]?.n ?? 0;
      },
      reactions: async () => {
        const { rows } = await db.query(
          `SELECT id, issue_id, team_id, comment_id, user_id, emoji, created_at, sync_groups
             FROM reactions ORDER BY id`,
        );
        return rows.map((row) => {
          const r = ReactionDbRow.parse(row);
          return {
            id: r.id,
            issueId: r.issue_id,
            teamId: r.team_id,
            commentId: r.comment_id,
            userId: r.user_id,
            emoji: r.emoji,
            createdAt: r.created_at,
            syncGroups: r.sync_groups,
          };
        });
      },
      attachments: async () => {
        // `size` is bigint (§4.2), which pg returns as a string; the suite's files are small.
        const { rows } = await db.query(
          `SELECT a.id, a.issue_id, a.team_id, a.kind, a.title, a.url, a.file_id, a.file_name,
                  a.mime_type, a.size::int AS size, a.image_width, a.image_height,
                  a.preview_file_id, a.creator_id, a.created_at, a.updated_at, a.sync_groups,
                  f.issue_id AS file_issue_id
             FROM attachments a LEFT JOIN files f ON f.id = a.file_id
            ORDER BY a.id`,
        );
        return rows.map((row) => {
          const a = AttachmentDbRow.parse(row);
          return {
            id: a.id,
            issueId: a.issue_id,
            teamId: a.team_id,
            kind: a.kind,
            title: a.title,
            url: a.url,
            fileId: a.file_id,
            fileName: a.file_name,
            mimeType: a.mime_type,
            size: a.size,
            imageWidth: a.image_width,
            imageHeight: a.image_height,
            previewFileId: a.preview_file_id,
            creatorId: a.creator_id,
            createdAt: a.created_at,
            updatedAt: a.updated_at,
            syncGroups: a.sync_groups,
            fileIssueId: a.file_issue_id,
          };
        });
      },
      seedUploads: async (count) => {
        const byUser: Record<string, TestUpload[]> = {};
        for (const user of users) {
          const uploads: TestUpload[] = [];
          for (let n = 1; n <= count; n += 1) {
            const upload = {
              id: uuidv7(),
              name: `screen-${n}.png`,
              mimeType: 'image/png',
              size: 4096 * n,
              width: 640,
              height: 480,
            };
            await db.query(
              `INSERT INTO files (id, storage_key, purpose, name, mime_type, size, uploader_id,
                                  width, height)
               VALUES ($1, $2, 'attachment', $3, $4, $5, $6, $7, $8)`,
              [
                upload.id,
                `sha256/00/${upload.id}`,
                upload.name,
                upload.mimeType,
                upload.size,
                user.id,
                upload.width,
                upload.height,
              ],
            );
            uploads.push(upload);
          }
          byUser[user.id] = uploads;
        }
        return byUser;
      },
      previewAttachment: async (attachmentId) => {
        const { rows } = await db.query<{ file_id: string; uploader_id: string }>(
          `SELECT a.file_id, f.uploader_id
             FROM attachments a JOIN files f ON f.id = a.file_id
            WHERE a.id = $1`,
          [attachmentId],
        );
        const source = rows[0];
        if (source === undefined) return false;
        const previewId = uuidv7();
        await db.query(
          `INSERT INTO files (id, storage_key, purpose, name, mime_type, size, uploader_id,
                              width, height, preview_of)
           VALUES ($1, $2, 'preview', 'preview.webp', 'image/webp', 512, $3, 320, 240, $4)`,
          [previewId, `sha256/00/${previewId}`, source.uploader_id, source.file_id],
        );
        const result = await systemExecutor().execute(
          'attachment.setPreview',
          { attachment: attachmentId, previewFile: previewId },
          systemActor(),
        );
        return result.ok;
      },
      issueContents: async () => {
        const { rows } = await db.query(
          `SELECT id, issue_id, team_id, description, version, sync_groups
             FROM issue_content ORDER BY id`,
        );
        return rows.map((row) => {
          const c = IssueContentDbRow.parse(row);
          return {
            id: c.id,
            issueId: c.issue_id,
            teamId: c.team_id,
            description: c.description,
            version: c.version,
            syncGroups: c.sync_groups,
          };
        });
      },
      issueHistories: async () => {
        const { rows } = await db.query(
          `SELECT id, issue_id, team_id, actor_kind, actor_id, api_key_id, kind, changes,
                  sync_groups
             FROM issue_history ORDER BY id`,
        );
        return rows.map((row) => {
          const h = IssueHistoryDbRow.parse(row);
          return {
            id: h.id,
            issueId: h.issue_id,
            teamId: h.team_id,
            actorKind: h.actor_kind,
            actorId: h.actor_id,
            apiKeyId: h.api_key_id,
            kind: h.kind,
            changes: h.changes,
            syncGroups: h.sync_groups,
          };
        });
      },
      issueLifecycles: async () => {
        const { rows } = await db.query(
          `SELECT id,
                  to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS archived_at,
                  to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS deleted_at
             FROM issues ORDER BY id`,
        );
        return rows.map((row) => {
          const issue = IssueLifecycleDbRow.parse(row);
          return { id: issue.id, archivedAt: issue.archived_at, deletedAt: issue.deleted_at };
        });
      },
      autoArchive: async (issueId) => {
        const { rows } = await db.query<{ closed: boolean; status_id: string | null }>(
          `SELECT s.category IN ('completed', 'canceled', 'duplicate') AS closed,
                  (SELECT c.id FROM workflow_statuses c
                    WHERE c.team_id = i.team_id AND c.category = 'completed'
                    ORDER BY c.position COLLATE "C", c.id LIMIT 1) AS status_id
             FROM issues i JOIN workflow_statuses s ON s.id = i.status_id
            WHERE i.id = $1 AND i.archived_at IS NULL AND i.deleted_at IS NULL`,
          [issueId],
        );
        const issue = rows[0];
        const user = users[0];
        if (issue === undefined || user === undefined) return false;
        // Closing is a logged `issue.update`, as a person would do it: every replica learns it.
        if (!issue.closed && issue.status_id !== null) {
          await runOp(user, 'issue.update', { issue: issueId, status: issue.status_id });
        }
        // Due is the executor's clock 13 months ahead (the default period is 6), so no unlogged
        // write is needed. The operation re-checks under the lock: an edit that reopened the
        // issue meanwhile makes it CONFLICT, and nothing is archived.
        const result = await dueExecutor().execute(
          'issue.autoArchive',
          { issue: issueId },
          systemActor(),
        );
        return result.ok;
      },
      events: async (type) => {
        const { rows } = await db.query(
          'SELECT type, data FROM event_outbox WHERE type = $1 ORDER BY id',
          [type],
        );
        return rows.map((row) => OutboxEventDbRow.parse(row));
      },
      workflow: async () => {
        const teams = await db.query('SELECT id, key, default_status_id FROM teams ORDER BY id');
        const statuses = await db.query(
          'SELECT id, team_id, name, category FROM workflow_statuses ORDER BY id',
        );
        const labels = await db.query('SELECT id, team_id, name FROM labels ORDER BY id');
        return {
          teams: teams.rows.map((row) => {
            const team = WorkflowTeamRow.parse(row);
            return { id: team.id, key: team.key, defaultStatusId: team.default_status_id };
          }),
          statuses: statuses.rows.map((row) => {
            const status = WorkflowStatusRow.parse(row);
            return {
              id: status.id,
              teamId: status.team_id,
              name: status.name,
              category: status.category,
            };
          }),
          labels: labels.rows.map((row) => {
            const label = WorkflowLabelRow.parse(row);
            return { id: label.id, teamId: label.team_id, name: label.name };
          }),
        };
      },
      compactLog: async () => {
        // Every row older than year 9999: all but the newest (`pruneSyncLog` keeps it).
        await pruneSyncLog(
          drizzle({ client: db, casing: 'snake_case' }),
          new Date('9999-12-31T00:00:00Z'),
        );
      },
      restart: async () => {
        await shutdown();
        await start();
      },
      stop: async () => {
        if (stopped) return;
        stopped = true;
        try {
          await shutdown();
        } finally {
          await db.end();
          await rm(dataDir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await shutdown().catch(() => undefined);
    await db.end().catch(() => undefined);
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

const LogLine = z.object({
  msg: z.string().optional(),
  err: z.object({ message: z.string().optional() }).optional(),
});

/**
 * A logger for `startTestServer` that calls `onError` with each line logged at
 * error level or above, as "message: error message". It is the server's own
 * logger (`createLogger`), redaction included; warnings and below are dropped.
 */
export function errorLogger(onError: (summary: string) => void): Logger {
  return createLogger(
    { logLevel: 'error' },
    {
      write: (line: string) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          onError(line.trim());
          return;
        }
        const entry = LogLine.safeParse(parsed);
        if (!entry.success) {
          onError(line.trim());
          return;
        }
        const { msg = '(no message)', err } = entry.data;
        onError(err?.message === undefined ? msg : `${msg}: ${err.message}`);
      },
    },
  );
}

/** A role-`web` server: the hub and HTTP, no job worker and no SMTP. */
function testServerConfig(databaseUrl: string, setupToken: string, dataDir: string): Config {
  // `loadConfig` validates a plain object here; it reads `process.env` only by default.
  const config = loadConfig({
    SURFACE_URL: 'http://127.0.0.1',
    SESSION_SECRET: randomBytes(32).toString('hex'),
    DATABASE_URL: databaseUrl,
    SURFACE_SETUP_TOKEN: setupToken,
    SURFACE_ROLE: 'web',
    LOG_LEVEL: 'silent',
    METRICS_ENABLED: 'false',
    TRUST_PROXY: 'false',
    HOST: '127.0.0.1',
    // Debug operations run outside production only (SPEC-003 §6 step 2).
    NODE_ENV: 'test',
  });
  // Port 0 (any free port) is outside `PORT`'s range check, so it is set after validation.
  // DATA_DIR must exist and be writable (SPEC-004 E5).
  return { ...config, port: 0, webDir: '/nonexistent-web-dir', dataDir };
}

/**
 * First-run setup (the Admin, the workspace and its first team), then the other users as
 * members of that team, written through the repo layer (rule 2), then a session for each.
 */
async function signIn(
  db: pg.Pool,
  config: Config,
  token: string,
  count: number,
): Promise<TestUser[]> {
  const admin = setupInputSchema.parse({
    token,
    workspace: { name: 'Sync simulation' },
    admin: {
      name: 'Sim Admin',
      email: 'sim-0@example.com',
      password: randomBytes(16).toString('hex'),
    },
    team: { name: 'Simulation', key: 'SIM' },
  });
  const outcome = await pgSetupStore(db).complete(admin, { userAgent: 'sync-sim', ip: undefined });
  if (!outcome.ok) {
    throw new Error(
      outcome.reason === 'complete'
        ? 'This database is already set up. Pass a fresh one, such as createTestDatabase().'
        : 'First-run setup refused the configured setup token.',
    );
  }

  const { rows } = await db.query<{ user_id: string; team_id: string }>(
    `SELECT m.user_id, m.team_id FROM team_memberships m JOIN users u ON u.id = m.user_id
      WHERE u.email = $1`,
    [admin.admin.email],
  );
  const first = rows[0];
  if (first === undefined) throw new Error('First-run setup left the Admin without a team.');
  const people = [{ id: first.user_id, email: admin.admin.email }];
  for (let n = 1; n < count; n += 1) people.push({ id: uuidv7(), email: `sim-${n}@example.com` });

  await transactionRunner(db)(async (client) => {
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const person of people.slice(1)) {
      await repo.insert('User', {
        id: person.id,
        email: person.email,
        name: person.email,
        displayName: person.email.split('@')[0] ?? person.email,
        syncGroups: [],
      });
      await repo.insert('UserPreferences', { id: person.id, syncGroups: [] });
      await repo.insert('TeamMembership', {
        id: uuidv7(),
        teamId: first.team_id,
        userId: person.id,
        syncGroups: [],
      });
    }
    await repo.flush({});
  });

  // The Admin keeps the session setup created; the others sign in here.
  const store = pgAuthStore(db);
  const users: TestUser[] = [];
  for (const [n, person] of people.entries()) {
    const session =
      n === 0
        ? outcome.session
        : await store.createSession({
            userId: person.id,
            userAgent: 'sync-sim',
            ip: undefined,
            now: new Date(),
          });
    const csrf = csrfToken(config.sessionSecret, session.id);
    users.push({
      id: person.id,
      email: person.email,
      cookie: `${SESSION_COOKIE}=${session.token}; ${CSRF_COOKIE}=${csrf}`,
      csrfToken: csrf,
    });
  }
  return users;
}
