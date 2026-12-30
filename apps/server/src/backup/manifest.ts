/** What a backup file holds (SPEC-072 §4.3): its manifest and the only entry names allowed. */
import { z } from 'zod';
import { isBlobKey } from '../files/blob-store.js';

export const MANIFEST_NAME = 'manifest.json';
export const DUMP_NAME = 'database.dump';
const UPLOADS_PREFIX = 'uploads/';

export const MAX_MANIFEST_BYTES = 1024 ** 2;
export const MAX_DUMP_BYTES = 1024 ** 4;
/** The largest `UPLOAD_MAX_MB` allows. */
export const MAX_UPLOAD_BYTES = 10_240 * 1024 ** 2;

const count = z.number().int().nonnegative();
/** How many left-out files a manifest names. */
export const MAX_SKIPPED_KEYS = 100;

/**
 * Fields this version doesn't know are ignored: a later release may add some without changing
 * `format`, and its backups must still restore here. `format` changes only when an older Surface
 * could no longer restore the file correctly.
 */
export const manifestSchema = z.object({
  format: z.literal(1),
  createdAt: z.iso.datetime(),
  version: z.string().regex(/^[0-9A-Za-z.+-]{1,64}$/),
  /** Tags of the migrations applied to the dumped database. */
  migrations: z.array(z.string().regex(/^[0-9a-z_]{1,128}$/)).max(10_000),
  /** The dumped server's major version. */
  postgres: z.number().int().positive(),
  /** The database's size on disk, for restore's free-space check. */
  databaseBytes: count,
  /** The last sync id in the dump. */
  syncPosition: count,
  /** Tells one installation's backups from another's; null before setup. */
  workspaceId: z.uuid().nullable(),
  /** Uploads the database lists that are missing or damaged, so not in the file. */
  skipped: count,
  /** Their storage keys (content hashes, no names), the first `MAX_SKIPPED_KEYS`. */
  skippedKeys: z.array(z.string().refine(isBlobKey)),
  dump: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: count }),
  uploads: z.object({ count, bytes: count }),
});

export type Manifest = z.infer<typeof manifestSchema>;

export const uploadEntryName = (storageKey: string) => `${UPLOADS_PREFIX}${storageKey}`;

/** The storage key of an upload entry, or undefined if the name is not exactly one. */
export function uploadKey(name: string): string | undefined {
  if (!name.startsWith(UPLOADS_PREFIX)) return undefined;
  const key = name.slice(UPLOADS_PREFIX.length);
  return isBlobKey(key) ? key : undefined;
}
