// SPEC-045 AC-3: the laws of `mergeDocs`. That every result is a valid document is checked where
// the editor schema is: `packages/editor/test/doc-merge.prop.test.ts`.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mergeDocs, resolveMerge } from './doc-merge.js';
import { sameDocJson, type DocNodeJSON } from './doc.js';

// A small alphabet, so repeated blocks (which make a diff ambiguous) are common.
const text = fc.constantFrom('a', 'b', 'c', 'd', 'e');
const paragraph = text.map((t): DocNodeJSON => ({
  type: 'paragraph',
  content: [{ type: 'text', text: t }],
}));
const item = fc
  .tuple(paragraph, fc.boolean())
  .map(([p, checked]): DocNodeJSON => ({ type: 'taskItem', attrs: { checked }, content: [p] }));
const list = fc
  .array(item, { minLength: 1, maxLength: 4 })
  .map((content): DocNodeJSON => ({ type: 'taskList', content }));
const block = fc.oneof({ weight: 3, arbitrary: paragraph }, { weight: 1, arbitrary: list });
const doc = fc
  .array(block, { maxLength: 8 })
  .map((content): DocNodeJSON => ({ type: 'doc', content }));

const holds = (blocks: readonly DocNodeJSON[] | undefined, wanted: DocNodeJSON) =>
  (blocks ?? []).some((b) => sameDocJson(b, wanted));

const parameters = propertyParameters({ numRuns: 1000, seed: 4503 });

describe('mergeDocs (property)', { timeout: 60_000 }, () => {
  it('gives the other side when one side is unchanged', () => {
    fc.assert(
      fc.property(doc, doc, (base, other) => {
        for (const result of [mergeDocs(base, other, base), mergeDocs(base, base, other)]) {
          expect(result.kind).toBe('clean');
          if (result.kind === 'clean') expect(sameDocJson(result.doc, other)).toBe(true);
        }
      }),
      parameters,
    );
  });

  it('gives the same clean result with the sides swapped', () => {
    fc.assert(
      fc.property(doc, doc, doc, (base, mine, theirs) => {
        const one = mergeDocs(base, mine, theirs);
        const two = mergeDocs(base, theirs, mine);
        expect(two.kind).toBe(one.kind);
        if (one.kind === 'clean' && two.kind === 'clean') {
          expect(sameDocJson(one.doc, two.doc)).toBe(true);
        }
      }),
      parameters,
    );
  });

  it('keeps every paragraph either side added in a clean result, and in "Both"', () => {
    const paragraphs = fc
      .array(paragraph, { maxLength: 8 })
      .map((content): DocNodeJSON => ({ type: 'doc', content }));
    fc.assert(
      fc.property(paragraphs, paragraphs, paragraphs, (base, mine, theirs) => {
        const result = mergeDocs(base, mine, theirs);
        const merged = result.kind === 'clean' ? result.doc : resolveMerge(result.parts);
        for (const side of [mine, theirs]) {
          for (const added of side.content ?? []) {
            if (!holds(base.content, added)) expect(holds(merged.content, added)).toBe(true);
          }
        }
      }),
      parameters,
    );
  });
});
