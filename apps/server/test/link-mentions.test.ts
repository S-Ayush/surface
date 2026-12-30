// PLAN-041 S2: plain `@handle` and `ENG-42` in Markdown input (SPEC-041 §4.3; AC-8, E-6).
import type { DocNodeJSON } from '@surface/domain';
import { docMentions, docToText, markdownToDoc, validateDoc } from '@surface/editor/schema';
import { describe, expect, it } from 'vitest';
import { linkMentions } from '../src/mentions/link.js';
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
