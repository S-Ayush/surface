// The tab's one undo controller (SPEC-022 §4.3): the store's recorder, the bulk senders and the
// keys all use it. In memory only; cleared on reload, sign-out and store replacement (`UndoHost`).
import { registry } from '@surface/operations';
import { toast } from '@surface/ui';
import { announce } from '../issues/announcer.js';
import { skippedList } from '../issues/bulk-skipped.js';
import { UndoController } from './controller.js';

export const undoController = new UndoController({
  operation: (name) => registry.get(name),
  page: () => (typeof window === 'undefined' ? '' : window.location.pathname),
  say: (message, tone = 'neutral') => {
    toast({ message, tone });
    announce(message);
  },
  // The "Show all" list names issues, which a resync may have taken away.
  onReset: () => {
    skippedList.show(undefined);
  },
});
