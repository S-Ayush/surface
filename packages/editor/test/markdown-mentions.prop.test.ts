// PLAN-041 S1: Markdown keeps every mention (SPEC-041 §4.3; AC-7).
import type { DocNodeJSON, MentionLabel } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  docMentions,
  docToMarkdown,
  markdownToDoc,
  normalize,
} from '../src/schema/index.js';
import { doc, propertyOptions, text } from './support/arbitraries.js';

/** Labels that are hard to write as Markdown, as titles and project names can be. */
const labels = fc.option(text, { nil: undefined });

describe('Markdown round trip with mentions (AC-7)', () => {
  it('gives the same document back, whatever the labels', () => {
    fc.assert(
      fc.property(doc, labels, (value: DocNodeJSON, label) => {
        const resolve: MentionLabel = () => label;
        const normalized = normalize(value);
        const back = markdownToDoc(docToMarkdown(value, resolve));
        expect(back).toEqual(normalized);
        expect(docMentions(back)).toEqual(docMentions(normalized));
      }),
      propertyOptions,
    );
  });
});
