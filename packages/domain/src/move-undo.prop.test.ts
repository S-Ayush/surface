// PLAN-020 S3, SPEC-020 AC-27 and AC-30 (pure halves): a move then its inverse restores each moved
// issue's predecessor and successor among the held issues, and "changed since" by recorded
// neighbours compares places, never keys.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { fakeStore, place, seeded } from '../test/move-sim.js';
import { isStillPlaced, placedNeighbours, positionInverses, preOrderRuns } from './move-undo.js';

const scenario = fc.record({
  size: fc.integer({ min: 1, max: 30 }),
  movedMask: fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
  appliedMask: fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
  /** Where each moved issue lands, as an index into the list left after taking them out. */
  targets: fc.array(fc.nat(), { minLength: 30, maxLength: 30 }),
  chunkSize: fc.integer({ min: 1, max: 6 }),
  seed: fc.nat(),
});

describe('a move then its inverse (AC-27)', () => {
  it('restores each moved issue’s predecessor and successor, whole or narrowed', () => {
    fc.assert(
      fc.property(scenario, ({ size, movedMask, appliedMask, targets, chunkSize, seed }) => {
        const before = Array.from({ length: size }, (_, i) => `i${i}`);
        const moved = before.filter((_, i) => movedMask[i] === true);
        fc.pre(moved.length > 0);
        // The part of the action that applied (the rest was skipped, E42).
        const applied = moved.filter((_, i) => appliedMask[i] === true);

        // The forward: each applied issue is taken out and put at an arbitrary place.
        const forward = before.filter((id) => !applied.includes(id));
        applied.forEach((id, i) => forward.splice((targets[i] ?? 0) % (forward.length + 1), 0, id));

        const store = fakeStore(before);
        const rows = moved.flatMap((id) => store.get(id) ?? []);
        const patches = positionInverses(preOrderRuns(rows, store.read), applied, chunkSize);
        expect(patches.map((p) => p.id)).toEqual(before.filter((id) => applied.includes(id)));

        const restored = [...forward];
        const random = seeded(seed);
        for (const { id, position } of patches) place(restored, id, position, random);
        expect(restored).toEqual(before);
      }),
      propertyParameters({ numRuns: 1500, seed: 20_030_031 }),
    );
  });
});

describe('"changed since" by recorded neighbours (AC-30)', () => {
  it('equals a plain check of the order, and survives a re-key and other issues loading', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 20 }),
        fc.integer({ min: 0, max: 19 }),
        fc.shuffledSubarray(
          Array.from({ length: 20 }, (_, i) => i),
          { minLength: 3 },
        ),
        fc.nat({ max: 5 }),
        (size, pick, shuffled, extra) => {
          const ids = Array.from({ length: size }, (_, i) => `i${i}`);
          const issue = ids[pick % size] ?? 'i0';
          const store = fakeStore(ids);
          const placed = placedNeighbours(issue, [issue], store.read);

          // 1. Nothing moved: unchanged, and a re-key (same order, other keys) changes nothing.
          expect(isStillPlaced(issue, placed, store.get)).toBe(true);
          const rekeyed = (id: string) => {
            const at = ids.indexOf(id);
            return at < 0 ? null : { id, sortOrder: `z${String(at * 7 + 3).padStart(8, '0')}` };
          };
          expect(isStillPlaced(issue, placed, rekeyed)).toBe(true);

          // 2. Other issues load between the neighbours: unchanged.
          const withMore = [...ids];
          for (let i = 0; i < extra; i++) withMore.splice(((pick + i) % size) + 1, 0, `new${i}`);
          expect(isStillPlaced(issue, placed, fakeStore(withMore).get)).toBe(true);

          // 3. After any reordering, it is changed exactly when the issue left its neighbours.
          const order = shuffled.filter((i) => i < size).map((i) => `i${i}`);
          const rest = ids.filter((id) => !order.includes(id));
          const reordered = [...order, ...rest];
          const at = (id: string): number => reordered.indexOf(id);
          const expected =
            (placed.prev === null || at(placed.prev) < at(issue)) &&
            (placed.next === null || at(issue) < at(placed.next));
          expect(isStillPlaced(issue, placed, fakeStore(reordered).get)).toBe(expected);
        },
      ),
      propertyParameters({ numRuns: 600, seed: 20_030_032 }),
    );
  });
});
