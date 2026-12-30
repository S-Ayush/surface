// The undo keys (SPEC-022 §3.6; PLAN-022 S22). Mounted once in `SHELL_HOSTS`: installs the undo
// controller as the open store's action recorder, answers `Mod+Z` and `Mod+Shift+Z`, and asks
// before undoing something done on another page (D12, E43). The stack is per tab and in memory:
// it is emptied when the store is replaced, on sign-out and on reload.
import { useNavigate } from '@tanstack/react-router';
import { Button, Dialog, DialogClose } from '@surface/ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { BulkSkippedDialog } from '../issues/BulkSkippedDialog.js';
import { skippedList } from '../issues/bulk-skipped.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { undoController } from './runtime.js';

type Direction = 'undo' | 'redo';

interface PageQuestion {
  readonly direction: Direction;
  readonly label: string;
  readonly page: string;
}

/** The dialog's words (E43): what would be undone, and that it was done elsewhere. */
export const pageQuestionTitle = (direction: Direction, label: string) =>
  `${direction === 'undo' ? 'Undo' : 'Redo'} ${label}?`;
export const PAGE_QUESTION_BODY =
  'This operation was performed on a different page than you are currently on. Open that page and undo the operation?';

export function UndoHost() {
  const app = useApp();
  const navigate = useNavigate();
  const store = useObserved(
    useCallback(() => app.readyStore, [app]),
    Object.is,
  );
  const [question, setQuestion] = useState<PageQuestion | undefined>();
  // Re-render when the stack changes, so `when` below is read again.
  useSyncExternalStore(
    undoController.stack.subscribe,
    undoController.stack.version,
    undoController.stack.version,
  );

  useEffect(() => {
    if (store === null) return undefined;
    store.setActionRecorder(undoController.recorder);
    undoController.setReader(() => store.readView());
    return () => {
      store.setActionRecorder(undefined);
      undoController.setReader(undefined);
      undoController.stack.clear();
      skippedList.show(undefined);
    };
  }, [store]);

  const run = useCallback(
    (direction: Direction) => {
      if (store === null) return;
      if (direction === 'undo') undoController.undo(store);
      else undoController.redo(store);
    },
    [store],
  );

  const press = (direction: Direction) => {
    const entry = direction === 'undo' ? undoController.nextUndo() : undoController.nextRedo();
    if (entry === undefined) return;
    if (entry.page !== window.location.pathname) {
      setQuestion({ direction, label: entry.label, page: entry.page });
      return;
    }
    run(direction);
  };

  useCommand(
    'undo:undo',
    () => {
      press('undo');
    },
    { when: () => store !== null && undoController.nextUndo() !== undefined },
  );
  useCommand(
    'undo:redo',
    () => {
      press('redo');
    },
    { when: () => store !== null && undoController.nextRedo() !== undefined },
  );

  if (question === undefined) return <BulkSkippedDialog />;
  const confirm = () => {
    setQuestion(undefined);
    void navigate({ href: question.page }).then(() => {
      run(question.direction);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) setQuestion(undefined);
      }}
      title={pageQuestionTitle(question.direction, question.label)}
      size="sm"
      footer={
        <>
          <DialogClose>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button type="button" variant="primary" onClick={confirm}>
            {question.direction === 'undo' ? 'Undo' : 'Redo'}
          </Button>
        </>
      }
    >
      <p>{PAGE_QUESTION_BODY}</p>
    </Dialog>
  );
}
