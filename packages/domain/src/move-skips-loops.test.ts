// PLAN-022 S10, SPEC-020 §4.3 item 2: a loop in the chain ends as absent, whatever was skipped on
// the way. The check for a loop comes before the check for a skipped element (M6, 2026-12-01).
import { describe, expect, it } from 'vitest';
import { resolveSkippedAnchors } from './move-skips.js';

describe('resolveSkippedAnchors with loops', () => {
  it('ends a chain that comes back to the element itself as absent, not as the element', () => {
    // A {after: B} is skipped and B {after: A} applies: B's anchor would be B itself.
    const result = resolveSkippedAnchors(
      [
        { id: 'A', position: { after: 'B' } },
        { id: 'B', position: { after: 'A' } },
      ],
      [0],
    );
    expect(result).toEqual([null, null]);
  });

  it('ends a loop through two skipped elements as absent', () => {
    const result = resolveSkippedAnchors(
      [
        { id: 'A', position: { before: 'B' } },
        { id: 'B', position: { before: 'C' } },
        { id: 'C', position: { before: 'A' } },
        { id: 'D', position: { before: 'A' } },
      ],
      [0, 1, 2],
    );
    expect(result).toEqual([null, null, null, null]);
  });

  it('treats an applied element that names itself as absent on that side', () => {
    const result = resolveSkippedAnchors([{ id: 'A', position: { after: 'A', before: 'F' } }], []);
    expect(result).toEqual([{ before: 'F' }]);
  });

  it('still follows a chain that has no loop', () => {
    const result = resolveSkippedAnchors(
      [
        { id: 'A', position: { after: 'X' } },
        { id: 'B', position: { after: 'A' } },
      ],
      [0],
    );
    expect(result).toEqual([null, { after: 'X' }]);
  });
});
