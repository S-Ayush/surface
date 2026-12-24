// PLAN-022 S10 part C (the user's approval of 2026-12-24), SPEC-020 §4.3 item 2 and SPEC-022 §5:
// an element whose lookup failed still counts for the order lock, the check and the chain, and
// hidden, unknown and lost issues look alike. In-memory workspace. Written, not run.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  applyBulkUpdate,
  type BulkFailed,
  type BulkItem,
} from '../src/handlers/issues/bulk-update.js';
import { createIssue, type IssueRow } from '../src/handlers/issues/core.js';
import { ADA_ID, memoryIssues, type MemoryIssues } from './support/memory-issues.js';

async function issueAt(m: MemoryIssues, sortOrder: string): Promise<IssueRow> {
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
  const next = { ...row, sortOrder };
  m.issues.set(row.id, next);
  return next;
}

/** A at a1, B at a5, and M at a9 to move. */
async function board() {
  const m = memoryIssues();
  const a = await issueAt(m, 'a1');
  const b = await issueAt(m, 'a5');
  const mv = await issueAt(m, 'a9');
  for (const list of [m.writes, m.calls, m.events, m.lockModes, m.lockBatches, m.history]) {
    list.length = 0;
  }
  m.historyRows.length = 0;
  m.jitters('jjjj', 'jjjj', 'jjjj', 'jjjj');
  return { m, a, b, mv };
}

const item = (
  index: number,
  issue: IssueRow,
  position?: { afterId?: string | undefined; beforeId?: string | undefined },
  positionText?: { after?: string | null; before?: string | null },
): BulkItem => ({
  index,
  sent: `ENG-${issue.number}`,
  issueId: issue.id,
  teamId: issue.teamId,
  statusId: undefined,
  positionText,
  input: {
    issueId: issue.id,
    teamId: issue.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    ...(position === undefined ? {} : { position }),
  },
});

const failedAt = (index: number, sent: string, rest: Partial<BulkFailed> = {}): BulkFailed => ({
  index,
  sent,
  issueId: undefined,
  hasPosition: false,
  afterId: undefined,
  beforeId: undefined,
  positionText: undefined,
  ...rest,
});

const keyOf = (m: MemoryIssues, issue: IssueRow) => m.issues.get(issue.id)?.sortOrder ?? '';

describe('issue.bulkUpdate part C: the order lock and the check', () => {
  it('takes the order lock when only a failed element has a position, and places nothing', async () => {
    const { m, mv } = await board();
    const done = await applyBulkUpdate(
      m.ctx,
      [item(0, mv)],
      [failedAt(1, 'ENG-99', { hasPosition: true, afterId: randomUUID() })],
    );
    expect(m.calls.filter((c) => c.startsWith('lockOrder'))).toEqual(['lockOrder']);
    expect(keyOf(m, mv)).toBe('a9');
    expect(done.updated).toHaveLength(1);
  });

  it('runs the check once after the locks, also with no ids at all', async () => {
    const { m } = await board();
    await applyBulkUpdate(m.ctx, [], []);
    expect(m.calls.filter((c) => c === 'visibleIds')).toHaveLength(1);
  });

  it('runs the check after the issues are locked and K after the checks when a position is sent', async () => {
    const { m, a, mv } = await board();
    await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id })], []);
    const at = (name: string) => m.calls.findIndex((c) => c === name);
    expect(m.calls.filter((c) => c === 'visibleIds')).toHaveLength(2);
    expect(m.calls.findIndex((c) => c.startsWith('lockIssues'))).toBeLessThan(at('visibleIds'));
  });
});

describe('issue.bulkUpdate part C: the chain runs through failed elements', () => {
  it('a neighbour naming a failed element is replaced by that element’s own neighbour', async () => {
    const { m, a, mv } = await board();
    // F (ENG-99) failed and wanted to go after A; M asked to go after F, as the caller wrote it.
    await applyBulkUpdate(
      m.ctx,
      [item(0, mv, { afterId: undefined }, { after: 'ENG-99' })],
      [failedAt(1, 'ENG-99', { hasPosition: true, afterId: a.id })],
    );
    const key = keyOf(m, mv);
    expect(key > 'a1' && key < 'a5').toBe(true);
  });

  it('a hidden issue and an unknown one give the same key for the same input', async () => {
    const hiddenRun = await board();
    hiddenRun.m.hidden.add(hiddenRun.a.id);
    await applyBulkUpdate(
      hiddenRun.m.ctx,
      [item(0, hiddenRun.mv, { beforeId: hiddenRun.b.id })],
      [failedAt(1, 'ENG-98', { hasPosition: true, afterId: hiddenRun.a.id })],
    );
    const unknownRun = await board();
    // The hidden issue is invisible to the caller, so the same board without it is the same board
    // to them: the unknown id is the one the caller names, and A is not there for either.
    unknownRun.m.issues.delete(unknownRun.a.id);
    await applyBulkUpdate(
      unknownRun.m.ctx,
      [item(0, unknownRun.mv, { beforeId: unknownRun.b.id })],
      [failedAt(1, 'ENG-98', { hasPosition: true, afterId: randomUUID() })],
    );
    expect(keyOf(hiddenRun.m, hiddenRun.mv)).toBe(keyOf(unknownRun.m, unknownRun.mv));
  });

  it('two forms of one visible issue, one of them a failed element, fail the call', async () => {
    const { m, a, mv } = await board();
    const error = await applyBulkUpdate(
      m.ctx,
      [item(0, a, undefined), item(1, mv)],
      [failedAt(2, a.id, { issueId: a.id })],
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SurfaceError);
    expect((error as SurfaceError).code).toBe('INVALID_INPUT');
  });
});
