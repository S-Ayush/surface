// PLAN-011 S3, SPEC-011 §4.5 and §6.2, AC-2 (unit part): issue order keys. Any sequence of
// `keyBefore` and `keyBetween` keeps a strict byte order with no duplicates; equal neighbours
// with different jitter give different keys; the optimistic jitter is a function of the id.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { isFractionalKey } from './fractional-key.js';
import {
  isJitter,
  jitterFrom,
  jitterFromId,
  JITTER_LENGTH,
  keyBefore,
  keyBetween,
  keysBetween,
} from './order-key.js';

/** Byte order, the order of `COLLATE "C"` (keys are ASCII). */
function byteCompare(a: string, b: string): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = a.charCodeAt(i) - b.charCodeAt(i);
    if (d !== 0) return Math.sign(d);
  }
  return Math.sign(a.length - b.length);
}

function expectStrictOrder(keys: readonly string[]): void {
  for (const key of keys) expect(isFractionalKey(key), key).toBe(true);
  expect(new Set(keys).size).toBe(keys.length);
  for (let i = 1; i < keys.length; i++) {
    expect(byteCompare(keys[i - 1] ?? '', keys[i] ?? ''), `${keys[i - 1]} < ${keys[i]}`).toBe(-1);
  }
}

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'.split('');
const HEADS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'.split('');
const digit = fc.oneof(fc.constantFrom('0', '1', 'y', 'z'), fc.constantFrom(...DIGITS));

/** Any valid fractional key, often near an integer boundary (as in `fractional-key.prop.test.ts`). */
const anyKey: fc.Arbitrary<string> = fc
  .oneof(fc.constantFrom('A', 'Z', 'a', 'z'), fc.constantFrom(...HEADS))
  .chain((head) => {
    const length = head >= 'a' ? head.charCodeAt(0) - 97 + 2 : 90 - head.charCodeAt(0) + 2;
    const integer = fc.oneof(
      fc.array(digit, { minLength: length - 1, maxLength: length - 1 }).map((d) => d.join('')),
      fc
        .record({ fill: fc.constantFrom('0', 'z'), tail: fc.array(digit, { maxLength: 2 }) })
        .map(({ fill, tail }) => (fill.repeat(length - 1) + tail.join('')).slice(-(length - 1))),
    );
    return fc
      .record({ integer, fraction: fc.array(digit, { maxLength: 6 }) })
      .map(({ integer: i, fraction }) => head + i + fraction.join('').replace(/0+$/, ''));
  })
  .filter(isFractionalKey);

const jitter = fc.nat({ max: Number.MAX_SAFE_INTEGER }).map(jitterFrom);

type Step = { readonly kind: 'first' } | { readonly kind: 'between'; readonly at: number };
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.constant({ kind: 'first' as const }),
  fc.record({ kind: fc.constant('between' as const), at: fc.nat() }),
);

describe('keyBefore and keyBetween (AC-2 property)', () => {
  it('keep any sequence of creates and inserts in strict byte order with no duplicates', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(step, jitter), { maxLength: 150 }), (steps) => {
        let keys: string[] = [];
        for (const [s, j] of steps) {
          const list = [...keys];
          if (s.kind === 'first') {
            list.unshift(keyBefore(list[0] ?? null, j));
          } else {
            const at = s.at % (list.length + 1);
            list.splice(at, 0, keyBetween(list[at - 1] ?? null, list[at] ?? null, j));
          }
          expectStrictOrder(list);
          keys = list;
        }
      }),
    );
  });

  it('return a valid key strictly between any two valid keys, and before or after any key', () => {
    fc.assert(
      fc.property(anyKey, anyKey, jitter, (x, y, j) => {
        expectStrictOrder([keyBefore(x, j), x]);
        expectStrictOrder([x, keyBetween(x, null, j)]);
        fc.pre(x !== y);
        const [a, b] = x < y ? [x, y] : [y, x];
        expectStrictOrder([a, keyBetween(a, b, j), b]);
      }),
      propertyParameters({ numRuns: 5000 }),
    );
  });

  it('give different keys for equal neighbours and different jitter', () => {
    fc.assert(
      fc.property(fc.option(anyKey, { nil: null }), jitter, jitter, (first, j1, j2) => {
        fc.pre(j1 !== j2);
        expect(keyBefore(first, j1)).not.toBe(keyBefore(first, j2));
      }),
    );
  });

  it('keep keys short when every new issue goes first', () => {
    // Q7: a new issue goes before the team's lowest key, so this is the common path.
    let first: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 2000; i++) {
      first = keyBefore(first, jitterFrom(i * 7919));
      keys.unshift(first);
    }
    expectStrictOrder(keys);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(3 + JITTER_LENGTH);
  });

  it('refuse jitter that would break the key format', () => {
    expect(() => keyBefore(null, 'ab0')).toThrow(/jitter/);
    expect(() => keyBefore(null, 'abc0')).toThrow(/jitter/);
    expect(() => keyBetween('a0', 'a1', 'ab-c')).toThrow(/jitter/);
  });
});

describe('jitter', () => {
  it('is always four base-62 digits that never end in 0', () => {
    fc.assert(
      fc.property(fc.nat({ max: Number.MAX_SAFE_INTEGER }), (n) => isJitter(jitterFrom(n))),
    );
    expect(jitterFrom(0)).toBe('0001');
  });

  it('comes from the issue id deterministically, whatever its case (SPEC-011 §6.2)', () => {
    fc.assert(
      fc.property(fc.uuid(), (id) => {
        expect(jitterFromId(id)).toBe(jitterFromId(id));
        expect(jitterFromId(id.toUpperCase())).toBe(jitterFromId(id));
        expect(isJitter(jitterFromId(id))).toBe(true);
      }),
    );
  });

  it('differs between ids that differ only in their last character', () => {
    const base = '0190f0c0-0000-7000-8000-00000000000';
    const jitters = new Set('0123456789abcdef'.split('').map((c) => jitterFromId(base + c)));
    expect(jitters.size).toBe(16);
  });
});

describe('keysBetween (SPEC-020 §4.2)', () => {
  /** Every valid key of exactly three characters, ascending: a brute-force check of the counting. */
  const threeChars: string[] = [];
  for (const a of DIGITS) {
    for (const b of DIGITS) {
      for (const c of DIGITS) {
        const key = a + b + c;
        if (isFractionalKey(key)) threeChars.push(key);
      }
    }
  }
  threeChars.sort();

  it('indexes the keys of a length exactly like brute-force enumeration', () => {
    const pairs: [string | null, string | null][] = [
      [null, null],
      ['a0', 'a1'],
      ['Zz', 'a0'],
      ['a0', 'a2'],
      [null, 'a0'],
      ['b00', null],
      ['a1', 'b00'],
      ['Yzz', 'Z0'],
    ];
    let compared = 0;
    for (const [lo, hi] of pairs) {
      for (const pick of ['top', 'bottom'] as const) {
        const source = pick === 'top' ? (bound: number) => bound - 1 : () => 0;
        const keys = keysBetween(lo, hi, 5, 3, source);
        const length = keys[0]?.length ?? 0;
        expect(keys.every((k) => k.length === length)).toBe(true);
        if (length !== 3) continue;
        const inside = threeChars.filter((k) => (lo === null || k > lo) && (hi === null || k < hi));
        // Floyd with a constant-top source takes the top n indexes; with 0 it takes 0 and the top n-1.
        const expected = pick === 'top' ? inside.slice(-5) : [inside[0] ?? '', ...inside.slice(-4)];
        expect(keys, `${lo}..${hi} ${pick}`).toEqual(expected);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(6);
  });

  it('gives the scripted keys for a scripted source', () => {
    // Between a0 and a1 the keys are a0 followed by 1-z, indexed 0 to 60.
    expect(keysBetween('a0', 'a1', 1, 128, () => 0)).toEqual(['a01']);
    expect(keysBetween('a0', 'a1', 1, 128, (bound) => bound - 1)).toEqual(['a0z']);
    expect(keysBetween('a0', 'a1', 2, 128, (bound) => bound - 1)).toEqual(['a0y', 'a0z']);
  });

  it('takes the shortest length with room for 4n keys, else for n, else over the limit', () => {
    // 61 keys of three characters sit between a0 and a1: 4 * 15 = 60 fit, 4 * 16 does not.
    expect(keysBetween('a0', 'a1', 15, 128, () => 0).every((k) => k.length === 3)).toBe(true);
    expect(keysBetween('a0', 'a1', 16, 128, () => 0).every((k) => k.length === 4)).toBe(true);
    // Limit 3: 4n is out of reach but n fits, so the fallback stays at three characters.
    expect(keysBetween('a0', 'a1', 16, 3, (b) => b - 1).every((k) => k.length === 3)).toBe(true);
    // The cap fallback: neighbours that already use the limit, so the keys go over it.
    const lo = `a0${'z'.repeat(10)}`;
    const keys = keysBetween(lo, 'a1', 3, 8, (b) => b - 1);
    expect(keys.every((k) => k.length > 8)).toBe(true);
    expectStrictOrder([lo, ...keys, 'a1']);
  });

  it('handles open bounds and the reserved smallest key', () => {
    expectStrictOrder(keysBetween(null, null, 10, 128, (b) => b - 1));
    const smallest = `A${'0'.repeat(25)}1`;
    const keys = keysBetween(null, smallest, 4, 128, () => 0);
    expect(keys).toHaveLength(4);
    for (const key of keys) {
      expect(isFractionalKey(key)).toBe(true);
      expect(key < smallest).toBe(true);
    }
  });

  it('returns nothing for n = 0 and refuses bad input', () => {
    expect(keysBetween('a0', 'a1', 0, 128, () => 0)).toEqual([]);
    expect(() => keysBetween('a1', 'a0', 1, 128, () => 0)).toThrow(/sort before/);
    expect(() => keysBetween('a0', 'a0', 1, 128, () => 0)).toThrow(/sort before/);
    expect(() => keysBetween('a00', 'a1', 1, 128, () => 0)).toThrow(/end in 0/);
    expect(() => keysBetween('a0', 'a1', 1, 128, () => 99_999)).toThrow(/random source/);
  });
});
