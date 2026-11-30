// PLAN-020 S3, SPEC-020 §4.3 item 2, AC-11, E40: whichever elements of a chained block the server
// skips, the others keep their order and stay together, and nothing names a skipped element.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { place, seeded } from '../test/move-sim.js';
import { resolveSkippedAnchors, type PositionPatch } from './move-skips.js';

describe('resolveSkippedAnchors (properties)', () => {
  it('never names a skipped element, and keeps the applied ones in order together', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
        fc.boolean(),
        fc.nat(),
        (count, mask, hasAfter, seed) => {
          const random = seeded(seed);
          const ids = Array.from({ length: count }, (_, i) => `S${i}`);
          const patches: PositionPatch[] = ids.map((id, i) => ({
            id,
            position: {
              ...(i > 0 ? { after: `S${i - 1}` } : hasAfter ? { after: 'X' } : {}),
              before: 'F',
            },
          }));
          const skipped = ids.flatMap((_, i) => (mask[i] === true ? [i] : []));
          const resolved = resolveSkippedAnchors(patches, skipped);

          const list = ['X', ...ids, 'Y', 'F'];
          const applied: string[] = [];
          ids.forEach((id, i) => {
            const position = resolved[i] ?? null;
            if (mask[i] === true) {
              expect(position).toBeNull();
              return;
            }
            for (const named of [position?.after, position?.before]) {
              expect(skipped.map((s) => ids[s])).not.toContain(named);
            }
            // The block hangs off X (or, without an `after`, F): place it as the server does.
            place(list, id, position ?? (hasAfter ? { after: 'X' } : { before: 'F' }), random);
            applied.push(id);
          });
          // The applied issues keep the selection's order, below F's gap and above X (a random
          // slot between two anchors can put rows of the gap between them, so they are not
          // required to touch; the chains of the block tests in `move-anchors` cover that).
          const positions = applied.map((id) => list.indexOf(id));
          expect(positions).toEqual([...positions].sort((a, b) => a - b));
          for (const at of positions) {
            expect(at).toBeLessThan(list.indexOf('F'));
            if (hasAfter) expect(at).toBeGreaterThan(list.indexOf('X'));
          }
        },
      ),
      propertyParameters({ numRuns: 600, seed: 20_030_021 }),
    );
  });

  it('ends any loop as absent and never loops forever', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 7 }), { minLength: 1, maxLength: 8 }),
        fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
        (links, mask) => {
          // Element i names element links[i] as its `after`: arbitrary graphs, loops included.
          const patches: PositionPatch[] = links.map((target, i) => ({
            id: `E${i}`,
            position: { after: `E${target}` },
          }));
          const skipped = links.flatMap((_, i) => (mask[i] === true ? [i] : []));
          const resolved = resolveSkippedAnchors(patches, skipped);
          expect(resolved).toHaveLength(patches.length);
          resolved.forEach((position, i) => {
            if (position?.after !== undefined) {
              // What is named is an applied element, never a skipped one.
              expect(skipped).not.toContain(Number(position.after.slice(1)));
            }
            if (mask[i] === true) expect(position).toBeNull();
          });
        },
      ),
      propertyParameters({ numRuns: 400, seed: 20_030_022 }),
    );
  });
});
