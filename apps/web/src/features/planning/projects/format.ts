// How a project's values read on screen: never a raw ISO date or a bare number (SPEC-034 §4).
import { PRIORITIES, type ProjectStatus } from '@surface/domain';
import type { LabelHue, StatusIconProps } from '@surface/ui';

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** `2027-02-15` as "Feb 15", with the year when it isn't `today`'s. */
export function dayLabel(day: string, today: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return (day.slice(0, 4) === today.slice(0, 4) ? DAY : DAY_YEAR).format(at);
}

export const priorityName = (value: number): string =>
  PRIORITIES.find((p) => p.value === value)?.label ?? 'No priority';

export const priorityValue = (value: number) =>
  PRIORITIES.find((p) => p.value === value)?.value ?? 0;

export const STATUS_GLYPHS: Readonly<
  Record<ProjectStatus, { category: StatusIconProps['category']; color: LabelHue }>
> = {
  backlog: { category: 'backlog', color: 'gray' },
  planned: { category: 'unstarted', color: 'gray' },
  in_progress: { category: 'started', color: 'yellow' },
  paused: { category: 'started', color: 'gray' },
  completed: { category: 'completed', color: 'blue' },
  canceled: { category: 'canceled', color: 'gray' },
};

/** "50% of 4", or "No issues" for an empty milestone. */
export const milestoneProgress = (m: { percent: number; issueCount: number }): string =>
  m.issueCount === 0 ? 'No issues' : `${String(m.percent)}% of ${String(m.issueCount)}`;
