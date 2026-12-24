// PLAN-020 S11 / PLAN-022 S10, SPEC-020 §4.3 item 6 and AC-15: a re-space keeps the relative order
// of every row it does not place, including a call's own issue that is not placed (no `position`,
// skipped by a check, or left with no neighbour). Part E (user's approval of 2026-12-24): own
// issues are rows of the window, so one that stays put inside a run is renumbered with the rest.
// Before part E these five cases failed: `planRespace` left every own issue out of the runs, so an
// own issue that stays put kept its old key while the rows around it got new ones.
// The default seeded random source and the default jitter are used: nothing is arranged to fail.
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

/** `count` ladder rows r[0]…, one issue p to place at the far end, and own issues at given keys. */
async function board(keys: readonly string[], limit = LIMIT, count = 40) {
  const m = memoryIssues();
  m.maxKeyLength = limit;
  const r = await ladder(m, count);
  const p = await issueAt(m, 'a0zxJ');
  const stay: string[] = [];
  for (const key of keys) stay.push((await issueAt(m, key)).id);
  clearLog(m);
  m.respace = true;
  return { m, r, p, stay };
}

const at = (rows: { id: string }[], i: number): string => rows[i]?.id ?? '';

/** The engine in the order a bulk handler calls it; returns the order without the placed ones. */
async function run(
  m: Awaited<ReturnType<typeof board>>['m'],
  placed: readonly string[],
  placements: Placement[],
  skipped: number[] = [],
): Promise<{ before: string[]; after: string[] }> {
  const without = (order: string[]) => order.filter((x) => !placed.includes(x));
  const before = without(orderOf(m));
  const plan = await planRespace(m.ctx, placements);
  await lockPlan(
    m.ctx,
    plan,
    placements.map((p) => p.id),
  );
  const keys = await placeInRespace(m.ctx, plan, effectivePlacements(placements, new Set(skipped)));
  for (const [id, sortOrder] of keys) {
    const row = m.issues.get(id);
    if (row !== undefined) m.issues.set(id, { ...row, sortOrder });
  }
  return { before, after: without(orderOf(m)) };
}

// r[20] has key key5(21) = 'a00LJ'; a key 'a00LJV' sorts directly after it, before r[21].
const AFTER_R20 = 'a00LJV';
const AFTER_R20_NEXT = 'a00LJW';

describe('a re-space keeps the order of an own issue that is not placed', () => {
  it('(1) an own issue with no position, inside the run', async () => {
    const { m, r, p, stay } = await board([AFTER_R20]);
    const q = at(
      stay.map((id) => ({ id })),
      0,
    );
    const { before, after } = await run(m, [p.id], [{ id: p.id, after: at(r, 20) }, { id: q }]);
    expect(after).toEqual(before);
  });

  it('(2) an own issue skipped by a check, inside the run', async () => {
    const { m, r, p, stay } = await board([AFTER_R20]);
    const q = stay[0] ?? '';
    const { before, after } = await run(
      m,
      [p.id],
      [
        { id: p.id, after: at(r, 20) },
        { id: q, after: at(r, 5) },
      ],
      [1],
    );
    expect(after).toEqual(before);
  });

  it('(3) an own issue left with no neighbour (it names itself), inside the run', async () => {
    const { m, r, p, stay } = await board([AFTER_R20]);
    const q = stay[0] ?? '';
    const { before, after } = await run(
      m,
      [p.id],
      [
        { id: p.id, after: at(r, 20) },
        { id: q, after: q },
      ],
    );
    expect(after).toEqual(before);
  });

  it('(4) two own issues that stay next to each other, inside the run', async () => {
    const { m, r, p, stay } = await board([AFTER_R20, AFTER_R20_NEXT]);
    const [q1 = '', q2 = ''] = stay;
    const { before, after } = await run(
      m,
      [p.id],
      [{ id: p.id, after: at(r, 20) }, { id: q1 }, { id: q2 }],
    );
    expect(after).toEqual(before);
    expect(after.indexOf(q2)).toBe(after.indexOf(q1) + 1);
  });

  it('(5) an own issue that stays, inside a run that hit the 1,000-row cap', async () => {
    // Limit 5 and a ladder of 5-character keys: no gap ever fits, so the run grows to the cap.
    const { m, r, p, stay } = await board(['a0KcJV'], 5, 1500);
    const q = stay[0] ?? '';
    // a0KcJ is key5(n) of some ladder row; the issue sits directly after it.
    const anchor = [...m.issues.values()].find((row) => row.sortOrder === 'a0KcJ');
    expect(anchor).toBeDefined();
    const { before, after } = await run(
      m,
      [p.id],
      [{ id: p.id, after: anchor?.id ?? at(r, 700) }, { id: q }],
    );
    expect(after).toEqual(before);
  });
});
