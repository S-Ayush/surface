/**
 * The draw behind `keysBetween` (SPEC-020 §4.2, D19), kept apart so its limit can be tested with an
 * injected source and no huge `n`. Not exported from the package index.
 */

/** The most `random(bound)` can be asked for: Node 24's `crypto.randomInt` fails at 2^48. */
export const MAX_RANDOM_BOUND = 2 ** 48 - 1;

/**
 * `n` distinct indexes from `[0, room)`, ascending, by Floyd's algorithm: `n` draws, no rejection
 * loop. Uniform over all `room` indexes, so when `room` is above `MAX_RANDOM_BOUND` it throws
 * instead of sampling only some of them.
 */
export function sampleIndexes(
  room: bigint,
  n: number,
  random: (bound: number) => number,
): number[] {
  if (room > BigInt(MAX_RANDOM_BOUND)) {
    throw new Error(
      `Too many order keys fit between the bounds (${room}): the random source takes a range below 2^48`,
    );
  }
  const bound = Number(room);
  const chosen = new Set<number>();
  for (let j = bound - n; j < bound; j++) {
    const t = random(j + 1);
    if (!Number.isSafeInteger(t) || t < 0 || t > j) {
      throw new Error(`The random source returned ${t} for a bound of ${j + 1}`);
    }
    chosen.add(chosen.has(t) ? j : t);
  }
  return [...chosen].sort((a, b) => a - b);
}
