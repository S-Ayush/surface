// PLAN-022 S10 part E (the user's approval of 2026-12-24), SPEC-020 §4.3 items 3 and 6: the
// placements that get a key (G) are chosen once and the bounds of a key leave out exactly G; an own
// edited issue that stays put inside a renumbered stretch gets its new key back to save with its
// own write. Written, not run.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  lockPlan,
  placeInRespace,
  placeKeys,
  planRespace,
  type Placement,
} from '../src/handlers/issues/order.js';
import { memoryIssues } from './support/memory-issues.js';
import { clearLog, issueAt, ladder, orderOf } from './support/order-board.js';

describe('placement bounds leave out only the placements that get a key', () => {
  it('a placement whose neighbour is gone stays put and still bounds the others (normal mode)', async () => {
    const m = memoryIssues();
    const a = await issueAt(m, 'a0V');
    // S2 sits right after a and names an issue that is gone: it stays where it is.
    const s2 = await issueAt(m, 'a0W');
    const s1 = await issueAt(m, 'a0Z');
    await issueAt(m, 'a1');
    clearLog(m);
    const placements: Placement[] = [
      { id: s1.id, after: a.id },
      { id: s2.id, after: randomUUID() },
    ];
    const keys = await placeKeys(m.ctx, placements);
    expect(keys.has(s2.id)).toBe(false);
    const key = keys.get(s1.id) ?? '';
    // Directly after a, before S2, not past it.
    expect(key > 'a0V').toBe(true);
    expect(key < 'a0W').toBe(true);
  });
});

describe('a re-space renumbers every stretch and returns the keys of edited rows that stay put', () => {
  it('an edited own issue with no position inside the stretch gets a new key and keeps its place', async () => {
    const m = memoryIssues();
    m.maxKeyLength = 6;
    const r = await ladder(m, 40);
    const p = await issueAt(m, 'a0zxJ');
    const q = await issueAt(m, 'a00LJV'); // directly after r[19] (key 'a00LJ')
    clearLog(m);
    m.respace = true;
    const before = orderOf(m).filter((id) => id !== p.id);
    const placements: Placement[] = [{ id: p.id, after: r[19]?.id ?? '' }];
    const plan = await planRespace(m.ctx, [...placements, { id: q.id }], [p.id, q.id]);
    await lockPlan(m.ctx, plan, [p.id, q.id]);
    const keys = await placeInRespace(m.ctx, plan, placements, new Set([p.id, q.id]));
    // q stays put but lies in the stretch: its new key comes back, to save with its own write.
    expect(keys.has(q.id)).toBe(true);
    for (const [id, sortOrder] of keys) {
      const row = m.issues.get(id);
      if (row !== undefined) m.issues.set(id, { ...row, sortOrder });
    }
    expect(orderOf(m).filter((id) => id !== p.id)).toEqual(before);
  });
});
