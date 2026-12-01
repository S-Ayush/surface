// PLAN-020 S11, SPEC-020 §4.3 item 6 (AC-15 unit half, E7, E35): `issue.update` with `position` and
// the key limit lowered to 6. Normal mode throws `RespaceNeeded` before any write; re-space mode
// takes the order lock exclusive, plans runs with plain reads, locks them with the call's own issue
// in ONE ascending-id statement, rewrites each run with `updateEach` and writes the call's key.
// In-memory workspace (`support/memory-issues.ts`); real SQL is `order-respace.int.test.ts`.
import { describe, expect, it } from 'vitest';
import { RespaceNeeded } from '../src/executor/errors.js';
import { clearLog, issueAt, key5, ladder, moveTo, orderOf } from './support/order-board.js';
import { memoryIssues } from './support/memory-issues.js';

const LIMIT = 6;

/** A ladder of 30 issues, the one to move at the very end, and the limit at 6. */
async function board(count = 30) {
  const m = memoryIssues();
  m.maxKeyLength = LIMIT;
  const rows = await ladder(m, count);
  const moved = await issueAt(m, 'a0zzJ');
  clearLog(m);
  return { m, rows, moved };
}

const keyOf = (m: Awaited<ReturnType<typeof board>>['m'], id: string) =>
  m.issues.get(id)?.sortOrder ?? '';

describe('normal mode', () => {
  it('throws RespaceNeeded for a key over the limit, before any write, lock of rows or warning', async () => {
    const { m, rows, moved } = await board();
    const after = rows[9];
    if (after === undefined) throw new Error('fixture');
    await expect(moveTo(m, moved, { afterId: after.id })).rejects.toBeInstanceOf(RespaceNeeded);
    expect(m.writes).toEqual([]);
    expect(m.warnings).toEqual([]);
    expect(m.rowLockBatches).toEqual([]);
    expect(m.calls[0]).toBe('lockOrder');
    expect(m.calls).not.toContain('lockOrderExclusive');
  });

  it('still writes a key that fits, with no re-space', async () => {
    const { m, rows, moved } = await board();
    const last = rows.at(-1);
    if (last === undefined) throw new Error('fixture');
    // Far from any neighbour the key is a short midpoint plus the 4-character jitter: it fits 12.
    m.maxKeyLength = 12;
    await moveTo(m, moved, { afterId: last.id });
    expect(keyOf(m, moved.id).length).toBeLessThanOrEqual(12);
    expect(m.writes.map((w) => w.action)).toEqual(['updateWhere']);
  });
});

describe('re-space mode', () => {
  it('rewrites a run so the key fits, keeps every other row in order, and puts the issue between its neighbours', async () => {
    const { m, rows, moved } = await board();
    const before = orderOf(m).filter((id) => id !== moved.id);
    const a = rows[9];
    const b = rows[10];
    if (a === undefined || b === undefined) throw new Error('fixture');
    m.respace = true;
    await moveTo(m, moved, { afterId: a.id });
    const after = orderOf(m);
    // Everything else is where it was, relative to everything else.
    expect(after.filter((id) => id !== moved.id)).toEqual(before);
    // The issue is directly after A and before B.
    expect(after.indexOf(moved.id)).toBe(after.indexOf(a.id) + 1);
    expect(after.indexOf(b.id)).toBe(after.indexOf(moved.id) + 1);
    // Every key fits, so no warning.
    for (const row of m.issues.values()) expect(row.sortOrder.length).toBeLessThanOrEqual(LIMIT);
    expect(m.warnings).toEqual([]);
  });

  it('takes the order lock exclusive first, then locks the rows once, ascending, and no lock follows a write', async () => {
    const { m, rows, moved } = await board();
    const a = rows[9];
    if (a === undefined) throw new Error('fixture');
    m.respace = true;
    await moveTo(m, moved, { afterId: a.id });
    expect(m.calls[0]).toBe('lockOrderExclusive');
    expect(m.calls).not.toContain('lockOrder');
    expect(m.rowLockBatches).toHaveLength(1);
    const batch = m.rowLockBatches[0] ?? [];
    expect(batch).toEqual([...batch].sort());
    expect(batch).toContain(moved.id);
    const firstWrite = m.calls.indexOf('updateEach');
    expect(firstWrite).toBeGreaterThan(m.calls.indexOf('lockOrderRows'));
    // After the plan was read, locked and re-read, nothing is locked or planned again.
    expect(m.calls.slice(firstWrite)).not.toContain('lockOrderRows');
    expect(m.calls.slice(firstWrite)).not.toContain('keysAround');
    expect(m.writes.map((w) => w.action)).toEqual(['updateEach', 'updateWhere']);
  });

  it('writes only sortOrder of the run rows: no history, no event, no updatedAt', async () => {
    const { m, rows, moved } = await board();
    const a = rows[9];
    if (a === undefined) throw new Error('fixture');
    m.respace = true;
    await moveTo(m, moved, { afterId: a.id });
    const each = m.writes.find((w) => w.action === 'updateEach');
    expect(each?.fields).toEqual(['sortOrder']);
    expect(each?.each?.length).toBeGreaterThan(0);
    expect(m.events).toEqual([]);
    expect(m.writes.some((w) => w.fields.includes('updatedAt'))).toBe(false);
  });

  it('rewrites hidden, archived and deleted issues in the run too, in the same order', async () => {
    const m = memoryIssues();
    m.maxKeyLength = LIMIT;
    const rows = await ladder(m, 12);
    // Hidden, archived and deleted issues sitting between two visible ones: keys between rows 5, 6.
    const hidden = await issueAt(m, `${key5(5)}K`, { hidden: true });
    const archived = await issueAt(m, `${key5(5)}L`, { archived: true });
    const deleted = await issueAt(m, `${key5(5)}M`, { deleted: true });
    const moved = await issueAt(m, 'a0zzJ');
    clearLog(m);
    const before = orderOf(m).filter((id) => id !== moved.id);
    const a = rows[4];
    if (a === undefined) throw new Error('fixture');
    m.respace = true;
    await moveTo(m, moved, { afterId: a.id });
    expect(orderOf(m).filter((id) => id !== moved.id)).toEqual(before);
    const rewritten = new Set(m.writes.flatMap((w) => (w.action === 'updateEach' ? w.ids : [])));
    for (const row of [hidden, archived, deleted]) expect(rewritten.has(row.id)).toBe(true);
    // The hidden rows are in the lock statement, so no later lock waits on them.
    for (const row of [hidden, archived, deleted]) expect(m.rowLockBatches[0]).toContain(row.id);
  });

  it('puts the issue by the visible neighbour, ignoring a hidden row between (SPEC-020 §4.3 item 3)', async () => {
    const m = memoryIssues();
    m.maxKeyLength = LIMIT;
    const rows = await ladder(m, 12);
    const hidden = await issueAt(m, `${key5(5)}K`, { hidden: true });
    const moved = await issueAt(m, 'a0zzJ');
    clearLog(m);
    const a = rows[4];
    const b = rows[5];
    if (a === undefined || b === undefined) throw new Error('fixture');
    m.respace = true;
    // The visible key above A is B's, so the issue lands between A's slot and B, hidden row or no.
    await moveTo(m, moved, { afterId: a.id });
    const order = orderOf(m);
    expect(order.indexOf(moved.id)).toBeGreaterThan(order.indexOf(a.id));
    expect(order.indexOf(moved.id)).toBeLessThan(order.indexOf(b.id));
    expect(order).toContain(hidden.id);
  });

  it('does nothing to the order when both neighbours are unknown, and takes no row lock', async () => {
    const { m, moved } = await board();
    m.respace = true;
    await moveTo(m, moved, { afterId: 'f'.repeat(8) + '-0000-7000-8000-000000000000' });
    expect(m.writes.filter((w) => w.action === 'updateEach')).toEqual([]);
    expect(keyOf(m, moved.id)).toBe('a0zzJ');
  });

  it('grows the run by doubling when the first rows leave no room, up to every row', async () => {
    // 200 issues in keys that are consecutive at 5 characters: 50 each side is not enough room
    // for `keysBetween` to fit 101 keys in 6 characters? It is: 6 characters hold millions. So
    // use a limit of 4, where a run needs more rows to leave room between its two edges.
    const m = memoryIssues();
    m.maxKeyLength = 4;
    const rows = await ladder(m, 200);
    const moved = await issueAt(m, 'a0zzJ');
    clearLog(m);
    const a = rows[100];
    if (a === undefined) throw new Error('fixture');
    m.respace = true;
    await moveTo(m, moved, { afterId: a.id });
    // More than the first width was read: at least one more `keysAround` round.
    expect(m.calls.filter((c) => c === 'keysAround').length).toBeGreaterThan(1);
    // The rows it rewrote and the moved issue fit; rows outside the run keep their old keys.
    const rewritten = m.writes.flatMap((w) => (w.action === 'updateEach' ? w.ids : []));
    expect(rewritten.length).toBeGreaterThan(50);
    for (const id of [...rewritten, moved.id]) {
      expect(keyOf(m, id).length).toBeLessThanOrEqual(4);
    }
  });

  it('stops at 1,000 run rows, writes the shortest keys over the limit and logs one warn line with no ids', async () => {
    const m = memoryIssues();
    // Limit 3: 1,200 issues cannot be 3 characters long, so the cap decides.
    m.maxKeyLength = 3;
    const rows = await ladder(m, 1200);
    const moved = await issueAt(m, 'a0zzJ');
    clearLog(m);
    const a = rows[600];
    if (a === undefined) throw new Error('fixture');
    m.respace = true;
    await moveTo(m, moved, { afterId: a.id });
    expect(m.warnings).toHaveLength(1);
    expect(m.warnings[0]?.message).toBe('issue order keys over the limit');
    expect(JSON.stringify(m.warnings)).not.toContain(moved.id);
    expect(m.rowLockBatches).toHaveLength(1);
    // At most the call's own issue plus 1,000 run rows.
    expect(m.rowLockBatches[0]?.length).toBeLessThanOrEqual(1001);
  });

  it('is never asked for a second re-space: it never throws RespaceNeeded', async () => {
    const { m, rows, moved } = await board();
    const a = rows[9];
    if (a === undefined) throw new Error('fixture');
    m.respace = true;
    await expect(moveTo(m, moved, { afterId: a.id })).resolves.toBeDefined();
  });
});
