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

const mention = (n: number): DocNodeJSON => ({
  type: 'mention',
  attrs: { kind: 'user', id: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}` },
});

/** The document with `node` at the end of its `at`-th paragraph. */
function mentioning(source: DocNodeJSON, at: number, node: DocNodeJSON): DocNodeJSON {
  const content = source.content ?? [];
  const paragraphs = content.flatMap((block, i) => (block.type === 'paragraph' ? [i] : []));
  const target = paragraphs[at % Math.max(paragraphs.length, 1)];
  return {
    type: 'doc',
    content: content.map((block, i) =>
      i === target ? { ...block, content: [...(block.content ?? []), node] } : block,
    ),
  };
}

const mentionsIn = (node: DocNodeJSON): string[] =>
  node.type === 'mention'
    ? [String(node.attrs?.['id'])]
    : (node.content ?? []).flatMap(mentionsIn);

describe('mergeDocs on schema documents (property)', { timeout: 60_000 }, () => {
  it('keeps the mentions each side adds, and invents none (SPEC-041)', () => {
    fc.assert(
      fc.property(doc, fc.nat(), fc.nat(), (base, at, other) => {
        const mine = mentioning(base, at, mention(1));
        const theirs = mentioning(base, other, mention(2));
        fc.pre([base, mine, theirs].every((d) => validateDoc(d).ok));
        fc.pre((base.content ?? []).some((block) => block.type === 'paragraph'));
        const result = mergeDocs(base, mine, theirs);
        const out = result.kind === 'clean' ? result.doc : resolveMerge(result.parts, ['both']);
        expect(validateDoc(out).ok).toBe(true);
        const found = mentionsIn(out);
        if (result.kind === 'clean') {
          expect(found).toContain(mention(1).attrs?.['id']);
          expect(found).toContain(mention(2).attrs?.['id']);
        }
        const known = new Set([base, mine, theirs].flatMap(mentionsIn));
        expect(found.every((id) => known.has(id))).toBe(true);
      }),
      propertyOptions,
    );
  });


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
