// SPEC-023 AC-21, with the user's decision of 2026-11-30: a copied link and a link read back leave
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

// The risky shapes: every way of writing a reference to this server's files, inside quotes, task
// lists and nested lists, with text on both sides, next to ordinary links that must stay. The
// expected result comes from what was generated (the words, the ordinary links, how many
// references), never from the code's cleanup rules.
describe('a pre-filled description with files in every shape (properties)', () => {
  const HOST = 'http://localhost';
  /** Each brings in a file or links to one: it is removed and counted once. */
  const COUNTED: readonly ((id: string) => string)[] = [
    (id) => `![i](/files/${id})`,
    (id) => `[c](/files/${id})`,
    (id) => `![i](${HOST}/files/${id})`,
    (id) => `[c](${HOST}/files/${id})`,
    (id) => `[c](HTTP://LOCALHOST/FILES/${id.toUpperCase()})`,
    (id) => `[c](${HOST}/%66iles/${id})`,
    (id) => `[c](${HOST}/files/${id}?download=1)`,
    (id) => `[c](${HOST}/files/${id}#top)`,
    () => `[c](${HOST}/files/no-valid-id)`,
    (id) => `<${HOST}/files/${id}>`,
  ];
  /** Looks like a file reference but is not one: it stays text and is not counted. */
  const TEXT_ONLY: readonly ((id: string) => string)[] = [
    (id) => `[c](/files/${id.toUpperCase()})`,
    (id) => `[c](/files/${id}?x=1)`,
    (id) => `[c](/files/${id}#top)`,
    (id) => `[c](/%66iles/${id})`,
    (id) => `<img src="/files/${id}">`,
    (id) => `\`/files/${id}\``,
  ];
  const ORDINARY: readonly ((n: number) => string)[] = [
    (n) => `https://example.com/p${String(n)}`,
    (n) => `https://example.com/files/p${String(n)}`,
    (n) => `mailto:a${String(n)}@example.com`,
  ];

  const item = fc.record({
    context: fc.constantFrom('paragraph', 'quote', 'task', 'nested', 'ordered'),
    kind: fc.constantFrom('file', 'file', 'reference', 'text', 'ordinary', 'code'),
    form: fc.nat(1000),
    id: uuid,
  });

  const read = (doc: DocNodeJSON | null) => {
    const texts: string[] = [];
    const hrefs: string[] = [];
    const types: string[] = [];
    const walk = (node: DocNodeJSON) => {
      types.push(node.type);
      for (const mark of node.marks ?? []) {
        if (mark.type === 'link') hrefs.push(String(mark.attrs?.['href']));
      }
      if (node.type === 'text') texts.push(node.text ?? '');
      node.content?.forEach(walk);
    };
    if (doc !== null) walk(doc);
    return { text: texts.join(' '), hrefs, types };
  };

  it('no file is left, everything else stays in order, and each reference is counted once', () => {
    fc.assert(
      fc.property(fc.array(item, { minLength: 1, maxLength: 12 }), (items) => {
        const blocks: string[] = [];
        const definitions: string[] = [];
        const words: string[] = [];
        const links: string[] = [];
        let counted = 0;
        items.forEach((it, i) => {
          const n = String(i);
          const before = `w${n}a`;
          const after = `w${n}b`;
          // A plain paragraph between blocks, so neighbouring lists and quotes stay apart.
          const apart = `sep${n}`;
          if (it.kind === 'code') {
            blocks.push(`\`\`\`\n![x](/files/${it.id})\n\`\`\``, apart);
            words.push(apart);
            return;
          }
          let middle: string;
          let context = it.context;
          if (it.kind === 'file') {
            middle = COUNTED[it.form % COUNTED.length]?.(it.id) ?? '';
            counted++;
          } else if (it.kind === 'reference') {
            middle = `[r][ref${n}]`;
            definitions.push(`[ref${n}]: ${HOST}/files/${it.id}`);
            counted++;
            context = 'paragraph';
          } else if (it.kind === 'text') {
            middle = TEXT_ONLY[it.form % TEXT_ONLY.length]?.(it.id) ?? '';
          } else {
            const href = ORDINARY[it.form % ORDINARY.length]?.(i) ?? '';
            middle = `[l${n}](${href})`;
            links.push(href);
          }
          const line = `${before} ${middle} ${after}`;
          const lead = context === 'nested' ? [`n${n}`] : [];
          words.push(...lead, before, after, apart);
          switch (context) {
            case 'quote':
              blocks.push(`> ${line}`, apart);
              break;
            case 'task':
              blocks.push(`- [ ] ${line}`, apart);
              break;
            case 'nested':
              blocks.push(`- n${n}\n  - ${line}`, apart);
              break;
            case 'ordered':
              blocks.push(`1. ${line}`, apart);
              break;
            case 'paragraph':
              blocks.push(line, apart);
              break;
          }
        });
        const markdown = [...blocks, ...definitions].join('\n\n');
        const { doc, files } = prefillDescription(markdown, HOST);
        const found = read(doc);

        // No file: no image or chip, nothing the server would claim, no link to its files.
        expect(found.types).not.toContain('image');
        expect(found.types).not.toContain('file');
        expect(doc === null ? [] : docFileIds(doc)).toEqual([]);
        for (const href of found.hrefs) {
          expect(/^https?:\/\/localhost(:\d+)?\/files/i.test(href), href).toBe(false);
        }
        // Every ordinary link is still there, in order.
        expect(found.hrefs).toEqual(links);
        // Every word, in order.
        let from = 0;
        for (const word of words) {
          const at = found.text
            .slice(from)
            .search(new RegExp(`(?<![A-Za-z0-9])${word}(?![A-Za-z0-9])`));
          expect(at, word).toBeGreaterThanOrEqual(0);
          from += at + word.length;
        }
        // One count for each reference written.
        expect(files).toBe(counted);
      }),
      propertyParameters({ seed: 23032, numRuns: 300 }),
    );
  });
});
