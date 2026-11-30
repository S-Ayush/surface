// PLAN-021 S2, SPEC-021 AC-25 (scope-check part): at any depth an `or` never excuses an id, and
// the clean-up never drops a condition silently (§4.4 items 4 and 6).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import { dropUnresolvable, viewScopeProblems } from './view-scope.js';
import { DES, ENG, scanLookups, UNKNOWN } from './view-scope-world.js';

type Leaf = 'public' | 'private' | 'unknown';
const VALUE: Record<Leaf, string> = { public: ENG.id, private: DES.id, unknown: UNKNOWN.team };

interface Tree {
  readonly leaves:
    readonly Leaf[] | { readonly group: 'and' | 'or'; readonly kids: readonly Tree[] };
}

const leafList = fc.array(fc.constantFrom<Leaf>('public', 'private', 'unknown'), {
  minLength: 1,
  maxLength: 3,
});
// Depth up to 8 levels of and/or, like FILTER_LIMITS.
const tree: fc.Arbitrary<Tree> = fc.letrec<{ node: Tree }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'medium', maxDepth: 7 },
    leafList.map((leaves) => ({ leaves })),
    fc
      .tuple(fc.constantFrom<'and' | 'or'>('and', 'or'), fc.array(tie('node'), { maxLength: 3 }))
      .map(([group, kids]) => ({ leaves: { group, kids } })),
  ),
})).node;

const toFilter = (t: Tree): Filter => {
  if (Array.isArray(t.leaves)) {
    return { field: 'team', op: 'in', value: (t.leaves as Leaf[]).map((l) => VALUE[l]) };
  }
  const { group, kids } = t.leaves as { group: 'and' | 'or'; kids: readonly Tree[] };
  const children = kids.map(toFilter);
  return group === 'and' ? { and: children } : { or: children };
};

const flat = (t: Tree): Leaf[] =>
  Array.isArray(t.leaves)
    ? (t.leaves as Leaf[])
    : (t.leaves as { kids: readonly Tree[] }).kids.flatMap(flat);

function countConditions(f: Filter): number {
  if ('and' in f) return f.and.reduce((n, c) => n + countConditions(c), 0);
  if ('or' in f) return f.or.reduce((n, c) => n + countConditions(c), 0);
  return 1;
}

describe('the scope check on nested trees (properties)', () => {
  it('refuses every private id at any depth, in a workspace view, whatever the groups', () => {
    fc.assert(
      fc.property(tree, (t) => {
        const filter = toFilter(t);
        const leaves = flat(t);
        const problems = viewScopeProblems(
          filter,
          null,
          { kind: 'workspace' },
          scanLookups([DES.id]),
        );
        const unknown = leaves.filter((l) => l === 'unknown').length;
        const priv = leaves.filter((l) => l === 'private').length;
        // Item 1 first: unknown ids are the only problems while any exist.
        expect(problems.length).toBe(unknown > 0 ? unknown : priv);
        expect(problems.every((p) => p.path.startsWith('filters'))).toBe(true);
        expect(new Set(problems.map((p) => p.path)).size).toBe(problems.length);
      }),
      propertyParameters({ seed: 21_111, numRuns: 400 }, { full: true }),
    );
  });

  it('keeps every condition when it cleans up, and flags each one it leaves without values', () => {
    fc.assert(
      fc.property(tree, (t) => {
        const filter = toFilter(t);
        const result = dropUnresolvable(filter, null, scanLookups([]));
        const out = result.filters;
        expect(out).not.toBeNull();
        if (out === null) return;
        expect(countConditions(out)).toBe(countConditions(filter));
        const leaves = flat(t);
        // Private ids are invisible to this actor, so they go like unknown ones.
        const stale = leaves.filter((l) => l !== 'public').length;
        expect(result.removed).toBe(stale);
        // The result passes the check unless a condition was left without values (and then it
        // has nothing to check either): no value is ever dropped without being counted.
        expect(viewScopeProblems(out, null, { kind: 'personal' }, scanLookups([]))).toEqual([]);
        const emptied = JSON.stringify(out).split('"value":[]').length - 1;
        expect(result.emptyConditions.length).toBe(emptied);
      }),
      propertyParameters({ seed: 21_112, numRuns: 400 }, { full: true }),
    );
  });

  it('is the identity when nothing is stale', () => {
    fc.assert(
      fc.property(tree, (t) => {
        fc.pre(flat(t).every((l) => l === 'public'));
        const filter = toFilter(t);
        const result = dropUnresolvable(filter, null, scanLookups([]));
        expect(result.filters).toEqual(filter);
        expect(result.removed).toBe(0);
        expect(result.note).toBeUndefined();
      }),
      propertyParameters({ seed: 21_113, numRuns: 200 }),
    );
  });
});
