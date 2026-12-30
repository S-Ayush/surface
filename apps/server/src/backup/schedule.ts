/** When backups are due (SPEC-072 §4.5, AC-1, E-13). Times are `HH:MM` in UTC, sorted. */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Past the longest gap between two times, a backup is overdue after this much more. */
export const OVERDUE_GRACE_MS = 2 * 60 * MINUTE;

const minuteOfDay = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The pg-boss cron of one time. */
export const cronOf = (time: string) =>
  `${Number(time.slice(3, 5))} ${Number(time.slice(0, 2))} * * *`;

/** The latest scheduled moment at or before `now`. */
export function lastSlot(times: readonly string[], now: Date): Date {
  const midnight = Math.floor(now.getTime() / DAY) * DAY;
  const slots = [midnight - DAY, midnight].flatMap((day) =>
    times.map((time) => day + minuteOfDay(time) * MINUTE),
  );
  return new Date(Math.max(...slots.filter((slot) => slot <= now.getTime())));
}

export function longestGapMs(times: readonly string[]): number {
  const minutes = times.map(minuteOfDay).sort((a, b) => a - b);
  const gaps = minutes.map((minute, i) => {
    const next = minutes[i + 1] ?? (minutes[0] ?? 0) + 24 * 60;
    return next - minute;
  });
  return Math.max(...gaps) * MINUTE;
}

export interface BackupHistory {
  /** Whether runs can be read at all. Without them nothing is caught up. */
  readonly readable: boolean;
  /** Uploads the last successful backup left out. */
  readonly lastSkipped: number;
  /** When the last successful backup started. */
  readonly lastSuccess: Date | undefined;
  /** When the workspace was made; undefined before setup. */
  readonly workspaceCreatedAt: Date | undefined;
  /** Tells this workspace's backup files from others; undefined before setup. */
  readonly workspaceId?: string | undefined;
}

export function isOverdue(
  times: readonly string[] | null,
  { lastSuccess, workspaceCreatedAt }: BackupHistory,
  now: Date,
): boolean {
  const since = lastSuccess ?? workspaceCreatedAt;
  if (times === null || since === undefined) return false;
  return now.getTime() - since.getTime() > longestGapMs(times) + OVERDUE_GRACE_MS;
}

/** A scheduled time passed with no backup since: run one now (AC-1). */
export function needsCatchUp(
  times: readonly string[] | null,
  { readable, lastSuccess, workspaceCreatedAt }: BackupHistory,
  now: Date,
): boolean {
  const since = lastSuccess ?? workspaceCreatedAt;
  // Without a history every start would look like a missed run, and each one prunes.
  if (!readable || times === null || since === undefined || !workspaceCreatedAt) return false;
  return lastSlot(times, now).getTime() > since.getTime();
}
