// SPEC-030 AC-4, INV-09: no sequence of accepted parent changes makes a cycle or a depth over 10.
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import {
  MAX_PARENT_DEPTH,
  ancestorChain,
  descendantLevels,
  parentChangeProblem,
  parentChangeProblemIn,
  parentScopeAllows,
} from './parent-tree.js';

const chain = (length: number): Map<string, string | null> =>
  new Map(
    Array.from({ length }, (_, i) => [`i${String(i)}`, i === 0 ? null : `i${String(i - 1)}`]),
  );

describe('parent rules', () => {
  it('refuses an issue as its own parent', () => {
    expect(parentChangeProblemIn(chain(2), 'i0', 'i0')).toBe('self');
  });

  it('refuses a descendant as the parent', () => {
    expect(parentChangeProblemIn(chain(4), 'i0', 'i3')).toBe('cycle');
    expect(parentChangeProblemIn(chain(4), 'i2', 'i3')).toBe('cycle');
  });

  it('allows a depth of 10 and refuses 11', () => {
    const tree = chain(MAX_PARENT_DEPTH + 1);
    tree.set('new', null);
    expect(parentChangeProblemIn(tree, 'new', `i${String(MAX_PARENT_DEPTH - 1)}`)).toBeUndefined();
    expect(parentChangeProblemIn(tree, 'new', `i${String(MAX_PARENT_DEPTH)}`)).toBe('tooDeep');
  });

  it('counts the moved issue’s own sub-issues against the depth', () => {
    expect(parentChangeProblem('x', ['a', 'b', 'c'], 7)).toBeUndefined();
    expect(parentChangeProblem('x', ['a', 'b', 'c'], 8)).toBe('tooDeep');
  });

  it('always allows removing the parent', () => {
    expect(parentChangeProblemIn(chain(3), 'i2', null)).toBeUndefined();
  });

  it('ends on data that already loops', () => {
    const loop = new Map([
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(ancestorChain(loop, 'a')).toEqual(['a', 'b']);
    expect(descendantLevels(loop, 'a')).toEqual([['b']]);
  });

  it('allows a parent from the same team or a public team only', () => {
    expect(parentScopeAllows('a', { id: 'a', private: true })).toBe(true);
    expect(parentScopeAllows('a', { id: 'b', private: false })).toBe(true);
    expect(parentScopeAllows('a', { id: 'b', private: true })).toBe(false);
  });
});

describe('parent tree (properties)', () => {
  it('has no cycle and no depth over the limit after any sequence of accepted changes', () => {
    const size = 16;
    const node = fc.nat(size - 1).map((n) => `n${String(n)}`);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(node, fc.option(node, { freq: 8 })), { maxLength: 120 }),
        (changes) => {
          const parents = new Map<string, string | null>(
            Array.from({ length: size }, (_, i) => [`n${String(i)}`, null]),
          );
          for (const [issue, parent] of changes) {
            if (parentChangeProblemIn(parents, issue, parent) === undefined) {
              parents.set(issue, parent);
            }
            for (const id of parents.keys()) {
              const up = ancestorChain(parents, id);
              const root = up.at(-1);
              expect(root !== undefined && parents.get(root) === null).toBe(true);
              expect(up.length - 1).toBeLessThanOrEqual(MAX_PARENT_DEPTH);
            }
          }
        },
      ),
      propertyParameters({ seed: 30_004, numRuns: 300 }),
    );
  });
});
