// PLAN-041 S2: plain `@handle` and `ENG-42` in Markdown input (SPEC-041 §4.3; AC-8, E-6).
import type { DocNodeJSON } from '@surface/domain';
import {
  docMentions,
  docToMarkdown,
  docToText,
  markdownToDoc,
  validateDoc,
} from '@surface/editor/schema';
import { describe, expect, it } from 'vitest';
import { LINK_KEYS_MAX, linkMentions } from '../src/mentions/link.js';
import { memoryMentions } from './support/memory-mentions.js';

const ANA = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7b';
const GONE = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7d';
const ISSUE = '0190f3b2-7c1a-7d4e-9a1b-2c3d4e5f6a7c';

function world() {
  const mentions = memoryMentions();
  mentions.people.set(ANA, { displayName: 'Ana', active: true });
  mentions.people.set(GONE, { displayName: 'gone', active: false });
  mentions.issues.set('ENG-42', ISSUE);
  return mentions;
}

const link = (markdown: string) => linkMentions(markdownToDoc(markdown), world().lookup);
const ids = (doc: DocNodeJSON) => docMentions(doc).map((mention) => mention.id);
/** The text left as typed: a mention reads as `*`. */
const left = (doc: DocNodeJSON) => docToText(doc, () => '*');

describe('linkMentions (AC-8)', () => {
  it.each([
    ['@ana', [ANA], '*'],
    ['Ask @ANA, then.', [ANA], 'Ask *, then.'],
    ['Thanks @ana.', [ANA], 'Thanks *.'],
    ['(@ana) and ENG-42: eng-42', [ANA, ISSUE], '(*) and *: *'],
    ['# Fix ENG-42\n\n- [ ] @ana', [ISSUE, ANA], 'Fix *\n*'],
    ['**bold @ana** done', [ANA], 'bold * done'],
  ])('links %j', async (markdown, expected, text) => {
    const doc = await link(markdown);
    expect(ids(doc)).toEqual(expected);
    expect(left(doc)).toBe(text);
    expect(validateDoc(doc)).toEqual({ ok: true, doc });
  });

  it.each([
    // E-6: an address, not a mention.
    'a@ana.dev',
    'x@ana',
    '@ana.dev',
    '@anabel',
    '@gone',
    '@nobody',
    '`@ana ENG-42`',
    '```\n@ana ENG-42\n```',
    '[@ana ENG-42](https://example.com)',
    'https://example.com/@ana?issue=ENG-42',
    'ENG-421',
    'ENG-42-fix',
    'XENG-42',
    'ENG-42.5',
    'feature/ENG-42',
    'ENG-43',
  ])('leaves %j as typed', async (markdown) => {
    const doc = markdownToDoc(markdown);
    await expect(link(markdown)).resolves.toEqual(doc);
  });

  it('asks nothing when there is nothing to link', async () => {
    let asked = 0;
    const count = () => {
      asked += 1;
      return Promise.resolve(new Map<string, string>());
    };
    await linkMentions(markdownToDoc('Just text'), { users: count, issues: count });
    expect(asked).toBe(0);
  });
});

describe('linkMentions does bounded work (SPEC-041 §4.3)', () => {
  /** A lookup that records every key it is asked about and knows none. */
  function counting() {
    const names: string[] = [];
    const identifiers: string[] = [];
    let calls = 0;
    const record = (into: string[]) => (keys: readonly string[]) => {
      calls += 1;
      into.push(...keys);
      return Promise.resolve(new Map<string, string>());
    };
    return {
      names,
      identifiers,
      calls: () => calls,
      lookup: { users: record(names), issues: record(identifiers) },
    };
  }
  const paragraph = (text: string): DocNodeJSON => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });

  it.each(['.', '_', '-', 'a'])('builds nothing from a 200 000 %j run after @', async (char) => {
    const seen = counting();
    await linkMentions(paragraph(`@a${char.repeat(200_000)}`), seen.lookup);
    expect(seen.calls()).toBe(0);
  });

  it('never asks about a name longer than a display name', async () => {
    const seen = counting();
    await linkMentions(paragraph(`@${'a'.repeat(32)}... @${'b'.repeat(33)}`), seen.lookup);
    expect(seen.names).toEqual(['a'.repeat(32)]);
  });

  it('asks once, about at most the cap of names and of identifiers', async () => {
    const seen = counting();
    const handles = Array.from({ length: 5000 }, (_, i) => `@u${String(i)}.`).join(' ');
    const issues = Array.from({ length: 5000 }, (_, i) => `ENG-${String(i + 1)}`).join(' ');
    await linkMentions(paragraph(`${handles} ${issues}`), seen.lookup);
    expect(seen.calls()).toBe(2);
    expect(seen.names).toHaveLength(LINK_KEYS_MAX);
    expect(seen.identifiers).toHaveLength(LINK_KEYS_MAX);
  });

  it('leaves what is past the cap as text', async () => {
    const mentions = world();
    const many = Array.from({ length: LINK_KEYS_MAX }, (_, i) => `ENG-${String(i + 1000)}`);
    const doc = await linkMentions(paragraph(`${many.join(' ')} ENG-42`), mentions.lookup);
    expect(docMentions(doc)).toEqual([]);
  });

  it('keeps addresses apart from mentions', async () => {
    const doc = await linkMentions(paragraph('a://b @ana '.repeat(3000)), world().lookup);
    const nodes = doc.content?.[0]?.content ?? [];
    expect(nodes.filter((node) => node.type === 'mention')).toHaveLength(3000);
  });
});

describe('escaped Markdown input (SPEC-041 §4.3)', () => {
  const marked = (markdown: string) =>
    linkMentions(markdownToDoc(markdown, { literalMark: true }), world().lookup);

  it.each(['\\@ana', '\\ENG-42', '# \\@ana', '- [ ] \\ENG-42', '**\\@ana**'])(
    'keeps %j as text, without the backslash or its mark',
    async (markdown) => {
      await expect(marked(markdown)).resolves.toEqual(markdownToDoc(markdown));
    },
  );

  it('links what stands beside it', async () => {
    const doc = await marked('\\@ana @ana \\ENG-42 ENG-42');
    expect(left(doc)).toBe('@ana * ENG-42 *');
  });
});

describe('Markdown output read back as input (SPEC-041 §4.3)', () => {
  it('keeps a plain @handle as text, and may link a plain identifier', async () => {
    const plain: DocNodeJSON = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '@ana on ENG-42' }] }],
    };
    const doc = await linkMentions(
      markdownToDoc(docToMarkdown(plain), { literalMark: true }),
      world().lookup,
    );
    // The accepted cost of writing identifiers as typed: it names an issue, so it is a chip.
    expect(left(doc)).toBe('@ana on *');
    expect(ids(doc)).toEqual([ISSUE]);
  });
});
