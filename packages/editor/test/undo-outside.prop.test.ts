// @vitest-environment jsdom
// SPEC-045 E-7: whatever mix of typing, outside changes, undo and redo (the keys and the browser's
// own), no word is repeated, the other person's are never lost, and nor are the person's own.
// Words are tokens: `<mN>` typed here, `<rN>` theirs.
import type { DocNodeJSON } from '@surface/domain';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { showValue, toContent } from '../src/content.js';
import { destroyAll, docOf, makeEditor, paragraph, type Harness } from './support/web-editor.js';

const HISTORY = ['undo', 'redo', 'menuUndo', 'menuRedo'] as const;
const EDITS = ['type', 'enter', 'delete', 'backspace', 'list', 'append'] as const;
const step = fc.record({
  kind: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...EDITS) },
    { weight: 2, arbitrary: fc.constant('outside' as const) },
    { weight: 3, arbitrary: fc.constantFrom(...HISTORY) },
  ),
  at: fc.nat(1000),
  how: fc.nat(1000),
});
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

const TOKEN = /<[mr]\d+>/g;
const pick = <T>(list: readonly T[], n: number) => list[n % list.length];

/** Each token in the document, with its range. */
function tokens({ editor }: Harness): { token: string; from: number; to: number }[] {
  const found: { token: string; from: number; to: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return;
    for (const match of node.textContent.matchAll(TOKEN)) {
      const from = pos + 1 + match.index;
      found.push({ token: match[0], from, to: from + match[0].length });
    }
  });
  return found;
}

/** The places between tokens: the only ones edits are made at, so no token is cut. */
function spots({ editor }: Harness): number[] {
  const found: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return;
    const text = node.textContent;
    for (let i = 0; i <= text.length; i += 1) {
      if (i === 0 || text[i - 1] === '>') found.push(pos + 1 + i);
    }
  });
  return found;
}

const item = (text: string): DocNodeJSON => ({ type: 'listItem', content: [paragraph(text)] });
const listOf = (text: string): DocNodeJSON => ({ type: 'bulletList', content: [item(text)] });

interface Draft {
  type: string;
  text?: string;
  content?: Draft[];
}

const draftOf = (node: DocNodeJSON) => JSON.parse(JSON.stringify(node)) as Draft;

/** Someone else's change: their token inside a paragraph, or in a new item or paragraph. */
function outside(h: Harness, { at, how }: Step, token: string): void {
  const doc = structuredClone(h.json()) as Draft;
  const paragraphs: Draft[] = [];
  const lists: Draft[] = [];
  const walk = (node: Draft) => {
    if (node.type === 'paragraph') paragraphs.push(node);
    if (node.type === 'bulletList') lists.push(node);
    node.content?.forEach(walk);
  };
  walk(doc);
  const into = pick(paragraphs, at);
  const list = pick(lists, at);
  if (how % 4 <= 1 && into !== undefined) {
    const text = (into.content ?? []).map((node) => node.text ?? '').join('');
    const cuts = [0, ...Array.from(text.matchAll(/>/g), (match) => match.index + 1)];
    const cut = pick(cuts, how) ?? 0;
    into.content = [{ type: 'text', text: text.slice(0, cut) + token + text.slice(cut) }];
  } else if (how % 4 === 2 && list?.content !== undefined) {
    list.content.splice(at % (list.content.length + 1), 0, draftOf(item(token)));
  } else {
    doc.content?.splice(at % (doc.content.length + 1), 0, draftOf(paragraph(token)));
  }
  showValue(h.editor, doc);
}

function historyStep({ editor }: Harness, kind: (typeof HISTORY)[number]): void {
  if (kind === 'menuUndo' || kind === 'menuRedo') {
    const inputType = kind === 'menuUndo' ? 'historyUndo' : 'historyRedo';
    editor.view.dom.dispatchEvent(
      new InputEvent('beforeinput', { inputType, cancelable: true, bubbles: true }),
    );
    return;
  }
  const event = new KeyboardEvent('keydown', { key: kind === 'undo' ? 'z' : 'y', ctrlKey: true });
  editor.view.someProp('handleKeyDown', (handle) => handle(editor.view, event) === true);
}

function run(steps: readonly Step[], back: number): void {
  const h = makeEditor({
    mode: 'description',
    content: docOf(paragraph('<m900>'), paragraph('<m901>')),
  });
  const { editor } = h;
  let next = 0;
  /** Removed by the person, so allowed to be missing. */
  const deleted = new Set<string>();
  const theirs = new Set<string>();
  /** There at the last outside change: the person's too can no longer be undone. */
  let settled = new Set<string>();
  const check = () => {
    editor.state.doc.check();
    const all = tokens(h).map((entry) => entry.token);
    const present = new Set(all);
    expect(all).toHaveLength(present.size);
    for (const token of [...theirs, ...settled]) {
      if (!deleted.has(token)) expect(present).toContain(token);
    }
  };
  const type = (token: string) => editor.view.dispatch(editor.state.tr.insertText(token));

  for (const entry of steps) {
    const { kind, at, how } = entry;
    if (kind === 'undo' || kind === 'redo' || kind === 'menuUndo' || kind === 'menuRedo') {
      historyStep(h, kind);
    } else if (kind === 'outside') {
      const token = `<r${String(next++)}>`;
      outside(h, entry, token);
      theirs.add(token);
      settled = new Set(tokens(h).map((found) => found.token));
    } else {
      editor.commands.setTextSelection(pick(spots(h), at) ?? 1);
      if (kind === 'type') type(`<m${String(next++)}>`);
      else if (kind === 'enter') {
        if (!editor.commands.splitListItem('listItem')) editor.commands.splitBlock();
      } else if (kind === 'delete') {
        const found = pick(tokens(h), how);
        if (found !== undefined) {
          deleted.add(found.token);
          editor.view.dispatch(editor.state.tr.delete(found.from, found.to));
        }
      } else if (kind === 'backspace') editor.commands.joinBackward();
      else if (kind === 'list') {
        if (!editor.commands.liftListItem('listItem')) editor.commands.wrapInList('bulletList');
      } else {
        const token = `<m${String(next++)}>`;
        const added = how % 2 === 0 ? paragraph(token) : listOf(token);
        editor.commands.insertContentAt(editor.state.doc.content.size, toContent(added));
      }
    }
    check();
  }

  // Their own newer typing: undone some way and redone to the end, it is all back.
  editor.commands.setTextSelection(pick(spots(h), back) ?? 1);
  type(`<m${String(next)}>`);
  const before = h.json();
  for (let i = 0; i <= back % 6; i += 1) {
    historyStep(h, i % 2 === 0 ? 'undo' : 'menuUndo');
    check();
  }
  for (let i = 0; i < 40; i += 1) historyStep(h, i % 2 === 0 ? 'redo' : 'menuRedo');
  expect(h.json()).toEqual(before);
}

describe('undo and redo around outside changes', () => {
  it('never loses or repeats a word, theirs or the person’s own', () => {
    fc.assert(
      fc.property(fc.array(step, { minLength: 2, maxLength: 18 }), fc.nat(1000), (steps, back) => {
        try {
          run(steps, back);
        } finally {
          destroyAll();
        }
      }),
      propertyParameters({ seed: 20261230, numRuns: 2000 }),
    );
  }, 120_000);
});
