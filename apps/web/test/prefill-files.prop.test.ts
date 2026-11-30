// SPEC-023 AC-21, with the user's decision of 2026-12-01: a copied link and a link read back leave
// out uploaded files and keep everything else. The expected description is built from the parts
// that are not files, never from what the code returns. Cases with files are kept: they are the
// point.
import { propertyParameters } from '@surface/config/properties';
import {
  parsePrefillParams,
  prefillUrl,
  type DocNodeJSON,
  type PrefillStore,
} from '@surface/domain';
import { docFileIds, docToMarkdown } from '@surface/editor/schema';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { docWithoutFiles, prefillDescription } from '../src/features/issues/prefill.js';

const ORIGIN = 'https://surface.test';
const STORE: PrefillStore = {
  me: 'u1',
  defaultTeamId: 't1',
  teams: [
    {
      id: 't1',
      key: 'ENG',
      private: false,
      estimate: { scale: 'linear', extended: false, allowZero: false },
    },
  ],
  members: {},
  statuses: [],
  labels: [],
  users: [],
};

const uuid = fc
  .integer({ min: 0, max: 0xffffff })
  .map((n) => `0192f0c1-7e5a-7b3c-9d4e-${n.toString(16).padStart(12, '0')}`);
const word = fc.stringMatching(/^[a-z]{1,8}$/);

/** One piece of a paragraph: a word, or a file chip that must disappear. */
const piece = fc.oneof(
  { weight: 3, arbitrary: word.map((text) => ({ text, file: undefined as string | undefined })) },
  { weight: 2, arbitrary: uuid.map((id) => ({ text: '', file: id })) },
);
const block = fc.oneof(
  { weight: 4, arbitrary: fc.array(piece, { minLength: 1, maxLength: 4 }).map((p) => ({ p })) },
  { weight: 2, arbitrary: uuid.map((image) => ({ image })) },
);
// One list at most, last: two lists in a row read back as one (not what is tested here).
const list = fc
  .array(fc.array(piece, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 3 })
  .map((items) => ({ list: items }));
type Block =
  | (typeof block extends fc.Arbitrary<infer T> ? T : never)
  | (typeof list extends fc.Arbitrary<infer T> ? T : never);
type Piece = typeof piece extends fc.Arbitrary<infer T> ? T : never;

const paragraph = (pieces: readonly Piece[]): DocNodeJSON => {
  const content: DocNodeJSON[] = [];
  for (const { text, file } of pieces) {
    content.push(
      file === undefined
        ? { type: 'text', text }
        : { type: 'file', attrs: { src: `/files/${file}`, name: 'a file' } },
    );
  }
  return { type: 'paragraph', content };
};

const docOf = (blocks: readonly Block[]): DocNodeJSON => ({
  type: 'doc',
  content: blocks.map((b): DocNodeJSON => {
    if ('image' in b) return { type: 'image', attrs: { src: `/files/${b.image}`, alt: 'x' } };
    if ('list' in b) {
      return {
        type: 'bulletList',
        content: b.list.map((item) => ({ type: 'listItem', content: [paragraph(item)] })),
      };
    }
    return paragraph(b.p);
  }),
});

/** The Markdown the non-file parts make, written out by hand: the oracle. */
const expected = (blocks: readonly Block[]): string =>
  blocks
    .flatMap((b): string[] => {
      if ('image' in b) return [];
      if ('list' in b) {
        const items = b.list
          .map((item) => item.map((p) => p.text).join(''))
          .filter((text) => text !== '')
          .map((text) => `- ${text}`);
        return items.length === 0 ? [] : [items.join('\n')];
      }
      const text = b.p.map((p) => p.text).join('');
      return text === '' ? [] : [text];
    })
    .join('\n\n');

const markdownOf = (doc: DocNodeJSON | null): string => (doc === null ? '' : docToMarkdown(doc));

describe('AC-21 with uploaded files left out (properties)', () => {
  it('a description with files copies, links and reads back as the description without them', () => {
    fc.assert(
      fc.property(
        fc.array(block, { minLength: 1, maxLength: 5 }),
        fc.option(list, { nil: undefined }),
        (leading, trailing) => {
          const blocks: Block[] = trailing === undefined ? leading : [...leading, trailing];
          const doc = docOf(blocks);
          const want = expected(blocks);

          // The copy command: no file in the Markdown, and no file id in the link.
          const md = docToMarkdown(docWithoutFiles(doc, ORIGIN).doc);
          expect(md.trim()).toBe(want);
          const link = prefillUrl(
            {
              teamId: 't1',
              title: 'T',
              description: md,
              statusId: null,
              priority: 0,
              assigneeId: null,
              estimate: null,
              labelIds: [],
            },
            STORE,
            ORIGIN,
          );
          expect(link?.url.toLowerCase()).not.toContain('files');

          // Opening it: the description comes back without files, whatever the link carried.
          const search = link?.url.slice(link.url.indexOf('?')) ?? '';
          const back = parsePrefillParams(search, STORE, 'ENG');
          const read = prefillDescription(back.description, ORIGIN);
          expect(markdownOf(read.doc).trim()).toBe(want);
          expect(read.files).toBe(0);

          // A hand-made link that does carry the files (the Markdown with them) loses them too.
          const withFiles = prefillDescription(docToMarkdown(doc), ORIGIN);
          expect(markdownOf(withFiles.doc).trim()).toBe(want);
          expect(withFiles.doc === null ? [] : docFileIds(withFiles.doc)).toEqual([]);
        },
      ),
      propertyParameters({ seed: 23031, numRuns: 300 }),
    );
  });
});
