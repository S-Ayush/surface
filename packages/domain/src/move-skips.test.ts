// PLAN-020 S3, SPEC-020 §4.3 item 2: the skip rule. AC-11 (block with skips), E40.
import { describe, expect, it } from 'vitest';
import { resolveSkippedAnchors, type PositionPatch } from './move-skips.js';

/** `S1 {after: X, before: F}`, `S2 {after: S1, before: F}`, … as a bulk call sends them. */
function chain(count: number, first: { after?: string } = { after: 'X' }): PositionPatch[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `S${i + 1}`,
    position: {
      ...(i === 0 ? first : { after: `S${i}` }),
      before: 'F',
    },
  }));
}

describe('resolveSkippedAnchors', () => {
  it('changes nothing when nothing is skipped', () => {
    expect(resolveSkippedAnchors(chain(3), [])).toEqual([
      { after: 'X', before: 'F' },
      { after: 'S1', before: 'F' },
      { after: 'S2', before: 'F' },
    ]);
  });

  it('skipping the first issue gives S2 the first one’s own after (E40)', () => {
    expect(resolveSkippedAnchors(chain(4), [0])).toEqual([
      null,
      { after: 'X', before: 'F' },
      { after: 'S2', before: 'F' },
      { after: 'S3', before: 'F' },
    ]);
  });

  it('gives {before} alone when the skipped first issue had no after', () => {
    expect(resolveSkippedAnchors(chain(3, {}), [0])[1]).toEqual({ before: 'F' });
  });

  it('skipping a middle issue chains the next one to the one before it', () => {
    expect(resolveSkippedAnchors(chain(4), [1])).toEqual([
      { after: 'X', before: 'F' },
      null,
      { after: 'S1', before: 'F' },
      { after: 'S3', before: 'F' },
    ]);
  });

  it('skipping the last issue changes nothing for the others', () => {
    expect(resolveSkippedAnchors(chain(4), [3])).toEqual([
      { after: 'X', before: 'F' },
      { after: 'S1', before: 'F' },
      { after: 'S2', before: 'F' },
      null,
    ]);
  });

  it('follows a chain of skipped elements, on each side', () => {
    expect(resolveSkippedAnchors(chain(5), [0, 1, 2])[3]).toEqual({ after: 'X', before: 'F' });
    const reverse: PositionPatch[] = [
      { id: 'A', position: { before: 'B' } },
      { id: 'B', position: { before: 'C' } },
      { id: 'C', position: { before: 'Z' } },
    ];
    expect(resolveSkippedAnchors(reverse, [1, 2])[0]).toEqual({ before: 'Z' });
  });

  it('ends a loop as absent', () => {
    const loop: PositionPatch[] = [
      { id: 'A', position: { after: 'B' } },
      { id: 'B', position: { after: 'A' } },
      { id: 'C', position: { after: 'A', before: 'F' } },
    ];
    expect(resolveSkippedAnchors(loop, [0, 1])).toEqual([null, null, { before: 'F' }]);
  });

  it('ends a chain whose last link names nothing as absent', () => {
    const patches: PositionPatch[] = [
      { id: 'A', position: null },
      { id: 'B', position: { after: 'A' } },
      { id: 'C', position: { after: 'B' } },
    ];
    expect(resolveSkippedAnchors(patches, [0, 1])).toEqual([null, null, null]);
  });

  it('leaves neighbours that are not elements of the call alone', () => {
    expect(resolveSkippedAnchors([{ id: 'A', position: { after: 'X', before: 'F' } }], [])).toEqual(
      [{ after: 'X', before: 'F' }],
    );
  });

  it('treats an invisible skipped element exactly like an unknown one (AC-11)', () => {
    // The rule only sees the input as given, so the reason for a skip never reaches it.
    const patches = chain(4);
    expect(resolveSkippedAnchors(patches, [1])).toEqual(
      resolveSkippedAnchors(patches, new Set([1])),
    );
  });

  it('gives null for an element with no position at all', () => {
    expect(resolveSkippedAnchors([{ id: 'A' }, { id: 'B', position: {} }], [])).toEqual([
      null,
      null,
    ]);
  });
});
