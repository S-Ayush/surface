// Undo and redo that never take or repeat another person's words (SPEC-045 E-7): an outside change
// to the content empties the history. A step typed before it could span, split or join what arrived,
// so undoing or redoing it can't be made safe. The browser's own Undo goes through the same plugin,
// so it finds the history empty too.
import { UndoRedo } from '@tiptap/extensions';
import { Plugin, type Transaction } from '@tiptap/pm/state';

const FORGET = 'forgetHistory';

/** Marks `tr` as one after which nothing typed before it can be undone or redone. */
export function forgetHistory(tr: Transaction): Transaction {
  return tr.setMeta(FORGET, true);
}

/** The history plugin, made to start over on a transaction marked by `forgetHistory`. */
function forgettable(plugin: Plugin<unknown>): Plugin<unknown> {
  const state = plugin.spec.state;
  if (state === undefined) return plugin;
  return new Plugin({
    ...plugin.spec,
    state: {
      ...state,
      apply(tr, value, before, after) {
        return tr.getMeta(FORGET) === true
          ? state.init.call(plugin, {}, after)
          : state.apply.call(plugin, tr, value, before, after);
      },
    },
  });
}

export const ForgettingUndoRedo = UndoRedo.extend({
  addProseMirrorPlugins() {
    return (this.parent?.() ?? []).map(forgettable);
  },
});
