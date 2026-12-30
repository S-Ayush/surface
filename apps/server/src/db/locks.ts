/**
 * Postgres advisory-lock keys. Every key lives here so two features can never
 * collide by picking the same number. Keys are 64-bit: "SURF" in the high 32 bits,
 * then a feature number.
 */
const NAMESPACE = 0x5355_5246n; // "SURF"

function key(feature: number): string {
  return ((NAMESPACE << 32n) | BigInt(feature)).toString();
}

export const LOCKS = {
  /** Serialises schema migrations across replicas (SPEC-004 E2). */
  migrations: key(1),
  /** Allocates commit-ordered sync ids (SPEC-002, PLAN-002 S2). */
  sync: key(2),
  /**
   * The manual order of issues (SPEC-020 §4.3 item 3, SPEC-011 §4.8): first in the lock order.
   * Taken shared (`pg_advisory_xact_lock_shared`) by `issue.create` and by a move, exclusive by a
   * re-space, always until the transaction ends.
   */
  issueOrder: key(3),
  /** One backup or restore at a time (SPEC-072 §4.4 step 1). */
  backup: key(4),
  /**
   * The uploads volume's deletes: `files-cleanup` and `files-sweep` hold it shared while they run,
   * a backup takes it exclusive, so no file listed in the dump is unlinked before it is copied
   * (SPEC-072 AC-10). Separate from `backup`, so a running file job is waited for, not mistaken
   * for another backup.
   */
  backupFiles: key(5),
  /** Serialises CREATE DATABASE in the integration-test harness. */
  testDatabases: key(100),
} as const;

/**
 * Classes for two-key locks, `pg_advisory_xact_lock(class, hashtext(name))`, for one lock per
 * name within a feature. Postgres keeps the two-key space apart from the 64-bit keys above, so
 * they never collide; each feature takes its own class.
 */
export const LOCK_CLASSES = {
  /** One sign-in key (`account:…`, `ip:…`) at a time (PLAN-001 S3, `auth/attempts.ts`). */
  authAttempts: 0x5355_0001,
  /** One upload's caps check and insert per uploader at a time (PLAN-014 S2, `files/store.ts`). */
  uploadCaps: 0x5355_0002,
  /**
   * One storage key's `files` rows and bytes at a time: every insert and delete of a row, the
   * `blob_release` drain and the sweep (SPEC-014 §4.5, PLAN-014 S3, `files/bytes.ts`).
   */
  fileBytes: 0x5355_0003,
  /** One team's cycle schedule at a time: the cycles job, settings and date edits (SPEC-032 §4.3). */
  cycleSchedule: 0x5355_0004,
  /** Parent changes, one at a time (SPEC-030 §4.1, INV-09). */
  issueTree: 0x5355_0005,
} as const;
