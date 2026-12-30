import type { DocNodeJSON } from '@surface/domain';
import type { Editor, JSONContent } from '@tiptap/core';
import type { Node as ProseNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { fileSrcRenames } from './schema/files.js';
import { fileIdOfSrc, fileSrc } from './schema/links.js';
import { nodeJSON } from './schema/schema.js';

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

/**
 * The smallest replacing steps that turn `before` (at `from`, its content's start) into `after`.
 * Later places are changed first, so the positions of earlier ones still hold.
 */
function patch(tr: Transaction, from: number, before: ProseNode, after: ProseNode): void {
  if (before.isTextblock) {
    const start = before.content.findDiffStart(after.content);
    const end = before.content.findDiffEnd(after.content);
    if (start === null || end === null) return;
    // Repeated characters make the two ends overlap; widen them by as much.
    const overlap = Math.max(0, start - Math.min(end.a, end.b));
    tr.replace(from + start, from + end.a + overlap, after.slice(start, end.b + overlap));
    return;
  }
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
      // The same blocks, edited: change inside them, so a cursor elsewhere in one stays.
      for (let i = gone.length - 1; i >= 0; i -= 1) {
        const node = gone[i];
        const to = come[i];
        const pos = offsets[i0 + 1 + i];
        if (node !== undefined && to !== undefined && pos !== undefined) {
          patch(tr, pos + 1, node, to);
        }
      }
    } else {
      const start = offsets[i0 + 1] ?? from;
      tr.replaceWith(start, offsets[i1] ?? start, come);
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
    patch(tr, 0, editor.state.doc, next);
    // A step the schema adjusted: fall back to the whole document.
    if (!tr.doc.eq(next)) tr.replaceWith(0, tr.doc.content.size, next.content);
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
  tr.setMeta('addToHistory', false).setMeta('preventUpdate', true);
  editor.view.dispatch(tr);
}
