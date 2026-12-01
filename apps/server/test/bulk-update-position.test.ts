// PLAN-022 S10 (SPEC-022 §4.2, AC-7/AC-8 position; SPEC-020 §4.3 items 2 to 6): `position` on
// `issue.bulkUpdate`, on the in-memory workspace. This file holds what does not depend on the
// skipped-anchor chain: the order lock, the keys, how a move is written, the self-naming skip, an
// absent neighbour, and `RespaceNeeded` before any write. The block cases with skips (SPEC-020
// AC-11, AC-34) are written after the rule for elements the resolver skipped is decided.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RespaceNeeded, SurfaceError } from '../src/executor/errors.js';
import { applyBulkUpdate, type BulkItem } from '../src/handlers/issues/bulk-update.js';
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

/** A at a1, B at a3, C at a5, and M, N, P at a7, a8, a9 to move. */
async function board() {
  const m = memoryIssues();
  const [a, b, c, mv, n, p] = [
    await issueAt(m, 'a1'),
    await issueAt(m, 'a3'),
    await issueAt(m, 'a5'),
    await issueAt(m, 'a7'),
    await issueAt(m, 'a8'),
    await issueAt(m, 'a9'),
  ] as [IssueRow, IssueRow, IssueRow, IssueRow, IssueRow, IssueRow];
  for (const list of [m.writes, m.calls, m.events, m.lockModes, m.lockBatches, m.history]) {
    list.length = 0;
  }
  m.historyRows.length = 0;
  m.jitters('jjjj', 'jjjj', 'jjjj', 'jjjj');
  return { m, a, b, c, mv, n, p };
}

const item = (
  index: number,
  issue: IssueRow,
  position?: { afterId?: string | undefined; beforeId?: string | undefined },
  extra: Partial<BulkItem['input']> = {},
): BulkItem => ({
  index,
  sent: `ENG-${issue.number}`,
  issueId: issue.id,
  teamId: issue.teamId,
  statusId: undefined,
  input: {
    issueId: issue.id,
    teamId: issue.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    ...(position === undefined ? {} : { position }),
    ...extra,
  },
});

const keyOf = (m: MemoryIssues, issue: IssueRow) => m.issues.get(issue.id)?.sortOrder ?? '';
const issueWrites = (m: MemoryIssues) => m.writes.filter((w) => w.model === undefined);

describe('issue.bulkUpdate position: the order lock (SPEC-011 §4.8)', () => {
  it('takes no order lock when no patch moves an issue', async () => {
    const { m, mv } = await board();
    await applyBulkUpdate(m.ctx, [item(0, mv, undefined, { priority: 2 })]);
    expect(m.calls.filter((c) => c.startsWith('lockOrder'))).toEqual([]);
  });

  it('takes it shared, first, once, when any patch has a position', async () => {
    const { m, a, mv, n } = await board();
    await applyBulkUpdate(m.ctx, [
      item(0, mv, { afterId: a.id }),
      item(1, n, undefined, { priority: 2 }),
    ]);
    expect(m.calls[0]).toBe('lockOrder');
    expect(m.calls.filter((c) => c.startsWith('lockOrder'))).toEqual(['lockOrder']);
    expect(m.calls.indexOf('lockOrder')).toBeLessThan(m.calls.indexOf('readTeam'));
  });

  it('takes it exclusive in the re-space rerun, and locks the plan with the chunk in ONE statement before the issues', async () => {
    const { m, a, b, mv, n } = await board();
    m.respace = true;
    await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id, beforeId: b.id }), item(1, n)]);
    expect(m.calls[0]).toBe('lockOrderExclusive');
    expect(m.calls.filter((c) => c === 'lockOrderRows')).toHaveLength(1);
    expect(m.calls.indexOf('lockOrderRows')).toBeLessThan(m.calls.indexOf('lockIssues:2'));
  });
});

describe('issue.bulkUpdate position: the keys and the writes (SPEC-020 §4.3 items 3 to 5)', () => {
  it('places each issue strictly between its neighbours, in input order, with the engine of issue.update', async () => {
    const { m, a, b, c, mv, n } = await board();
    await applyBulkUpdate(m.ctx, [
      item(0, mv, { afterId: a.id, beforeId: b.id }),
      item(1, n, { afterId: b.id, beforeId: c.id }),
    ]);
    expect(keyOf(m, mv) > 'a1' && keyOf(m, mv) < 'a3').toBe(true);
    expect(keyOf(m, n) > 'a3' && keyOf(m, n) < 'a5').toBe(true);
  });

  it('writes a position-only patch with updateWhere, no updatedAt, no history, no event', async () => {
    const { m, a, mv } = await board();
    const before = m.issues.get(mv.id)?.updatedAt;
    const done = await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id })]);
    expect(done.updated.map((u) => u.id)).toEqual([mv.id]);
    expect(issueWrites(m)).toMatchObject([
      { action: 'updateWhere', ids: [mv.id], fields: ['sortOrder'], touchUpdatedAt: false },
    ]);
    expect(m.events).toEqual([]);
    expect(m.historyRows).toEqual([]);
    expect(m.issues.get(mv.id)?.updatedAt).toEqual(before);
  });

  it('writes a patch with other fields as ONE update that carries the key, with its event and history', async () => {
    const { m, a, mv } = await board();
    await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id }, { priority: 2 })]);
    expect(issueWrites(m)).toHaveLength(1);
    expect(issueWrites(m)[0]).toMatchObject({ action: 'update', ids: [mv.id] });
    expect(issueWrites(m)[0]?.fields).toEqual(expect.arrayContaining(['sortOrder', 'priority']));
    expect(m.events.map((e) => e.type)).toEqual(['issue.updated']);
    expect(m.issues.get(mv.id)?.priority).toBe(2);
  });

  it('never uses updateEach in normal mode', async () => {
    const { m, a, mv, n } = await board();
    await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id }), item(1, n, { afterId: a.id })]);
    expect(m.writes.some((w) => w.action === 'updateEach')).toBe(false);
  });

  it('ignores a position whose neighbours are both absent and applies the rest of the patch', async () => {
    const { m, mv, n } = await board();
    const before = keyOf(m, mv);
    const done = await applyBulkUpdate(m.ctx, [
      item(0, mv, { afterId: undefined, beforeId: undefined }),
      item(1, n, { afterId: undefined }, { priority: 3 }),
    ]);
    expect(done.skipped).toEqual([]);
    expect(keyOf(m, mv)).toBe(before);
    expect(m.issues.get(n.id)?.priority).toBe(3);
    expect(issueWrites(m).map((w) => w.action)).toEqual(['update']);
  });

  it('treats an invisible neighbour exactly like an unknown one: the same key', async () => {
    const hiddenRun = await board();
    hiddenRun.m.hidden.add(hiddenRun.a.id);
    await applyBulkUpdate(hiddenRun.m.ctx, [
      item(0, hiddenRun.mv, { afterId: hiddenRun.a.id, beforeId: hiddenRun.b.id }),
    ]);
    const unknownRun = await board();
    await applyBulkUpdate(unknownRun.m.ctx, [
      item(0, unknownRun.mv, { afterId: randomUUID(), beforeId: unknownRun.b.id }),
    ]);
    // Both are `before B` alone: directly before it, with the next visible key below as the bound.
    const key = (r: typeof hiddenRun) => keyOf(r.m, r.mv);
    expect(key(hiddenRun) < 'a3').toBe(true);
    expect(key(unknownRun) < 'a3').toBe(true);
    expect(key(hiddenRun).replace(/j+$/, '')).toBe(key(unknownRun).replace(/j+$/, ''));
  });
});

describe('issue.bulkUpdate position: self-naming and the limit', () => {
  it('skips an element that names itself with INVALID_INPUT and never fails the call', async () => {
    const { m, a, mv, n } = await board();
    const done = await applyBulkUpdate(m.ctx, [
      item(0, mv, { afterId: mv.id }),
      item(1, n, { afterId: a.id }),
    ]);
    expect(done.skipped).toHaveLength(1);
    expect(done.skipped[0]?.index).toBe(0);
    expect(done.skipped[0]?.error).toMatchObject({
      code: 'INVALID_INPUT',
      message: "An issue can't be placed next to itself.",
    });
    expect(done.skipped[0]?.path).toEqual(['position', 'after']);
    expect(done.updated.map((u) => u.id)).toEqual([n.id]);
    expect(issueWrites(m).map((w) => w.ids[0])).toEqual([n.id]);
  });

  it('names before when before is the issue itself', async () => {
    const { m, a, mv } = await board();
    const done = await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id, beforeId: mv.id })]);
    expect(done.skipped[0]?.path).toEqual(['position', 'before']);
  });

  it('throws RespaceNeeded before any write when a key is over the limit, and does not catch it', async () => {
    const { m, a, b, mv, n } = await board();
    m.maxKeyLength = 2;
    const error = await applyBulkUpdate(m.ctx, [
      item(0, n, undefined, { priority: 2 }),
      item(1, mv, { afterId: a.id, beforeId: b.id }),
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RespaceNeeded);
    expect(error).not.toBeInstanceOf(SurfaceError);
    expect(m.writes).toEqual([]);
    expect(m.events).toEqual([]);
  });

  it('in the re-space rerun keeps every key within the limit and writes the rows around through updateEach', async () => {
    const { m, a, b, mv } = await board();
    m.respace = true;
    m.maxKeyLength = 3;
    await applyBulkUpdate(m.ctx, [item(0, mv, { afterId: a.id, beforeId: b.id })]);
    expect(keyOf(m, mv).length).toBeLessThanOrEqual(3);
    const order = [...m.issues.values()].sort((x, y) => (x.sortOrder < y.sortOrder ? -1 : 1));
    expect(order.map((i) => i.id).slice(0, 3)).toEqual([a.id, mv.id, b.id]);
  });
});
