// PLAN-020 S3, SPEC-020 §4.3 item 2, AC-11, E40: whichever elements of a chained block the server
// skips, the others keep their order and stay together, and nothing names a skipped element.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { place } from '../test/move-sim.js';
import { resolveSkippedAnchors, type PositionPatch } from './move-skips.js';

describe('resolveSkippedAnchors (properties)', () => {
  it('never names a skipped element, and keeps the applied ones in order together', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }),
        fc.boolean(),
        (count, mask, hasAfter) => {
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
            place(list, id, position ?? (hasAfter ? { after: 'X' } : { before: 'F' }));
            applied.push(id);
          });
          // The applied issues are consecutive and in selection order directly before F, or
          // directly after X, never split by an issue of the call that wasn't applied.
          const first = list.indexOf(applied[0] ?? 'X');
          if (applied.length > 0) {
            expect(list.slice(first, first + applied.length)).toEqual(applied);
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
