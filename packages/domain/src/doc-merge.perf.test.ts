// SPEC-045 §10: `mergeDocs` on three 200 KB documents stays under 50 ms. Deep tier only.
import { describe, expect, it } from 'vitest';
import { mergeDocs } from './doc-merge.js';
import { DOC_MAX_BYTES, docJsonBytes, type DocNodeJSON } from './doc.js';

const paragraph = (text: string): DocNodeJSON => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

describe('mergeDocs performance', () => {
  it('merges three 200 KB documents in under 50 ms', () => {
    const blocks = Array.from({ length: 1000 }, (_, i) => paragraph(`${i} ${'x'.repeat(120)}`));
    const edit = (offset: number): DocNodeJSON => ({
      type: 'doc',
      content: blocks.map((b, i) => (i % 20 === offset ? paragraph(`edited ${i}`) : b)),
    });
    const base: DocNodeJSON = { type: 'doc', content: blocks };
    const mine = edit(0);
    const theirs = edit(10);
    expect(docJsonBytes(base)).toBeLessThanOrEqual(DOC_MAX_BYTES.description);

    const start = Date.now();
    const result = mergeDocs(base, mine, theirs);
    expect(Date.now() - start).toBeLessThan(50);
    expect(result.kind).toBe('clean');
  });
});
