// PLAN-020 S3, SPEC-020 AC-33 (property half): for any skip or rejection pattern, the applied
// issues keep the selection's order and stay together directly above (or after) the anchor, and
// no patch names an issue of an earlier chunk.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { column, runBlock, seeded } from '../test/move-sim.js';
import { blockPositions, positionFor } from './move-anchors.js';

const scenario = fc.record({
  count: fc.integer({ min: 1, max: 40 }),
  chunkSize: fc.integer({ min: 1, max: 9 }),
  kind: fc.constantFrom('both', 'up', 'down', 'none'),
  skipMask: fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
  rejectMask: fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }),
  hidden: fc.boolean(),
  seed: fc.nat(),
});

describe('block moves with any skip or rejection pattern (AC-33)', () => {
  it('keep the applied issues in selection order, together, directly against the anchor', () => {
    fc.assert(
      fc.property(scenario, ({ count, chunkSize, kind, skipMask, rejectMask, hidden, seed }) => {
        const ids = Array.from({ length: count }, (_, i) => `s${i}`);
        const up = kind === 'both' || kind === 'up' ? 'up' : null;
        const down = kind === 'both' || kind === 'down' ? 'down' : null;
        const skipped = new Set(ids.filter((_, i) => skipMask[i] === true));
        const rejected = new Set(
          Array.from({ length: Math.ceil(count / chunkSize) }, (_, i) => i).filter(
            (i) => rejectMask[i] === true,
          ),
        );
        // The accepted limit D20: a skipped first issue in an empty column.
        fc.pre(!(up === null && down === null && skipped.has('s0')));

        const start = [
          'o1',
          ...ids,
          ...(up === null ? [] : ['up']),
          'Z',
          ...(hidden ? ['H'] : []),
          ...(down === null ? [] : ['down']),
          'tail',
        ];
        const run = runBlock(start, ids, { up, down }, chunkSize, {
          skipped,
          rejected,
          random: seeded(seed),
        });
        const members = new Set([...run.applied, ...(up ? [up] : []), ...(down ? [down] : [])]);
        expect(column(run.list, members)).toEqual([
          ...(up ? [up] : []),
          ...run.applied,
          ...(down ? [down] : []),
        ]);
        // Nothing lost or duplicated.
        expect([...run.list].sort()).toEqual([...start].sort());
      }),
      propertyParameters({ numRuns: 1500, seed: 20_030_011 }),
    );
  });

  it('never name an issue of an earlier chunk, nor a moved issue other than the previous one', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 1, max: 9 }),
        fc.constantFrom('both', 'up', 'down', 'none'),
        (count, chunkSize, kind) => {
          const ids = Array.from({ length: count }, (_, i) => `s${i}`);
          const up = kind === 'both' || kind === 'up' ? 'up' : null;
          const down = kind === 'both' || kind === 'down' ? 'down' : null;
          for (const chunk of blockPositions(ids, { up, down }, chunkSize)) {
            const own = new Set(chunk.patches.map((p) => p.id));
            chunk.patches.forEach(({ id, position }, i) => {
              const previous = chunk.patches[i - 1]?.id;
              for (const named of [position?.after, position?.before]) {
                if (named === undefined || named === up || named === down) continue;
                // The only moved issue a patch may name is the one just before it in its chunk,
                // or the block's first issue in an empty column (it keeps its key).
                const isAnchor = up === null && down === null && named === 's0';
                expect(own.has(named) ? named === previous : isAnchor, `${id} names ${named}`).toBe(
                  true,
                );
                expect(named).not.toBe(id);
              }
            });
          }
        },
      ),
      propertyParameters({ numRuns: 300, seed: 20_030_012 }),
    );
  });
});

describe('positionFor (AC-31 property)', () => {
  it('never names a moved issue and is the nearest unmoved row on each side', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { maxLength: 12 }),
        fc.nat({ max: 12 }),
        fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e')),
        (rows, lineSeed, moved) => {
          const at = lineSeed % (rows.length + 1);
          const line = at;
          const { up, down } = positionFor(rows, line, moved);
          expect(moved).not.toContain(up);
          expect(moved).not.toContain(down);
          const above = rows.slice(0, at).filter((id) => !moved.includes(id));
          const below = rows.slice(at).filter((id) => !moved.includes(id));
          expect(up).toBe(above[above.length - 1] ?? null);
          expect(down).toBe(below[0] ?? null);
        },
      ),
      propertyParameters({ numRuns: 400, seed: 20_030_013 }),
    );
  });
});
