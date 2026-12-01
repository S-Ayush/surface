// AC-10: compact schemas stay under 400 tokens each, except the four operations in LARGE_OPERATIONS (up to 600; user decision of 2026-12-01; SPEC-003 §10, §13).
import { describe, expect, it } from 'vitest';
import { estimateTokens, registry, toCompactSchema, type AnyOperation } from '../src/index.js';
import { teamList, teamUpdate } from './fixtures.js';

const TOKEN_BUDGET = 400;

/**
 * Decided by the user on 2026-12-01 ("Allow four up to 600 (Recommended)"): only these four
 * operations may use up to 600 tokens, because they carry a whole view display; every other
 * operation and fixture stays under 400. A fifth operation needs a new decision. If one of the
 * four is over 600, ask the user again.
 */
const LARGE_OPERATIONS = [
  'view.create',
  'view.update',
  'view.setDefaultDisplay',
  'viewPreference.set',
] as const;
const LARGE_TOKEN_BUDGET = 600;
/** Not registered yet: PLAN-021 S8 adds the first, S5 the second. Remove each name when its slice lands. */
const NOT_REGISTERED_YET: readonly string[] = ['view.setDefaultDisplay', 'viewPreference.set'];

const budgetOf = (name: string): number =>
  (LARGE_OPERATIONS as readonly string[]).includes(name) ? LARGE_TOKEN_BUDGET : TOKEN_BUDGET;

function compactTokens(op: AnyOperation): number {
  return estimateTokens(JSON.stringify(toCompactSchema(op.input)));
}

describe('compact schema token budget (AC-10)', () => {
  // The registry grows slice by slice; this test covers each new operation automatically.
  it.each(registry.list().map((op) => [op.name, op] as const))(
    '%s has a compact input schema within its token budget (under 400; up to 600 for the four in LARGE_OPERATIONS)',
    (name, op) => {
      // "Up to 600" allows exactly 600 for the four; every other operation stays under 400.
      if ((LARGE_OPERATIONS as readonly string[]).includes(name)) {
        expect(compactTokens(op)).toBeLessThanOrEqual(LARGE_TOKEN_BUDGET);
      } else {
        expect(compactTokens(op)).toBeLessThan(TOKEN_BUDGET);
      }
    },
  );

  it('names exactly four operations with the larger budget, at most 600', () => {
    expect([...LARGE_OPERATIONS].sort()).toEqual([
      'view.create',
      'view.setDefaultDisplay',
      'view.update',
      'viewPreference.set',
    ]);
    expect(LARGE_TOKEN_BUDGET).toBeLessThanOrEqual(600);
    expect(TOKEN_BUDGET).toBe(400);
  });

  it('lists only operations that exist, except the two a later slice registers', () => {
    const registered = new Set(registry.list().map((op) => op.name));
    expect(registered.has('view.create')).toBe(true);
    expect(registered.has('view.update')).toBe(true);
    const missing = LARGE_OPERATIONS.filter((name) => !registered.has(name));
    expect(missing.every((name) => NOT_REGISTERED_YET.includes(name))).toBe(true);
    // A name that is registered no longer belongs in the not-registered-yet list.
    expect(NOT_REGISTERED_YET.filter((name) => registered.has(name))).toEqual([]);
  });

  it('gives no other registered operation the larger budget', () => {
    for (const op of registry.list()) {
      if (!(LARGE_OPERATIONS as readonly string[]).includes(op.name)) {
        expect(budgetOf(op.name)).toBe(TOKEN_BUDGET);
      }
    }
  });

  // Representative shapes until the M0 operations exist (team.update from SPEC-003 §3, and a §7.1 list).
  it.each([teamUpdate, teamList].map((op) => [op.name, op] as const))(
    'the %s fixture has a compact input schema under 400 tokens',
    (_name, op) => {
      expect(compactTokens(op)).toBeLessThan(TOKEN_BUDGET);
    },
  );

  it('estimates conservatively: at least one token per 3 characters', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(2);
  });
});
