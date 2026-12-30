import type { DocNodeJSON } from '@surface/domain';
import type { Editor, JSONContent } from '@tiptap/core';
import type { Node as ProseNode } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';
import { fileSrcRenames } from './schema/files.js';
import { fileIdOfSrc, fileSrc } from './schema/links.js';
import { nodeJSON } from './schema/schema.js';
import { FROM_OUTSIDE } from './undo-redo.js';

/** TipTap's content type wants mutable arrays: this copies the readonly document JSON into it. */
export function toContent(node: DocNodeJSON): JSONContent {
  const out: JSONContent = { type: node.type };
  if (node.attrs !== undefined) out.attrs = { ...node.attrs };
  if (node.text !== undefined) out.text = node.text;
  if (node.content !== undefined) out.content = node.content.map(toContent);
  if (node.marks !== undefined) {
    out.marks = node.marks.map((mark) =>
      mark.attrs === undefined
        ? { type: mark.type }
        : { type: mark.type, attrs: { ...mark.attrs } },
    );
  }
  return out;
}

/** Which of `before`'s blocks `after` keeps, as pairs of indexes: a longest common subsequence. */
function kept(before: readonly ProseNode[], after: readonly ProseNode[]): [number, number][] {
  const n = before.length;
  const m = after.length;
  const width = m + 1;
  const length = new Uint16Array((n + 1) * width);
  const at = (i: number, j: number) => length[i * width + j] ?? 0;
  const same = (i: number, j: number) => {
    const node = after[j];
    return node !== undefined && before[i]?.eq(node) === true;
  };
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      length[i * width + j] = same(i, j)
        ? at(i + 1, j + 1) + 1
        : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(i, j)) pairs.push([i++, j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i += 1;
    else j += 1;
  }
  return pairs;
}

const childrenOf = (node: ProseNode) =>
  Array.from({ length: node.childCount }, (_, i) => node.child(i));

/** A selection end that was inside a replaced block, and where it goes. */
interface Carried {
  readonly end: number;
  readonly to: number;
  /** The steps the transaction had then: later ones still map `to`. */
  readonly after: number;
}

/** `offset` in `before`'s content, as the same place in `after`'s. */
function carriedOffset(offset: number, before: ProseNode, after: ProseNode): number {
  const start = before.content.findDiffStart(after.content);
  const end = before.content.findDiffEnd(after.content);
  if (start === null || end === null) return offset;
  // Repeated characters make the two ends overlap; widen them by as much.
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  if (offset <= start) return offset;
  if (offset >= end.a + overlap) return offset + end.b - end.a;
  return Math.min(offset, end.b + overlap);
}

/**
 * Replaces the blocks `gone`, which start at `from`, with `come`: deleted, then inserted, never
 * changed in place. So the undo history forgets what was typed in them, and no earlier step still
 * spans the new text: Mod+Z can't delete what another person wrote (SPEC-045 E-7).
 */
function replaceBlocks(
  tr: Transaction,
  from: number,
  gone: readonly ProseNode[],
  come: readonly ProseNode[],
  ends: readonly number[],
  carried: Carried[],
): void {
  const size = (nodes: readonly ProseNode[]) => nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  const to = from + size(gone);
  for (const end of ends) {
    let at = from;
    for (const [i, node] of gone.entries()) {
      const next = come[Math.min(i, come.length - 1)];
      if (next !== undefined && end > at && end < at + node.nodeSize) {
        const newAt = from + size(come.slice(0, Math.min(i, come.length - 1)));
        const offset = carriedOffset(end - at - 1, node, next);
        carried.push({ end, to: newAt + 1 + offset, after: -1 });
      }
      at += node.nodeSize;
    }
  }
  const $from = tr.doc.resolve(from);
  // A parent can't be left empty: there the new blocks go in first.
  if (come.length === 0) tr.delete(from, to);
  else if (gone.length === 0) tr.insert(from, come);
  else if ($from.parentOffset === 0 && to - from === $from.parent.content.size) {
    tr.insert(from, come);
    tr.delete(from + size(come), to + size(come));
  } else {
    tr.delete(from, to);
    tr.insert(from, come);
  }
  for (const [i, entry] of carried.entries()) {
    if (entry.after === -1) carried[i] = { ...entry, after: tr.steps.length };
  }
}

/**
 * Turns `before` (at `from`, its content's start) into `after`, replacing only the blocks that
 * differ. Later places are changed first, so the positions of earlier ones still hold.
 */
function patch(
  tr: Transaction,
  from: number,
  before: ProseNode,
  after: ProseNode,
  ends: readonly number[],
  carried: Carried[],
): void {
  const old = childrenOf(before);
  const next = childrenOf(after);
  const offsets = [from];
  for (const child of old) offsets.push((offsets.at(-1) ?? from) + child.nodeSize);
  // The stretches between the blocks both have.
  const stops: [number, number][] = [[-1, -1], ...kept(old, next), [old.length, next.length]];
  for (let k = stops.length - 1; k > 0; k -= 1) {
    const [i0, j0] = stops[k - 1] ?? [-1, -1];
    const [i1, j1] = stops[k] ?? [old.length, next.length];
    const gone = old.slice(i0 + 1, i1);
    const come = next.slice(j0 + 1, j1);
    if (gone.length === 0 && come.length === 0) continue;
    if (gone.length === come.length && gone.every((node, i) => come[i]?.sameMarkup(node))) {
      // The same blocks, edited. A list or quote is changed inside, so the rest of it stays;
      // one with a single child is replaced whole, as a text block is.
      for (let i = gone.length - 1; i >= 0; i -= 1) {
        const node = gone[i];
        const to = come[i];
        const pos = offsets[i0 + 1 + i];
        if (node === undefined || to === undefined || pos === undefined) continue;
        if (node.isTextblock || node.childCount <= 1) {
          replaceBlocks(tr, pos, [node], [to], ends, carried);
        } else patch(tr, pos + 1, node, to, ends, carried);
      }
    } else {
      replaceBlocks(tr, offsets[i0 + 1] ?? from, gone, come, ends, carried);
    }
  }
}

/**
 * Shows the host's `value` (a valid document) in `editor`: nothing when it holds it already.
 * Only what differs is replaced, so the selection stays, and never in the undo history: what
 * arrives from outside (a merge, a sync, a discard, a file rename) isn't the user's to undo.
 */
export function showValue(editor: Editor, value: DocNodeJSON): void {
  // The editor's own schema: the headless `schema`'s node types are other objects, so a node of
  // it never `eq`s the editor's.
  const next = editor.schema.nodeFromJSON(value);
  if (next.eq(editor.state.doc)) return;
  const renamed = fileSrcRenames(nodeJSON(editor.state.doc), value);
  const { tr } = editor.state;
  if (renamed === undefined || renamed.size === 0) {
    const { anchor, head } = editor.state.selection;
    const carried: Carried[] = [];
    patch(tr, 0, editor.state.doc, next, [anchor, head], carried);
    // A step the schema adjusted: fall back to the whole document.
    if (!tr.doc.eq(next)) {
      replaceBlocks(tr, 0, childrenOf(tr.doc), childrenOf(next), [], []);
    }
    if (carried.length > 0) {
      const place = (end: number) => {
        const entry = carried.find((held) => held.end === end);
        const at =
          entry === undefined ? tr.mapping.map(end) : tr.mapping.slice(entry.after).map(entry.to);
        return tr.doc.resolve(Math.min(at, tr.doc.content.size));
      };
      tr.setSelection(TextSelection.between(place(anchor), place(head)));
    }
  } else {
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'image' && node.type.name !== 'file') return;
      const src: unknown = node.attrs['src'];
      const id = typeof src === 'string' ? fileIdOfSrc(src) : null;
      const to = id === null ? undefined : renamed.get(id);
      // An attribute step: no position moves, so the selection maps to itself.
      if (to !== undefined) tr.setNodeAttribute(pos, 'src', fileSrc(to));
    });
  }
  tr.setMeta('addToHistory', false).setMeta('preventUpdate', true).setMeta(FROM_OUTSIDE, true);
  editor.view.dispatch(tr);
}
