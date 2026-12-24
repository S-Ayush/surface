// PLAN-020 S11, AC-34 (unit half), SPEC-020 §4.3 item 2 and item 6: the placement engine with
// several placements and skips, as PLAN-022's `issue.bulkUpdate` calls it: plan the runs with the
// call's neighbours as sent, lock them once, apply the skip rule, then place. A skip that moves an
// anchor outside the planned gaps gives an out-of-plan placement written last, with no lock
// statement and no `RespaceNeeded`.
import { describe, expect, it } from 'vitest';
import {
  effectivePlacements,
  lockPlan,
  placeInRespace,
  planRespace,
  type Placement,
} from '../src/handlers/issues/order.js';
import { memoryIssues } from './support/memory-issues.js';
import { clearLog, issueAt, ladder, orderOf } from './support/order-board.js';

const LIMIT = 6;

/** 40 ladder rows (r[0]…r[39]) and three issues to move (p[0]…p[2]) at the far end. */
async function board(count = 40) {
  const m = memoryIssues();
  m.maxKeyLength = LIMIT;
  const r = await ladder(m, count);
  const p = [await issueAt(m, 'a0zxJ'), await issueAt(m, 'a0zyJ'), await issueAt(m, 'a0zzJ')];
  clearLog(m);
  m.respace = true;
  m.jitters('jjjj', 'jjjj', 'jjjj', 'jjjj', 'jjjj', 'jjjj');
  return { m, r, p };
}

const id = (rows: { id: string }[], i: number): string => rows[i]?.id ?? '';

/** The whole engine, in the order a bulk handler calls it. */
async function place(
  m: Awaited<ReturnType<typeof board>>['m'],
  placements: Placement[],
  skipped: number[] = [],
) {
  const plan = await planRespace(m.ctx, placements);
  await lockPlan(
    m.ctx,
    plan,
    placements.map((p) => p.id),
  );
  const effective = effectivePlacements(placements, new Set(skipped));
  const keys = await placeInRespace(m.ctx, plan, effective);
  // The caller writes the call's own keys, as in normal mode.
  for (const [issueId, sortOrder] of keys) {
    const row = m.issues.get(issueId);
    if (row !== undefined) m.issues.set(issueId, { ...row, sortOrder });
  }
  return { plan, keys };
}

describe('placeIssues with several placements', () => {
  it('(2) a placement whose before is another placement sits directly before it, and after wins when both name placements', async () => {
    const { m, r, p } = await board();
    // P1 goes after r[10]; P0 goes before P1, so between r[10] and P1; P2 names P1 as `after` and r[11] as `before`.
    const placements: Placement[] = [
      { id: id(p, 1), after: id(r, 10) },
      { id: id(p, 0), before: id(p, 1) },
      { id: id(p, 2), after: id(p, 1), before: id(r, 11) },
    ];
    await place(m, placements);
    const order = orderOf(m);
    const at = (x: string) => order.indexOf(x);
    expect(at(id(p, 0))).toBe(at(id(p, 1)) - 1);
    // P0 was computed after P1 and sits between r[10] (P1's lower bound) and P1.
    expect(at(id(p, 0))).toBe(at(id(r, 10)) + 1);
    // `after` wins: P2 directly after P1, even though `before` names r[11].
    expect(at(id(p, 2))).toBe(at(id(p, 1)) + 1);
    expect(at(id(r, 11))).toBe(at(id(p, 2)) + 1);
  });

  it('writes each gap’s sequence together and keeps the other rows in their order', async () => {
    const { m, r, p } = await board();
    const before = orderOf(m).filter((x) => !p.some((q) => q.id === x));
    await place(m, [
      { id: id(p, 0), after: id(r, 5) },
      { id: id(p, 1), after: id(r, 30) },
    ]);
    expect(orderOf(m).filter((x) => !p.some((q) => q.id === x))).toEqual(before);
    // Two far-apart insertion points: two runs, one lock statement.
    expect(m.rowLockBatches).toHaveLength(1);
    expect(m.writes.filter((w) => w.action === 'updateEach')).toHaveLength(1);
  });

  it('overlapping runs merge into one: no row is rewritten twice', async () => {
    const { m, r, p } = await board();
    await place(m, [
      { id: id(p, 0), after: id(r, 19) },
      { id: id(p, 1), after: id(r, 21) },
    ]);
    const rewritten = m.writes.flatMap((w) => (w.action === 'updateEach' ? w.ids : []));
    expect(new Set(rewritten).size).toBe(rewritten.length);
  });
});

describe('skips (AC-34)', () => {
  it('(3) a skipped middle element leaves the rest in plan: same lock statement, no extra reads of rows', async () => {
    const { m, r, p } = await board();
    const placements: Placement[] = [
      { id: id(p, 0), after: id(r, 10) },
      { id: id(p, 1), after: id(r, 11) },
      { id: id(p, 2), after: id(p, 1) },
    ];
    // P1 is skipped: P2 named it as `after`, so it follows P1's own `after`, r[11].
    await place(m, placements, [1]);
    const order = orderOf(m);
    expect(order.indexOf(id(p, 2))).toBe(order.indexOf(id(r, 11)) + 1);
    expect(order.indexOf(id(p, 0))).toBe(order.indexOf(id(r, 10)) + 1);
    // The skipped issue was not moved: it still sorts after every other row. Its key may be
    // renumbered, because it lies in the re-space window like any own row (SPEC-020 §4.3 item 2,
    // D24: own rows in the window take slots), so only its place in the order is pinned.
    expect(order.at(-1)).toBe(id(p, 1));
    expect(m.rowLockBatches).toHaveLength(1);
  });

  it('(1) a placement outside every planned gap is placed last, over the limit if needed, with one warn and no lock', async () => {
    // 400 rows, so a planned run (50 rows a side) is far smaller than the ladder.
    const { m, r, p } = await board(400);
    // The plan only knew P0 (after r[5]). After the skip rule P1 applies too, before r[300]: its
    // anchor is outside the planned gap, which is what a skipped anchor can do.
    const planned: Placement[] = [{ id: id(p, 0), after: id(r, 5) }];
    const plan = await planRespace(m.ctx, planned);
    await lockPlan(m.ctx, plan, [id(p, 0), id(p, 1)]);
    const applied: Placement[] = [...planned, { id: id(p, 1), before: id(r, 300) }];
    const keys = await placeInRespace(m.ctx, plan, applied);
    for (const [issueId, sortOrder] of keys) {
      const row = m.issues.get(issueId);
      if (row !== undefined) m.issues.set(issueId, { ...row, sortOrder });
    }
    const order = orderOf(m);
    expect(order.indexOf(id(p, 1))).toBe(order.indexOf(id(r, 300)) - 1);
    expect(order.indexOf(id(p, 0))).toBe(order.indexOf(id(r, 5)) + 1);
    // Between two adjacent ladder keys no short key fits: over the limit, one warn without ids.
    expect(m.warnings).toHaveLength(1);
    expect(JSON.stringify(m.warnings)).not.toContain(id(p, 1));
    // No lock statement came after the plan was locked, and no RespaceNeeded came out.
    expect(m.rowLockBatches).toHaveLength(1);
    expect(m.calls.slice(m.calls.indexOf('updateEach'))).not.toContain('lockOrderRows');
  });

  it('(4) the final order is right and the lock statements are the planned ones', async () => {
    const { m, r, p } = await board();
    const placements: Placement[] = [
      { id: id(p, 0), after: id(r, 3) },
      { id: id(p, 1), after: id(p, 0) },
      { id: id(p, 2), after: id(p, 1) },
    ];
    await place(m, placements, [1]);
    const order = orderOf(m);
    // P2 followed P1, which was skipped, so it follows P1's `after`: P0.
    expect(order.indexOf(id(p, 2))).toBe(order.indexOf(id(p, 0)) + 1);
    expect(order.indexOf(id(p, 0))).toBe(order.indexOf(id(r, 3)) + 1);
    const batch = m.rowLockBatches[0] ?? [];
    expect(batch).toEqual([...batch].sort());
    for (const placement of placements) expect(batch).toContain(placement.id);
  });
});

describe('effectivePlacements', () => {
  it('drops skipped elements, treats an issue named next to itself as absent and drops one with no neighbour', () => {
    const out = effectivePlacements(
      [
        { id: 'a', after: 'x' },
        { id: 'b', after: 'b' },
        { id: 'c', before: 'a' },
        { id: 'd', after: null, before: null },
      ],
      new Set([0]),
    );
    // `a` is skipped; `c` named `a` as `before`, so it follows a's own `before` (none): absent.
    expect(out).toEqual([]);
  });
});
