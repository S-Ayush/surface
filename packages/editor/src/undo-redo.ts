// Undo that never takes another person's words (SPEC-045 E-7). An outside change replaces the
// blocks it touched (`content.ts`), which empties the history of what was typed in them. An older
// step can still span such a block (two paragraphs typed in one go, theirs put between them), so
// what came from outside is also marked, and put back if an undo or redo removes it. A step left
// with nothing to do is skipped, so Mod+Z doesn't seem to do nothing.
import { UndoRedo } from '@tiptap/extensions';
import { redo, undo } from '@tiptap/pm/history';
import type { Node as ProseNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type Command, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

/** The blocks that came from outside, as node decorations: they follow the edits around them. */
const OUTSIDE = new PluginKey<DecorationSet>('outside-blocks');

/** Set on a transaction whose inserted blocks came from outside. */
export const FROM_OUTSIDE = 'fromOutside';

/** Where `tr` put new content, in its final positions. */
function inserted(tr: Transaction): [number, number][] {
  const ranges: [number, number][] = [];
  tr.mapping.maps.forEach((map, i) => {
    const later = tr.mapping.slice(i + 1);
    map.forEach((_oldStart, _oldEnd, start, end) => {
      const from = later.map(start, -1);
      const to = later.map(end, 1);
      if (to > from) ranges.push([from, to]);
    });
  });
  return ranges;
}

function marked(tr: Transaction, held: DecorationSet): DecorationSet {
  if (tr.getMeta(FROM_OUTSIDE) !== true) return held;
  const added: Decoration[] = [];
  for (const [from, to] of inserted(tr)) {
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isBlock || pos < from || pos + node.nodeSize > to) return true;
      added.push(Decoration.node(pos, pos + node.nodeSize, {}));
      return false;
    });
  }
  return held.add(tr.doc, added);
}

const outsideBlocks = new Plugin<DecorationSet>({
  key: OUTSIDE,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, held) => marked(tr, held.map(tr.mapping, tr.doc)),
  },
});

/** Runs `command`, then puts back the outside blocks it removed. */
function keepingOutside(view: EditorView, command: Command): boolean {
  const held = OUTSIDE.getState(view.state)?.find() ?? [];
  const before = view.state.doc;
  let applied: Transaction | undefined;
  const ran = command(view.state, (tr) => {
    applied = tr;
    view.dispatch(tr);
  });
  // Not applied (held back): nothing was removed.
  if (applied === undefined || view.state.doc !== applied.doc) return ran;
  const lost: { pos: number; node: ProseNode }[] = [];
  for (const { from, to } of held) {
    const node = before.nodeAt(from);
    const start = applied.mapping.map(from, 1);
    if (node !== null && applied.mapping.map(to, -1) <= start) lost.push({ pos: start, node });
  }
  if (lost.length === 0) return ran;
  const back = view.state.tr;
  const mapped = back.mapping;
  for (const { pos, node } of lost) {
    const $at = back.doc.resolve(mapped.map(pos));
    // Never inside a line of text: after it.
    back.insert($at.parent.isTextblock ? $at.after() : $at.pos, node);
  }
  view.dispatch(back.setMeta('addToHistory', false).setMeta(FROM_OUTSIDE, true));
  return ran;
}

/**
 * Runs `command` until the document changes or nothing is left; false when there was nothing. It
 * also stops when a step leaves the state as it was: `undo` answers true when its transaction is
 * held back (TipTap captures it in `commands.keyboardShortcut`, or a plugin refuses it), and the
 * same event would be tried for ever.
 */
function untilVisible(view: EditorView, command: Command): boolean {
  const before = view.state.doc;
  let ran = false;
  while (view.state.doc.eq(before)) {
    const state = view.state;
    if (!keepingOutside(view, command)) break;
    ran = true;
    if (view.state === state) break;
  }
  return ran;
}

export const VisibleUndoRedo = UndoRedo.extend({
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), outsideBlocks];
  },

  addKeyboardShortcuts() {
    const back = () => untilVisible(this.editor.view, undo);
    const forward = () => untilVisible(this.editor.view, redo);
    return {
      'Mod-z': back,
      'Shift-Mod-z': forward,
      'Mod-y': forward,
      // Russian keyboard layouts
      'Mod-я': back,
      'Shift-Mod-я': forward,
    };
  },
});
