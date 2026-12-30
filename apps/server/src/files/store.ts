/**
 * The `files` rows (server-only, ADR-0014, ADR-0021; PLAN-001 S6, PLAN-014 S1). Uploading writes
 * one, through the byte protocol (`bytes.ts`, the only module that inserts or deletes rows);
 * nothing synced changes until an operation names the file (`user.updateProfile`,
 * `workspace.update`, `attachment.createFile`).
 *
 * Every read of a file goes through `visibleFile` (SPEC-014 §4.2): `GET /files/:id`, `HEAD`, the
 * `If-None-Match` path and the `FileRef` resolver. Its SQL is built by one function,
 * `visibleFileQuery`, so a later branch is added there and never as a second predicate.
 */
import { keyTeamLimit, visibleGroups, type Actor } from '@surface/domain';
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { PoolClient } from 'pg';
import { LOCK_CLASSES } from '../db/locks.js';
import type { Queryable } from '../db/pool.js';
import { FILE_PURPOSES, type FilePurpose } from '../db/schema/index.js';
import type { BlobStore } from './blob-store.js';
import { withinKeyTeams } from '../executor/document-scope.js';
import { insertUpload, pgFileTx, unownedFile, type FileOwner, type NewFile } from './bytes.js';
import { overCaps, type UnclaimedUsage } from './limits.js';

export type { NewFile } from './bytes.js';

export interface VisibleFile {
  readonly id: string;
  readonly purpose: FilePurpose;
  /** Seeing a file is not owning it: setting an avatar or logo takes only your own upload. */
  readonly uploaderId: string;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly size: number;
  /** The cleaned upload name (SPEC-014 §4.8), for the download's `Content-Disposition`. */
  readonly name: string;
}

/**
 * Who reads a file. `groups` is every group the reader may see (SPEC-011 §5.7), never a socket's
 * subscriptions; `keyTeamIds` is an API key's team limit after narrowing (permissions §3.5), or
 * null when the reader isn't narrowed.
 */
export interface FileReader {
  readonly userId: string;
  readonly groups: readonly string[];
  readonly keyTeamIds: readonly string[] | null;
}

/** The reader an actor is, or undefined for an actor without a user (it reads no file). */
export function fileReaderOf(
  actor: Pick<Actor, 'userId' | 'groups' | 'publicTeams' | 'apiKey'>,
): FileReader | undefined {
  if (actor.userId === undefined) return undefined;
  return { userId: actor.userId, groups: visibleGroups(actor), keyTeamIds: keyTeamLimit(actor) };
}

/**
 * The SPEC-014 §4.2 predicate as one statement. `s` is the file whose owner decides: `f` itself,
 * or its source when `f` is a preview.
 *
 * Three branches: the M0 avatar/logo rule, the unclaimed upload (its uploader's alone), and the
 * owning issue's visibility (PLAN-014 S4a): a claimed `attachment` or `inline` file, and a preview
 * of one, is visible to whoever sees its issue, in every lifecycle state.
 */
export function visibleFileQuery(fileId: string, reader: FileReader): SQL {
  return sql`SELECT f.id, f.purpose, f.uploader_id AS "uploaderId", f.storage_key AS "storageKey",
                    f.mime_type AS "mimeType", f.size, f.name
               FROM files f
               JOIN files s ON s.id = coalesce(f.preview_of, f.id)
              WHERE f.id = ${fileId}
                AND (${sql.join([...fileVisibilityBranches(reader)], sql` OR `)})`;
}

/** The OR-ed branches of `visibleFileQuery`, over `f` (the file) and `s` (its source). */
export function fileVisibilityBranches(reader: FileReader): readonly SQL[] {
  const branches: SQL[] = [
    // M0 rule, unchanged: avatars and the logo are workspace-wide once a user or the workspace
    // names them (those rows sync to everyone), and their uploader's until then.
    sql`(s.purpose IN ('avatar', 'logo')
         AND (s.uploader_id = ${reader.userId}
              OR EXISTS (SELECT 1 FROM users u WHERE u.avatar_file_id = s.id)
              OR EXISTS (SELECT 1 FROM workspace w WHERE w.logo_file_id = s.id)))`,
  ];
  // An unclaimed upload is its uploader's alone, and belongs to no team, so a key limited to
  // some teams never reads one (the matrix's key column). Previews are only made after claiming:
  // one of an unclaimed file is visible to nobody.
  if (reader.keyTeamIds === null) {
    branches.push(
      sql`(f.preview_of IS NULL
           AND s.purpose IN ('attachment', 'inline')
           AND ${unownedFile('s.')}
           AND s.uploader_id = ${reader.userId})`,
    );
  }
  // An owned file is its issue's: visible to whoever sees the issue (archived and deleted
  // included), never through being its uploader (D6, E16), and to nobody once detached (E8).
  branches.push(ownedFileSeenBy(reader));
  return branches;
}

/**
 * The owned-file branch of §4.2 over `s`: a claimed `attachment` or `inline` file, not detached,
 * whose issue, document or project `reader` sees (and so `f`, `s` itself or a preview of it).
 */
function ownedFileSeenBy(reader: FileReader): SQL {
  return sql`(s.purpose IN ('attachment', 'inline')
         AND s.detached_at IS NULL
         AND ((s.issue_id IS NOT NULL AND ${ownerIssueSeenBy(reader, sql`s.issue_id`)})
           OR (s.document_id IS NOT NULL AND ${ownerDocumentSeenBy(reader)})
           OR (s.project_id IS NOT NULL AND ${ownerProjectSeenBy(reader)})))`;
}

/**
 * `EXISTS` the document that owns `s`, seen by `reader` (SPEC-043 §4.2): by its sync groups,
 * deleted or not, and by §5.3's key narrowing.
 */
function ownerDocumentSeenBy(reader: FileReader): SQL {
  const narrowed = withinKeyTeams(sql`d.team_id`, sql`d.project_id`, reader.keyTeamIds);
  return sql`EXISTS (SELECT 1 FROM documents d
                      WHERE d.id = s.document_id
                        AND d.sync_groups && ${sql.param([...reader.groups])}::text[]${
                          narrowed === undefined ? sql`` : sql` AND ${narrowed}`
                        })`;
}

/** `EXISTS` the project whose overview owns `s`, seen by `reader`; a key reaches it by a team. */
function ownerProjectSeenBy(reader: FileReader): SQL {
  const keyTeams =
    reader.keyTeamIds === null
      ? sql``
      : sql` AND EXISTS (SELECT 1 FROM project_teams pt
                          WHERE pt.project_id = p.id
                            AND pt.team_id = ANY(${sql.param([...reader.keyTeamIds])}::uuid[]))`;
  return sql`EXISTS (SELECT 1 FROM projects p
                      WHERE p.id = s.project_id
                        AND p.sync_groups && ${sql.param([...reader.groups])}::text[]${keyTeams})`;
}

const dialect = new PgDialect();

/**
 * `EXISTS` an issue `issueId` names that `reader` sees: its sync groups meet the reader's (every
 * lifecycle state), and a key limited to some teams sees only those teams' issues, public ones
 * included (SPEC-011 §5.6).
 */
function ownerIssueSeenBy(reader: FileReader, issueId: SQL): SQL {
  const keyTeams =
    reader.keyTeamIds === null
      ? sql``
      : sql` AND i.team_id = ANY(${sql.param([...reader.keyTeamIds])}::uuid[])`;
  return sql`EXISTS (SELECT 1 FROM issues i
                      WHERE i.id = ${issueId}
                        AND i.sync_groups && ${sql.param([...reader.groups])}::text[]${keyTeams})`;
}

/**
 * The undo of a removal (SPEC-014 §3.5, D28): a detached `attachment` file of an issue `reader`
 * sees. Nobody can read it (§4.2: detached is `404` for everyone), but `attachment.createFile`
 * may name it again within 24 hours, so the `FileRef` resolver accepts it too. Only the resolver
 * calls this; downloads never do.
 */
export function reattachableFileQuery(fileId: string, reader: FileReader): SQL {
  return sql`SELECT f.id, f.purpose, f.uploader_id AS "uploaderId"
               FROM files f
              WHERE f.id = ${fileId}
                AND f.purpose = 'attachment'
                AND f.issue_id IS NOT NULL
                AND f.detached_at IS NOT NULL
                AND ${ownerIssueSeenBy(reader, sql`f.issue_id`)}`;
}

/** A detached attachment file `reader` may re-attach, else undefined (`reattachableFileQuery`). */
export async function reattachableFile(
  db: Pick<Queryable, 'query'>,
  fileId: string,
  reader: FileReader,
): Promise<Pick<VisibleFile, 'id' | 'purpose' | 'uploaderId'> | undefined> {
  const query = dialect.sqlToQuery(reattachableFileQuery(fileId, reader));
  const { rows } = await db.query<{ id: string; purpose: FilePurpose; uploaderId: string }>(
    query.sql,
    query.params,
  );
  return rows[0];
}

/** A file a saved document references, with what `claimInlineFiles` decides by (SPEC-014 §4.3). */
export interface DocumentFile {
  readonly id: string;
  readonly purpose: FilePurpose;
  readonly issueId: string | null;
  readonly documentId: string | null;
  readonly projectId: string | null;
  readonly uploaderId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
  /**
   * Whether the reader may copy it into its own document: §4.2's owned branch only (a claimed,
   * attached file, or a preview of one, whose owner the reader sees after key narrowing). Never
   * an unclaimed upload, an avatar or a logo, even one the reader may download (§4.3's table).
   */
  readonly copyable: boolean;
}

/** The rows of `ids` that exist, each with `copyable` for `reader` (§4.3); one statement. */
export function documentFilesQuery(ids: readonly string[], reader: FileReader): SQL {
  return sql`SELECT f.id, f.purpose, f.issue_id AS "issueId", f.document_id AS "documentId",
                    f.project_id AS "projectId", f.uploader_id AS "uploaderId",
                    f.name, f.mime_type AS "mimeType", f.size, f.width, f.height,
                    ${ownedFileSeenBy(reader)} AS copyable
               FROM files f
               JOIN files s ON s.id = coalesce(f.preview_of, f.id)
              WHERE f.id = ANY(${sql.param([...ids])}::uuid[])
              ORDER BY f.id`;
}

const DocumentFileRow = z.object({
  id: z.string(),
  purpose: z.enum(FILE_PURPOSES),
  issueId: z.string().nullable(),
  documentId: z.string().nullable(),
  projectId: z.string().nullable(),
  uploaderId: z.string(),
  name: z.string(),
  mimeType: z.string(),
  // `bigint`: node-postgres reads it as a string.
  size: z.union([z.string(), z.number()]).transform(Number),
  width: z.number().nullable(),
  height: z.number().nullable(),
  copyable: z.boolean(),
});

/** `documentFilesQuery` on the operation's transaction. */
export async function documentFiles(
  tx: Pick<NodePgDatabase, 'execute'>,
  ids: readonly string[],
  reader: FileReader,
): Promise<DocumentFile[]> {
  if (ids.length === 0) return [];
  const { rows } = await tx.execute(documentFilesQuery(ids, reader));
  return rows.map((row) => DocumentFileRow.parse(row));
}

/**
 * For each of `sourceIds` (files the reader may copy, never anything else: this answers about
 * copyable files only, so it tells nothing about the rest), the oldest `inline` row `owner`
 * already has on the same bytes, name and type: the copy an earlier save of the same document
 * made. One statement.
 */
export function ownerCopiesQuery(owner: FileOwner, sourceIds: readonly string[]): SQL {
  const column = {
    issue: sql`c.issue_id`,
    document: sql`c.document_id`,
    project: sql`c.project_id`,
  }[owner.kind];
  return sql`SELECT DISTINCT ON (s.id) s.id AS "sourceId", c.id AS "copyId"
               FROM files s
               JOIN files c ON c.storage_key = s.storage_key AND c.name = s.name
                           AND c.mime_type = s.mime_type
              WHERE s.id = ANY(${sql.param([...sourceIds])}::uuid[])
                AND ${column} = ${owner.id} AND c.purpose = 'inline' AND c.id <> s.id
              ORDER BY s.id, c.id`;
}

const OwnerCopyRow = z.object({ sourceId: z.string(), copyId: z.string() });

/** `ownerCopiesQuery` on the operation's transaction: source id → the owner's copy. */
export async function ownerCopies(
  tx: Pick<NodePgDatabase, 'execute'>,
  owner: FileOwner,
  sourceIds: readonly string[],
): Promise<Map<string, string>> {
  if (sourceIds.length === 0) return new Map();
  const { rows } = await tx.execute(ownerCopiesQuery(owner, sourceIds));
  return new Map(
    rows.map((row) => {
      const { sourceId, copyId } = OwnerCopyRow.parse(row);
      return [sourceId, copyId];
    }),
  );
}

interface VisibleRow {
  id: string;
  purpose: FilePurpose;
  uploaderId: string;
  storageKey: string;
  mimeType: string;
  /** `bigint`: node-postgres reads it as a string. */
  size: string | number;
  name: string;
}

/** The file if `reader` may see it, else undefined (shown as not found, permissions §5). */
export async function visibleFile(
  db: Pick<Queryable, 'query'>,
  fileId: string,
  reader: FileReader,
): Promise<VisibleFile | undefined> {
  const query = dialect.sqlToQuery(visibleFileQuery(fileId, reader));
  const { rows } = await db.query<VisibleRow>(query.sql, query.params);
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    id: row.id,
    purpose: row.purpose,
    uploaderId: row.uploaderId,
    storageKey: row.storageKey,
    mimeType: row.mimeType,
    size: Number(row.size),
    name: row.name,
  };
}

/**
 * The SPEC-014 §4.6 per-user caps: how many `attachment` and `inline` uploads of `userId` are
 * unclaimed, and their bytes. Served by `files_unclaimed_uploader_idx`.
 */
export function unclaimedUsageQuery(userId: string): SQL {
  return sql`SELECT count(*) AS files, coalesce(sum(size), 0) AS bytes
               FROM files
              WHERE uploader_id = ${userId}
                AND ${unownedFile()}
                AND purpose IN ('attachment', 'inline')`;
}

export async function unclaimedUsage(
  db: Pick<Queryable, 'query'>,
  userId: string,
): Promise<UnclaimedUsage> {
  const query = dialect.sqlToQuery(unclaimedUsageQuery(userId));
  // `count` and `sum` of a `bigint` arrive as strings.
  const { rows } = await db.query<{ files: string | number; bytes: string | number }>(
    query.sql,
    query.params,
  );
  const row = rows[0];
  return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
}

/**
 * Whether one more upload of `incoming` bytes fits the uploader's caps, decided inside the insert's
 * transaction under a per-uploader transaction lock (review M2). Parallel uploads all pass the
 * check made before reading; here each waits for the one before to commit, so its row is counted.
 */
export async function reserveUpload(
  db: Pick<Queryable, 'query'>,
  userId: string,
  incoming: number,
): Promise<boolean> {
  await db.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [
    LOCK_CLASSES.uploadCaps,
    userId,
  ]);
  return !overCaps(await unclaimedUsage(db, userId), incoming);
}

export interface FileStore {
  /**
   * `insertUpload` (`bytes.ts`): the key lock, the rename, then the row (SPEC-014 §4.5). On a
   * client inside a transaction: a transaction lock taken on the pool protects nothing.
   */
  insertUpload(
    client: PoolClient,
    blobs: Pick<BlobStore, 'commit'>,
    temp: { readonly tempPath: string; readonly key: string },
    file: Omit<NewFile, 'storageKey'>,
  ): Promise<void>;
  /** `visibleFile`; an interface so route tests keep a fake. */
  visibleFile(
    client: Queryable,
    fileId: string,
    reader: FileReader,
  ): Promise<VisibleFile | undefined>;
  /** `unclaimedUsage`: the uploader's unclaimed files for the per-user caps. */
  unclaimedUsage(client: Queryable, userId: string): Promise<UnclaimedUsage>;
  /** `reserveUpload`: the caps again, under the uploader's lock, in the insert's transaction. */
  reserveUpload(client: Queryable, userId: string, incoming: number): Promise<boolean>;
}

export const PG_FILE_STORE: FileStore = {
  insertUpload: (client, blobs, temp, file) => insertUpload(pgFileTx(client), blobs, temp, file),
  visibleFile,
  unclaimedUsage,
  reserveUpload,
};

/** What `/metrics` reports about stored files (SPEC-014 §10). */
export interface FileStorageStats {
  /** Bytes on the uploads volume: each key counted once, however many rows share it. */
  readonly storedBytes: number;
  /** Keys in `blob_release` waiting for the drain. */
  readonly releaseBacklog: number;
}

export async function fileStorageStats(db: Pick<Queryable, 'query'>): Promise<FileStorageStats> {
  const { rows } = await db.query<{ stored: string | number; backlog: string | number }>(
    `SELECT (SELECT coalesce(sum(size), 0)
               FROM (SELECT DISTINCT ON (storage_key) size FROM files ORDER BY storage_key) k)
              AS stored,
            (SELECT count(*) FROM blob_release) AS backlog`,
  );
  const row = rows[0];
  return { storedBytes: Number(row?.stored ?? 0), releaseBacklog: Number(row?.backlog ?? 0) };
}
