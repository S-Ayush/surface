/** Output and exit codes shared by the CLI commands. */
export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Said wherever a backup file is made, used or described (SPEC-072 §4.3). */
export const BACKUP_WARNING =
  'A backup holds everything, password hashes included. Its checksums find damage, not tampering: restore only files you trust.';

/** 0 = success, 1 = the command failed, 2 = it was called wrongly. */
export const EXIT = { ok: 0, failure: 1, usage: 2 } as const;
