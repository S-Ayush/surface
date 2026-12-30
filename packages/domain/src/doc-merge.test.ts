// SPEC-045 §4.2 (AC-2, E-2, E-3, E-4): what merges without a question and what is a conflict.
import { describe, expect, it } from 'vitest';
import { DOC_MERGE_MAX_BLOCKS, mergeDocs, resolveMerge } from './doc-merge.js';
import { EMPTY_DOC, type DocNodeJSON } from './doc.js';

const p = (text: string): DocNodeJSON => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});
const doc = (...content: DocNodeJSON[]): DocNodeJSON => ({ type: 'doc', content });
const task = (text: string, checked = false): DocNodeJSON => ({
  type: 'taskItem',
  attrs: { checked },
  content: [p(text)],
});
const tasks = (...content: DocNodeJSON[]): DocNodeJSON => ({ type: 'taskList', content });

const base = doc(p('one'), p('two'), p('three'));

function parts(result: ReturnType<typeof mergeDocs>) {
  if (result.kind !== 'conflict') throw new Error('expected a conflict');
  return result.parts;
}

describe('mergeDocs', () => {
  it('keeps edits to different blocks, neighbouring ones included', () => {
    const mine = doc(p('ONE'), p('two'), p('three'));
    const theirs = doc(p('one'), p('TWO'), p('three'));
    expect(mergeDocs(base, mine, theirs)).toEqual({
      kind: 'clean',
      doc: doc(p('ONE'), p('TWO'), p('three')),
    });
  });

  it('keeps a paragraph added after the last one the other side edited', () => {
    const result = mergeDocs(
      base,
      doc(p('one'), p('two'), p('three'), p('four')),
      doc(p('one'), p('two'), p('THREE')),
    );
    expect(result).toEqual({
      kind: 'clean',
      doc: doc(p('one'), p('two'), p('THREE'), p('four')),
    });
  });

  it('keeps both ticks of different checklist items', () => {
    const list = doc(tasks(task('a'), task('b')));
    expect(
      mergeDocs(
        list,
        doc(tasks(task('a', true), task('b'))),
        doc(tasks(task('a'), task('b', true))),
      ),
    ).toEqual({ kind: 'clean', doc: doc(tasks(task('a', true), task('b', true))) });
  });

  it('keeps an item edit in one of two neighbouring blocks a side changed', () => {
    const start = doc(tasks(task('a'), task('b')), p('x'));
    const mine = doc(tasks(task('a', true), task('b')), p('X'));
    const theirs = doc(tasks(task('a'), task('b', true)), p('x'));
    expect(mergeDocs(start, mine, theirs)).toEqual({
      kind: 'clean',
      doc: doc(tasks(task('a', true), task('b', true)), p('X')),
    });
  });

  it('counts the identical change once (E-2)', () => {
    const changed = doc(p('one'), p('2'), p('three'), p('four'));
    expect(mergeDocs(base, changed, changed)).toEqual({ kind: 'clean', doc: changed });
    const andMore = doc(p('1'), p('2'), p('three'), p('four'));
    expect(mergeDocs(base, andMore, changed)).toEqual({ kind: 'clean', doc: andMore });
  });

  it('asks when both changed one paragraph, with the merged stretches around it', () => {
    const result = mergeDocs(
      base,
      doc(p('one'), p('mine'), p('three')),
      doc(p('one'), p('theirs'), p('three')),
    );
    expect(parts(result)).toEqual([
      { kind: 'merged', blocks: [p('one')] },
      { kind: 'conflict', base: [p('two')], mine: [p('mine')], theirs: [p('theirs')] },
      { kind: 'merged', blocks: [p('three')] },
    ]);
  });

  it('gives an empty side for a paragraph one deleted and the other edited (E-3)', () => {
    const result = mergeDocs(base, doc(p('one'), p('three')), doc(p('one'), p('2'), p('three')));
    expect(parts(result)[1]).toEqual({
      kind: 'conflict',
      base: [p('two')],
      mine: [],
      theirs: [p('2')],
    });
  });

  it('asks when both added at the same place, and takes both by default (E-4)', () => {
    const result = mergeDocs(doc(p('a')), doc(p('a'), p('mine')), doc(p('a'), p('theirs')));
    const found = parts(result);
    expect(resolveMerge(found)).toEqual(doc(p('a'), p('theirs'), p('mine')));
    expect(resolveMerge(found, ['mine'])).toEqual(doc(p('a'), p('mine')));
    expect(resolveMerge(found, ['theirs'])).toEqual(doc(p('a'), p('theirs')));
  });

  it('asks when both changed the same list item', () => {
    const list = doc(tasks(task('a')));
    expect(mergeDocs(list, doc(tasks(task('m'))), doc(tasks(task('t')))).kind).toBe('conflict');
  });

  it('does not repeat a block both sides hold in "Both"', () => {
    const result = mergeDocs(doc(p('a')), doc(p('new'), p('mine')), doc(p('new'), p('theirs')));
    expect(resolveMerge(parts(result))).toEqual(doc(p('new'), p('theirs'), p('mine')));
  });

  it('gives the empty document when nothing is left', () => {
    expect(mergeDocs(doc(p('a'), p('b')), doc(p('b')), doc(p('a')))).toEqual({
      kind: 'clean',
      doc: EMPTY_DOC,
    });
  });

  it(`does not diff a document of more than ${DOC_MERGE_MAX_BLOCKS} blocks`, () => {
    const many = Array.from({ length: DOC_MERGE_MAX_BLOCKS + 1 }, (_, i) => p(`b${i}`));
    const result = mergeDocs(doc(...many), doc(p('mine'), ...many), doc(...many, p('theirs')));
    expect(parts(result)).toHaveLength(1);
  });

  it.each([
    ['both moved one block', ['A', 'B', 'C', 'D'], ['B', 'A', 'C', 'D'], ['B', 'C', 'A', 'D']],
    [
      'both added a line, one editing the next',
      ['A', 'B'],
      ['A', 'TODO', 'B'],
      ['A', 'TODO', 'B2'],
    ],
    [
      'both added at one place, one editing the next',
      ['A', 'B'],
      ['A', 'X', 'B'],
      ['A', 'Y', 'B2'],
    ],
  ])('is a conflict when %s, either way round', (_case, ...texts) => {
    const [was, one, two] = texts.map((list) => doc(...list.map(p)));
    if (!was || !one || !two) throw new Error('three documents');
    expect(mergeDocs(was, one, two).kind).toBe('conflict');
    expect(mergeDocs(was, two, one).kind).toBe('conflict');
    const items = texts.map((list) => doc(tasks(...list.map((t) => task(t)))));
    const [wasList, oneList, twoList] = items;
    if (!wasList || !oneList || !twoList) throw new Error('three documents');
    expect(mergeDocs(wasList, oneList, twoList).kind).toBe('conflict');
  });

  it('keeps the same line both added in different places', () => {
    const was = doc(p('A'), p('B'), p('C'));
    expect(
      mergeDocs(
        was,
        doc(p('TODO'), p('A'), p('B'), p('C')),
        doc(p('A'), p('B'), p('C'), p('TODO')),
      ),
    ).toEqual({ kind: 'clean', doc: doc(p('TODO'), p('A'), p('B'), p('C'), p('TODO')) });
  });

  it('shows the whole stretch when text moved between its blocks', () => {
    const was = doc(p('one two'), p('three'), p('four'));
    const mine = doc(p('one'), p('two'), p('three four'));
    const theirs = doc(p('one two'), p('THREE'), p('four'));
    const found = parts(mergeDocs(was, mine, theirs));
    expect(found).toEqual([
      { kind: 'conflict', base: was.content, mine: mine.content, theirs: theirs.content },
    ]);
    expect(resolveMerge(found, ['theirs'])).toEqual(theirs);
  });

  it('keeps blank paragraphs and lists each item once in "Both"', () => {
    const blank: DocNodeJSON = { type: 'paragraph' };
    const lines = mergeDocs(doc(p('a')), doc(blank, p('x'), blank, p('y')), doc(blank, p('z')));
    expect(resolveMerge(parts(lines))).toEqual(doc(blank, p('z'), blank, p('x'), blank, p('y')));
    const lists = mergeDocs(
      doc(tasks(task('a'), task('b'))),
      doc(tasks(task('a'), task('m'))),
      doc(tasks(task('a'), task('t'))),
    );
    expect(resolveMerge(parts(lists))).toEqual(doc(tasks(task('a'), task('t'), task('m'))));
  });

  it(`does not merge a list of more than ${DOC_MERGE_MAX_BLOCKS} items`, () => {
    const many = Array.from({ length: DOC_MERGE_MAX_BLOCKS + 1 }, (_, i) => task(`i${i}`));
    const result = mergeDocs(
      doc(tasks(...many)),
      doc(tasks(task('mine'), ...many)),
      doc(tasks(...many, task('theirs'))),
    );
    expect(result.kind).toBe('conflict');
  });
});
