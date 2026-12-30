// What the System page says about each part (SPEC-072 §7), without React: a state word for every
// section, the sentences under it, and what "Copy details" copies. No host name or address is
// ever part of the copy.
import { formatSize } from '../attachments/model.js';
import type { SystemStatus } from './system-api.js';

export const LEVELS = { ok: 'OK', warning: 'Warning', problem: 'Problem', off: 'Off' } as const;
export type Level = keyof typeof LEVELS;

export const LOAD_FAILED = "Couldn't load system status. Try again.";
export const OFF_THE_MACHINE = 'Backups are stored on this server. Copy them to another machine.';

type Backup = NonNullable<SystemStatus['backup']>;
type Email = NonNullable<SystemStatus['email']>;

/** Low enough that the next backup is at risk: it keeps 1 GB free (§4.4). */
const LOW_SPACE_BYTES = 1024 ** 3;

const later = (a: string | null | undefined, b: string | null | undefined) =>
  a != null && (b == null || Date.parse(a) > Date.parse(b));

/** The newest run failed: a later success makes an older failure history. */
export const backupFailed = (backup: Backup): boolean =>
  later(backup.lastFailure?.at, backup.lastSuccess?.at);

export const backupIncomplete = (backup: Backup): boolean => (backup.lastSuccess?.skipped ?? 0) > 0;

/** While this holds, Admins see a dot at System in the settings navigation. */
export const backupsNeedAttention = (backup: Backup | null | undefined): boolean =>
  backup != null && (backup.overdue || backupFailed(backup) || backupIncomplete(backup));

export type BackupState =
  'unknown' | 'running' | 'failed' | 'overdue' | 'incomplete' | 'off' | 'never' | 'ok';

export function backupState(backup: Backup | null): BackupState {
  if (backup === null) return 'unknown';
  // What is wrong stays said while the next run is going.
  if (backupFailed(backup)) return 'failed';
  if (backup.overdue) return 'overdue';
  if (backupIncomplete(backup)) return 'incomplete';
  if (backup.running) return 'running';
  if (backup.schedule === null) return 'off';
  if (backup.lastSuccess === null) return 'never';
  return 'ok';
}

const BACKUP_STATES: Record<BackupState, { level: Level; summary: string }> = {
  unknown: { level: 'problem', summary: "Couldn't read the backups." },
  running: { level: 'ok', summary: 'A backup is running.' },
  failed: { level: 'problem', summary: 'The last backup failed.' },
  overdue: { level: 'problem', summary: 'Overdue' },
  incomplete: { level: 'problem', summary: 'The last backup is incomplete.' },
  off: { level: 'off', summary: 'Automatic backups are off.' },
  never: { level: 'warning', summary: 'Never backed up' },
  ok: { level: 'ok', summary: 'Backups are up to date.' },
};

export const backupStatus = (backup: Backup | null) => BACKUP_STATES[backupState(backup)];

const FIXES: Record<string, string> = {
  NO_SPACE:
    'The disk was too full. Free up space (surface doctor lists backup files that are never deleted), then run: surface backup',
  POSTGRES_NEWER: 'PostgreSQL is newer than the backup tools of this version. Update Surface.',
  DUMP_FAILED: 'The database could not be dumped. Check the server log for "backup".',
  WRITE_FAILED: "The backups folder couldn't be written. Check its space and permissions.",
  ABORTED: 'It was stopped before it finished, often by a restart. Run: surface backup',
};

export const howToFix = (errorCode: string): string =>
  FIXES[errorCode] ?? 'Check the server log for "backup", then run: surface backup';

export const INCOMPLETE_FIX =
  'Some uploaded files are missing or damaged on disk. Run surface doctor to see which.';
export const OVERDUE_FIX = 'Check the server log for "backup", then run: surface backup';
export const OFF_FIX = 'Set BACKUP_SCHEDULE=02:00 and restart to back up every day.';

export function emailState(email: Email | null): { level: Level; summary: string } {
  if (email === null) return { level: 'problem', summary: "Couldn't read the email settings." };
  if (!email.configured) {
    return { level: 'off', summary: "Email isn't set up. Set SMTP_URL and restart." };
  }
  if (later(email.lastFailureAt, email.lastSuccessAt)) {
    return { level: 'problem', summary: 'The last email could not be sent.' };
  }
  return { level: 'ok', summary: 'Email is set up.' };
}

export function databaseState(database: SystemStatus['database']) {
  return database?.ok
    ? { level: 'ok' as const, summary: `PostgreSQL ${database.version}` }
    : { level: 'problem' as const, summary: "Couldn't read the database." };
}

export function storageState(storage: SystemStatus['storage']) {
  if (storage === null) {
    return { level: 'problem' as const, summary: "Couldn't read the storage." };
  }
  return storage.freeBytes < LOW_SPACE_BYTES
    ? { level: 'warning' as const, summary: 'Less than 1 GB is free.' }
    : { level: 'ok' as const, summary: `${formatSize(storage.freeBytes)} free` };
}

export const surfaceState = (status: SystemStatus) =>
  status.schema === null
    ? { level: 'warning' as const, summary: "Couldn't read the database schema." }
    : { level: 'ok' as const, summary: `Version ${status.version}` };

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const UNITS = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
] as const;

/** "3 hours ago", "yesterday", "just now". */
export function ago(at: string, now: number): string {
  const passed = Math.max(0, now - Date.parse(at));
  for (const [unit, length] of UNITS) {
    if (passed >= length) return relative.format(-Math.floor(passed / length), unit);
  }
  return 'just now';
}

/** "02:00 UTC (07:30 your time)"; `timeZone` is the browser's unless a test says otherwise. */
export function scheduleTimes(times: readonly string[], now: number, timeZone?: string): string {
  const local = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    ...(timeZone === undefined ? {} : { timeZone }),
  });
  const day = new Date(now).toISOString().slice(0, 10);
  return times
    .map((time) => `${time} UTC (${local.format(new Date(`${day}T${time}:00Z`))} your time)`)
    .join(', ');
}

export function copyDetails(status: SystemStatus): string {
  const word = (state: { level: Level }) => LEVELS[state.level];
  return [
    `Surface ${status.version} (${status.commit})`,
    `Schema ${status.schema ?? 'unknown'}`,
    `PostgreSQL ${status.database?.version ?? 'unknown'}`,
    `Database: ${word(databaseState(status.database))}`,
    `Email: ${word(emailState(status.email))}`,
    `Backups: ${word(backupStatus(status.backup))} (${backupState(status.backup)})`,
    `Storage: ${word(storageState(status.storage))}`,
  ].join('\n');
}
