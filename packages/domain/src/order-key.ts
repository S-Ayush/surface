/**
 * Issue order keys (SPEC-011 §4.5, §6.2): fractional keys (`fractional-key.ts`, PLAN-010) with a
 * jitter suffix. `sortOrder` is global, so two teams that each put a new issue first read
 * different "lowest" keys but may compute the same key from them; the jitter makes the keys
 * differ. Reads order by `(sortOrder, id)`, so an equal pair would still have a stable order.
 *
 * The server takes random jitter (`jitterFrom` of a `crypto` random integer); the client's `optimistic` takes
 * `jitterFromId(issueId)`, so every rebuild of the overlay computes the same key (SPEC-003 §8).
 * The server's key is the real one; the client's is a prediction, like the issue number.
 *
 * Every key this module returns is a valid fractional key (`isFractionalKey`): the jitter only
 * lengthens its fraction, and never ends in `0`.
 */
import { fractionalKeyBetween, fractionalKeyProblem } from './fractional-key.js';

/** Base-62 digits in ascending byte order, the alphabet of fractional keys. */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Characters of jitter per key: 62³ × 61 ≈ 14.5 million values. */
export const JITTER_LENGTH = 4;

/** Distinct jitter values: the last digit is never `0`. */
const JITTER_VALUES = DIGITS.length ** (JITTER_LENGTH - 1) * (DIGITS.length - 1);

/**
 * The jitter for `seed`, a non-negative integer (taken modulo the number of jitter values): four
 * base-62 digits, the last never `0`, so a key ending in it keeps a unique spelling.
 */
export function jitterFrom(seed: number): string {
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new Error(`Jitter seed must be a non-negative integer, got ${seed}`);
  }
  let rest = seed % JITTER_VALUES;
  // The last digit is 1–61; the others 0–61.
  let out = DIGITS.charAt(1 + (rest % (DIGITS.length - 1)));
  rest = Math.floor(rest / (DIGITS.length - 1));
  for (let i = 1; i < JITTER_LENGTH; i++) {
    out = DIGITS.charAt(rest % DIGITS.length) + out;
    rest = Math.floor(rest / DIGITS.length);
  }
  return out;
}

/** Whether `jitter` is one `jitterFrom` can return. */
export function isJitter(jitter: string): boolean {
  return /^[0-9A-Za-z]{4}$/.test(jitter) && !jitter.endsWith('0');
}

/**
 * The optimistic jitter of an issue (SPEC-011 §6.2): a hash of its id, so it is the same on every
 * replay and never comes from `Math.random`. Case-insensitive, like ids.
 */
export function jitterFromId(id: string): string {
  // FNV-1a, 32 bits: deterministic and spreads ids that differ only in their last characters.
  let hash = 0x811c9dc5;
  for (const char of id.toLowerCase()) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return jitterFrom(hash);
}

function checkJitter(jitter: string): void {
  if (!isJitter(jitter)) {
    throw new Error(
      `Order key jitter "${jitter}" must be 4 characters of 0-9, A-Z, a-z, not ending in 0`,
    );
  }
}

/**
 * A key strictly between `a` and `b` (either may be null, like `fractionalKeyBetween`), ending in
 * `jitter`. Appending to a key `k` with `a < k < b` stays below `b` unless `k` is a prefix of `b`,
 * so such a `k` is replaced by one that isn't: towards `b` when there is a lower bound, and
 * downwards otherwise, which keeps keys short when issues keep going first.
 */
function jittered(a: string | null, b: string | null, jitter: string): string {
  checkJitter(jitter);
  let key = fractionalKeyBetween(a, b);
  // Each step moves to a strictly shorter or non-prefix key, so it ends within `b.length` steps.
  while (b !== null && b.startsWith(key)) {
    key = a === null ? fractionalKeyBetween(null, key) : fractionalKeyBetween(key, b);
  }
  return key + jitter;
}

/**
 * A key before `first` (the lowest key in the list), or the first key of an empty list when
 * `first` is null. Used to put a new issue first (SPEC-011 §4.5, Q7).
 */
export function keyBefore(first: string | null, jitter: string): string {
  return jittered(null, first, jitter);
}

/**
 * A key strictly between `a` and `b` in byte order (`a` null: before `b`; `b` null: after `a`).
 * Throws when a key is malformed or `a >= b`, like `fractionalKeyBetween`.
 */
export function keyBetween(a: string | null, b: string | null, jitter: string): string {
  return jittered(a, b, jitter);
}

// ---------------------------------------------------------------------------------------------
// keysBetween (SPEC-020 §4.2, D19): a uniform random sorted sample of keys for a re-space.
//
// The keys of one length `ℓ` form a finite, byte-ordered set. A key is a head letter (`A`-`Z`,
// `a`-`z`; its integer part is 2-27 characters) followed by digits; past the integer part the
// last character is never `0`; `A` + 26 zeros is reserved. The set is counted and indexed with
// BigInt, so bounds of any length work and no loop searches for a free key.
// ---------------------------------------------------------------------------------------------

const BASE = BigInt(DIGITS.length);
const HEADS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** `A` + 26 zeros, the one integer-only key the scheme reserves (`fractional-key.ts`). */
const RESERVED = `A${'0'.repeat(26)}`;
/** The most `random(bound)` can be asked for: `crypto.randomInt` takes a range below 2^48. */
const MAX_RANDOM_BOUND = 2 ** 48;

const powers: bigint[] = [1n];
function pow62(n: number): bigint {
  for (let i = powers.length; i <= n; i++) powers.push((powers[i - 1] ?? 1n) * BASE);
  return powers[n] ?? 1n;
}

/** Length of the integer part that `head` starts (2-27), as in `fractional-key.ts`. */
function integerPartLength(head: string): number {
  return head >= 'a'
    ? head.charCodeAt(0) - 'a'.charCodeAt(0) + 2
    : 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
}

/**
 * How many keys of `length` start with `prefix` (non-empty, its first character a head letter),
 * counting the reserved key. 0 when no such key exists.
 */
function completions(prefix: string, length: number): bigint {
  const head = prefix.charAt(0);
  if (!HEADS.includes(head)) return 0n;
  const integer = integerPartLength(head);
  if (integer > length || prefix.length > length) return 0n;
  if (length === integer) return pow62(length - prefix.length);
  // Past the integer part the last character is 1-z.
  if (prefix.length === length) return prefix.endsWith('0') ? 0n : 1n;
  return pow62(length - prefix.length - 1) * (BASE - 1n);
}

/** All keys of `length`, counting the reserved one (the first of them when `length` is 27). */
function rawTotal(length: number): bigint {
  let total = 0n;
  for (const head of HEADS) total += completions(head, length);
  return total;
}

/** How many keys of `length` (reserved one included) sort before `x`, a valid key of any length. */
function countBelow(x: string, length: number): bigint {
  const m = Math.min(length, x.length);
  let count = 0n;
  for (let i = 0; i < m; i++) {
    const char = x.charAt(i);
    if (i === 0) {
      for (const head of HEADS) {
        if (head >= char) break;
        count += completions(head, length);
      }
    } else {
      const value = DIGITS.indexOf(char);
      // Every smaller digit leads to as many keys as `0` does, except `0` itself on the last
      // character after the integer part, which no key has.
      count +=
        i === length - 1 && length > integerPartLength(x.charAt(0))
          ? BigInt(Math.max(0, value - 1))
          : BigInt(value) * completions(`${x.slice(0, i)}0`, length);
    }
    // No key continues this prefix: nothing more sorts before `x`.
    if (completions(x.slice(0, i + 1), length) === 0n) return count;
  }
  // A key of exactly `length` characters that is a proper prefix of `x` sorts before it.
  if (x.length > length) {
    const prefix = x.slice(0, length);
    if (prefix === RESERVED || fractionalKeyProblem(prefix) === undefined) count += 1n;
  }
  return count;
}

/** The `index`th key (0-based, byte order) of `length`, counting the reserved key. */
function keyAt(index: bigint, length: number): string {
  let rest = index;
  let key = '';
  for (const candidate of HEADS) {
    const n = completions(candidate, length);
    if (rest < n) {
      key = candidate;
      break;
    }
    rest -= n;
  }
  if (key === '') throw new Error('Order key index out of range');
  const integer = integerPartLength(key);
  for (let i = 1; i < length; i++) {
    let digit: number;
    if (i === length - 1 && length > integer) {
      digit = Number(rest) + 1;
    } else {
      const per = completions(`${key}0`, length);
      digit = Number(rest / per);
      rest %= per;
    }
    key += DIGITS.charAt(digit);
  }
  return key;
}

/** The index range `[start, end)` of the keys of `length` strictly between the bounds. */
function indexRange(lo: string | null, hi: string | null, length: number): [bigint, bigint] {
  const start =
    lo === null
      ? length === RESERVED.length
        ? 1n
        : 0n
      : countBelow(lo, length) + (lo.length === length ? 1n : 0n);
  const end = hi === null ? rawTotal(length) : countBelow(hi, length);
  return end > start ? [start, end] : [start, start];
}

function checkBound(key: string | null): void {
  if (key === null) return;
  const problem = fractionalKeyProblem(key);
  if (problem !== undefined) throw new Error(problem);
}

/**
 * `n` keys strictly between `lo` and `hi` (either may be null), ascending and distinct, as a
 * uniform random sorted sample (SPEC-020 §4.2, D19). All have one length `ℓ`: the shortest
 * `ℓ <= limit` with at least `4n` keys between the bounds; else the shortest `ℓ <= limit` with
 * at least `n`; else the shortest `ℓ` with at least `n`, over the limit (the cap fallback).
 * Indexes come from Floyd's algorithm over `random(bound)` (a uniform integer in `[0, bound)`),
 * so there is no rejection loop, and nothing but the arguments can reach the result. When more
 * than 2^48 keys fit, the sample is drawn from the lowest 2^48 of them.
 */
export function keysBetween(
  lo: string | null,
  hi: string | null,
  n: number,
  limit: number,
  random: (bound: number) => number,
): string[] {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error('Key count must be a non-negative integer');
  checkBound(lo);
  checkBound(hi);
  if (lo !== null && hi !== null && lo >= hi) {
    throw new Error(`Order key "${lo}" must sort before "${hi}"`);
  }
  if (n === 0) return [];

  const wanted = BigInt(n);
  let ell: number | undefined;
  let fallback: number | undefined;
  let length = 2;
  for (; length <= limit; length++) {
    const [start, end] = indexRange(lo, hi, length);
    if (end - start >= wanted * 4n) {
      ell = length;
      break;
    }
    if (fallback === undefined && end - start >= wanted) fallback = length;
  }
  ell ??= fallback;
  // The cap fallback: the shortest length that fits, whatever the limit. A few characters past
  // the longer bound always leave room, so this ends.
  while (ell === undefined) {
    const [start, end] = indexRange(lo, hi, length);
    if (end - start >= wanted) ell = length;
    length++;
  }

  const [start, end] = indexRange(lo, hi, ell);
  const bound = end - start > BigInt(MAX_RANDOM_BOUND) ? MAX_RANDOM_BOUND : Number(end - start);
  // Floyd's algorithm: n distinct indexes in [0, bound) from n draws.
  const chosen = new Set<number>();
  for (let j = bound - n; j < bound; j++) {
    const t = random(j + 1);
    if (!Number.isSafeInteger(t) || t < 0 || t > j) {
      throw new Error(`The random source returned ${t} for a bound of ${j + 1}`);
    }
    chosen.add(chosen.has(t) ? j : t);
  }
  const length_ = ell;
  return [...chosen].sort((a, b) => a - b).map((index) => keyAt(start + BigInt(index), length_));
}
