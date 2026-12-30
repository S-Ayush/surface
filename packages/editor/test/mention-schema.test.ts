// PLAN-041 S1: the mention node in the document schema (SPEC-041 §4; AC-6, AC-9, AC-10, E-7).
import { EMPTY_DOC, type DocNodeJSON, type MentionLabel } from '@surface/domain';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DocView } from '../src/DocView.js';
import {
  docHasContent,
  docMentions,
  docToMarkdown,
  docToText,
  markdownToDoc,
  validateDoc,
} from '../src/schema/index.js';

const USER = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';
const ISSUE = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7c';

const mention = (kind: string, id: string): DocNodeJSON => ({
  type: 'mention',
  attrs: { kind, id },
});
const paragraph = (...content: DocNodeJSON[]): DocNodeJSON => ({ type: 'paragraph', content });
const docOf = (...content: DocNodeJSON[]): DocNodeJSON => ({ type: 'doc', content });
const text = (value: string): DocNodeJSON => ({ type: 'text', text: value });

/** Version 1 documents as they were stored: every node and mark of the old schema. */
const VERSION_1: readonly DocNodeJSON[] = [
  EMPTY_DOC,
  docOf(
    { type: 'heading', attrs: { level: 2 }, content: [text('Title @ana ENG-42')] },
    paragraph(
      { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
      { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://x.io' } }] },
      { type: 'hardBreak' },
      { type: 'file', attrs: { src: `/files/${USER}`, name: 'a.txt' } },
    ),
    {
      type: 'taskList',
      content: [{ type: 'taskItem', attrs: { checked: true }, content: [paragraph(text('x'))] }],
    },
    { type: 'codeBlock', attrs: { language: 'js' }, content: [text('@ana')] },
    { type: 'horizontalRule' },
  ),
];

describe('version 1 documents under schema version 2 (AC-10, E-7)', () => {
  it('validate unchanged, so no row is rewritten', () => {
    for (const doc of VERSION_1) expect(validateDoc(doc)).toEqual({ ok: true, doc });
  });

  it('render without any mention', () => {
    for (const doc of VERSION_1) {
      expect(renderToStaticMarkup(createElement(DocView, { doc }))).not.toContain(
        'surface-doc-mention',
      );
    }
  });
});

describe('the mention node (SPEC-041 §4.1)', () => {
  it('is valid for each of the four kinds, a document included', () => {
    for (const kind of ['user', 'issue', 'project', 'document']) {
      const doc = docOf(paragraph(mention(kind, ISSUE)));
      expect(validateDoc(doc)).toEqual({ ok: true, doc });
    }
  });

  it.each([
    ['another kind', { kind: 'team', id: ISSUE }],
    ['an upper case id', { kind: 'issue', id: ISSUE.toUpperCase() }],
    ['an identifier for an id', { kind: 'issue', id: 'ENG-42' }],
    ['no id', { kind: 'issue' }],
    ['a label', { kind: 'issue', id: ISSUE, label: 'ENG-42' }],
  ])('refuses %s', (_, attrs) => {
    expect(validateDoc(docOf(paragraph({ type: 'mention', attrs }))).ok).toBe(false);
  });

  it('drops marks on a mention', () => {
    const marked = { ...mention('user', USER), marks: [{ type: 'bold' }] };
    expect(validateDoc(docOf(paragraph(marked)))).toEqual({
      ok: true,
      doc: docOf(paragraph(mention('user', USER))),
    });
  });

  it('cannot be in a code block', () => {
    const doc = docOf({ type: 'codeBlock', content: [mention('user', USER)] });
    expect(validateDoc(doc).ok).toBe(false);
  });

  it('lists each distinct mention once, of every kind', () => {
    const doc = docOf(
      paragraph(mention('issue', ISSUE), mention('user', USER), mention('issue', ISSUE)),
    );
    expect(docMentions(doc)).toEqual([
      { kind: 'issue', id: ISSUE },
      { kind: 'user', id: USER },
    ]);
  });
});

describe('no stored label (AC-6)', () => {
  it('drops the label of a Markdown mention, whatever it claims', () => {
    const doc = markdownToDoc(`[CANARY-9 secret title](surface:issue/${ISSUE})`);
    expect(doc).toEqual(docOf(paragraph(mention('issue', ISSUE))));
    expect(JSON.stringify(doc)).not.toContain('CANARY');
  });

  it.each([
    `[x](surface:team/${ISSUE})`,
    `[x](surface:issue/ENG-42)`,
    `[x](surface:issue/${ISSUE}/edit)`,
    `<surface:issue/${ISSUE}>`,
  ])('keeps %s as text', (markdown) => {
    expect(docMentions(markdownToDoc(markdown))).toEqual([]);
  });
});

describe('text and emptiness (SPEC-041 §4.2)', () => {
  const doc = docOf(paragraph(text('Ask '), mention('user', USER), mention('issue', ISSUE)));
  const users: MentionLabel = ({ kind }) => (kind === 'user' ? '@ana' : null);

  it('adds only what the resolver says of a mention', () => {
    expect(docToText(doc)).toBe('Ask ');
    expect(docToText(doc, users)).toBe('Ask @ana');
  });

  it('writes a fallback label in Markdown where the reader may see nothing', () => {
    expect(docToMarkdown(doc, users)).toBe(
      `Ask [@ana](surface:user/${USER})[Inaccessible issue](surface:issue/${ISSUE})`,
    );
    expect(docToMarkdown(doc)).toContain('[Unknown user]');
  });

  it('counts a mention as content, and an empty document as none (AC-9)', () => {
    expect(docHasContent(docOf(paragraph(mention('user', USER))))).toBe(true);
    expect(docHasContent(EMPTY_DOC)).toBe(false);
    expect(docHasContent(docOf(paragraph(text('  '))))).toBe(false);
  });

  it('renders a mention as its fallback, with no link', () => {
    const html = renderToStaticMarkup(createElement(DocView, { doc }));
    expect(html).toContain(
      '<span class="surface-doc-mention" data-type="mention" data-kind="issue" ' +
        `data-id="${ISSUE}">Inaccessible issue</span>`,
    );
    expect(html).not.toContain('<a');
  });
});
