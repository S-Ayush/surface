// PLAN-021 S5: the row-lock model checks itself. It must find the deadlocks we know, miss none of
// the waits we know, and call the safe orders safe: a model that finds nothing fails here, so the
// pair tests that rely on it (`lock-target.test.ts`) mean something. NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import {
  conflicts,
  everWait,
  explore,
  LOCK_MODES,
  ROW_LOCK_CONFLICTS,
  type LockMode,
  type LockSequence,
} from './support/row-lock-model.js';

const step = (resource: string, mode: LockMode) => ({ resource, mode });

describe('the conflict table', () => {
  // The PostgreSQL manual's table, as the X marks, row by row: held (rows) against requested
  // (columns), in the order KEY SHARE, SHARE, NO KEY UPDATE, UPDATE. Written here a second time,
  // as booleans, so a slip in either copy shows.
  const MANUAL: Readonly<Record<LockMode, readonly boolean[]>> = {
    'KEY SHARE': [false, false, false, true],
    SHARE: [false, false, true, true],
    'NO KEY UPDATE': [false, true, true, true],
    UPDATE: [true, true, true, true],
  };

  it('is the manual’s table, cell by cell', () => {
    for (const held of LOCK_MODES) {
      expect(
        LOCK_MODES.map((requested) => conflicts(held, requested)),
        held,
      ).toEqual(MANUAL[held]);
    }
  });

  it('is symmetric, and lists only the four modes', () => {
    for (const a of LOCK_MODES) {
      for (const b of LOCK_MODES) expect(conflicts(a, b), `${a} / ${b}`).toBe(conflicts(b, a));
      for (const c of ROW_LOCK_CONFLICTS[a]) expect(LOCK_MODES).toContain(c);
    }
    expect(LOCK_MODES).toHaveLength(4);
  });

  it('keeps the two facts the guard rests on: KEY SHARE waits only for UPDATE', () => {
    expect(ROW_LOCK_CONFLICTS['KEY SHARE']).toEqual(['UPDATE']);
    expect(conflicts('NO KEY UPDATE', 'KEY SHARE')).toBe(false);
    expect(conflicts('UPDATE', 'KEY SHARE')).toBe(true);
  });
});

describe('explore: known deadlocks are found', () => {
  it('two rows taken in opposite orders', () => {
    const a: LockSequence = [step('r1', 'UPDATE'), step('r2', 'UPDATE')];
    const b: LockSequence = [step('r2', 'UPDATE'), step('r1', 'UPDATE')];
    const result = explore([a, b]);
    expect(result.deadlocks).toHaveLength(1);
    expect([...(result.deadlocks[0]?.cycle ?? [])].sort()).toEqual([0, 1]);
  });

  it('two transactions that share a row and both upgrade it', () => {
    const both: LockSequence = [step('r', 'SHARE'), step('r', 'UPDATE')];
    expect(explore([both, both]).deadlocks).toHaveLength(1);
  });

  it('the S4 case: a KEY SHARE team lock upgraded to SHARE against a NO KEY UPDATE team writer', () => {
    const view: LockSequence = [
      step('team', 'KEY SHARE'),
      step('view', 'UPDATE'),
      step('team', 'SHARE'),
    ];
    const writer: LockSequence = [step('team', 'NO KEY UPDATE'), step('view', 'UPDATE')];
    expect(explore([view, writer]).deadlocks.length).toBeGreaterThan(0);
  });

  it('three transactions in a ring', () => {
    const t = (x: string, y: string): LockSequence => [step(x, 'UPDATE'), step(y, 'UPDATE')];
    const result = explore([t('a', 'b'), t('b', 'c'), t('c', 'a')]);
    expect(result.deadlocks.length).toBeGreaterThan(0);
    expect(result.deadlocks.some((d) => d.cycle.length === 3)).toBe(true);
  });
});

describe('explore: safe orders are safe, and waits are still seen', () => {
  it('the same order on two rows waits but never deadlocks', () => {
    const a: LockSequence = [step('r1', 'UPDATE'), step('r2', 'UPDATE')];
    const result = explore([a, a]);
    expect(result.deadlocks).toEqual([]);
    expect(result.waits.length).toBeGreaterThan(0);
  });

  it('the S4 case with SHARE taken first is safe', () => {
    const view: LockSequence = [step('team', 'SHARE'), step('view', 'UPDATE')];
    const writer: LockSequence = [step('team', 'NO KEY UPDATE'), step('view', 'UPDATE')];
    const result = explore([view, writer]);
    expect(result.deadlocks).toEqual([]);
    expect(result.waits.length).toBeGreaterThan(0);
  });

  it('a transaction never waits for itself: a lock it holds can be taken again, or upgraded', () => {
    const solo: LockSequence = [step('r', 'KEY SHARE'), step('r', 'UPDATE'), step('r', 'SHARE')];
    const result = explore([solo, [step('other', 'UPDATE')]]);
    expect(result.waits).toEqual([]);
    expect(result.deadlocks).toEqual([]);
  });

  it('an upgrade waits for another holder of a conflicting mode, and goes once it commits', () => {
    const upgrader: LockSequence = [step('r', 'KEY SHARE'), step('r', 'UPDATE')];
    // The other holds r until its last step, which is on another row.
    const other: LockSequence = [step('r', 'KEY SHARE'), step('x', 'UPDATE')];
    const result = explore([upgrader, other]);
    expect(result.waits.map((w) => `${String(w.waiter)}>${String(w.holder)}`)).toContain('0>1');
    expect(result.deadlocks).toEqual([]);
  });

  it('releases every lock at the last step, not before', () => {
    // B needs r while A holds it between its two steps; A's second step is on another row.
    const a: LockSequence = [step('r', 'UPDATE'), step('x', 'UPDATE')];
    const b: LockSequence = [step('r', 'UPDATE')];
    expect(everWait(a, b)).toBe(true);
    expect(explore([a, b]).deadlocks).toEqual([]);
  });

  it('KEY SHARE and NO KEY UPDATE on one row never wait, in either order', () => {
    const ks: LockSequence = [step('r', 'KEY SHARE'), step('x', 'KEY SHARE')];
    const nku: LockSequence = [step('r', 'NO KEY UPDATE'), step('x', 'NO KEY UPDATE')];
    expect(explore([ks, nku]).waits).toEqual([]);
  });

  it('a transaction with no steps neither waits nor blocks', () => {
    expect(explore([[], [step('r', 'UPDATE')]]).deadlocks).toEqual([]);
  });
});
