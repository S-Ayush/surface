// SPEC-045 AC-3: every result of merging two valid documents is a valid document, clean or
// resolved with any choice (the size and file limits are the saver's to check).
import { mergeDocs, resolveMerge, type DocNodeJSON } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateDoc } from '../src/schema/index.js';
import { doc, propertyOptions } from './support/arbitraries.js';

/** `base` with blocks dropped, taken from `other`, or both. */
const edited = (base: DocNodeJSON, other: DocNodeJSON) =>
  fc
    .array(fc.constantFrom('keep', 'drop', 'replace', 'add'), { minLength: 8, maxLength: 8 })
    .map((steps): DocNodeJSON => {
      const spare = other.content ?? [];
      const content = (base.content ?? []).flatMap((block, i) => {
        const step = steps[i % steps.length];
        const next = spare[i % Math.max(spare.length, 1)] ?? block;
        if (step === 'drop') return [];
        if (step === 'replace') return [next];
        return step === 'add' ? [block, next] : [block];
      });
      return { type: 'doc', content: content.length === 0 ? spare : content };
    });

const sides = fc
  .tuple(doc, doc, doc)
  .chain(([base, a, b]) => fc.tuple(fc.constant(base), edited(base, a), edited(base, b)));

describe('mergeDocs on schema documents (property)', { timeout: 60_000 }, () => {
  it('always gives a valid document', () => {
    fc.assert(
      fc.property(
        sides,
        fc.array(fc.constantFrom('theirs', 'mine', 'both'), { maxLength: 8 }),
        ([base, mine, theirs], choices) => {
          fc.pre([base, mine, theirs].every((d) => validateDoc(d).ok));
          const result = mergeDocs(base, mine, theirs);
          const out = result.kind === 'clean' ? result.doc : resolveMerge(result.parts, choices);
          const checked = validateDoc(out);
          // The file limit is the one rule a merge of valid documents can break.
          if (!checked.ok) {
            expect(checked.problems.map((p) => p.path)).toEqual([[]]);
          }
        },
      ),
      propertyOptions,
    );
  });
});
