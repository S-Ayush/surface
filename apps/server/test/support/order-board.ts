/**
 * Boards for the re-space tests (PLAN-020 S11): many issues at exact keys on the in-memory
 * workspace, and a way to run `issue.update` with `position` in either mode.
 */
import { randomUUID } from 'node:crypto';
import {
  createIssue,
  updateIssue,
  type IssueRow,
  type UpdateIssueInput,
} from '../../src/handlers/issues/core.js';
import { ADA_ID, type MemoryIssues } from './memory-issues.js';

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `a0` + two base-62 digits of `n` + `J`: 5 characters, valid, ascending in `n`. */
export function key5(n: number): string {
  return `a0${DIGITS[Math.floor(n / 62) % 62]}${DIGITS[n % 62]}J`;
}

/** Adds an issue at exactly `sortOrder`. */
export async function issueAt(
  m: MemoryIssues,
  sortOrder: string,
  state: { archived?: boolean; deleted?: boolean; hidden?: boolean } = {},
): Promise<IssueRow> {
  const row = await createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
  const next: IssueRow = {
    ...row,
    sortOrder,
    ...(state.archived && { archivedAt: new Date('2026-11-01T00:00:00.000Z') }),
    ...(state.deleted && { deletedAt: new Date('2026-11-01T00:00:00.000Z') }),
  };
  m.issues.set(row.id, next);
  if (state.hidden) m.hidden.add(row.id);
  return next;
}

/** `count` issues at keys `key5(1)…key5(count)`, ascending; the bookkeeping of creation cleared. */
export async function ladder(m: MemoryIssues, count: number): Promise<IssueRow[]> {
  const rows: IssueRow[] = [];
  for (let i = 1; i <= count; i++) rows.push(await issueAt(m, key5(i)));
  clearLog(m);
  return rows;
}

export function clearLog(m: MemoryIssues): void {
  m.writes.length = 0;
  m.calls.length = 0;
  m.events.length = 0;
  m.warnings.length = 0;
  m.rowLockBatches.length = 0;
}

/** `issue.update` of `issue` with `position`, in the mode the memory workspace is set to. */
export function moveTo(
  m: MemoryIssues,
  issue: IssueRow,
  position: UpdateIssueInput['position'],
  extra: Partial<UpdateIssueInput> = {},
) {
  return updateIssue(m.ctx, {
    issueId: issue.id,
    teamId: issue.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    position,
    ...extra,
  });
}

/** Every issue's id in the order of (key, id), whoever can see it. */
export function orderOf(m: MemoryIssues): string[] {
  return [...m.issues.values()]
    .sort((a, b) =>
      a.sortOrder === b.sortOrder ? (a.id < b.id ? -1 : 1) : a.sortOrder < b.sortOrder ? -1 : 1,
    )
    .map((i) => i.id);
}
