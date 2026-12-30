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
});
