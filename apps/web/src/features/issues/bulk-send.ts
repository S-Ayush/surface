// Sends the patches a selection's picker or command built, and tells the person what happened
// (SPEC-022 §3.2, §7.2; PLAN-022 S14, S15). Shared by the pickers and the commands that act
// without one (`I`, Remove due date).
import { overlayManager, toast } from '@surface/ui';
import type { ConnectionState } from '@surface/sync-client';
import type { InverseRead } from '@surface/operations';
import { undoController } from '../undo/runtime.js';
import type { UndoSender } from '../undo/controller.js';
import { topBlockOf } from '../views/move-commands.js';
import { AVAILABLE_WHEN_ONLINE, bulkAvailability } from './bulk-availability.js';
import {
  dispatchBulk,
  dispatchChunks,
  type BulkOptions,
  type BulkPatch,
  type BulkStore,
} from './bulk-dispatch.js';
import type { BulkOutcome } from './bulk-outcome.js';
import { skippedList } from './bulk-skipped.js';
import { showBulkOutcome } from './bulk-toast.js';

/** How long an online change waits for its answer before the toast says it is still going. */
export const UPDATING_AFTER_MS = 1000;
/** Numbers the progress toasts: each change dismisses its own, not another's still running. */
let sends = 0;

export const updatingMessage = (count: number) =>
  `Updating ${String(count)} ${count === 1 ? 'issue' : 'issues'}…`;

/** The real store: it dispatches any operation (for Undo) and knows whether it is online. */
export type SendingStore = BulkStore & UndoSender & { readonly connection?: ConnectionState };

/** `ENG-42` for a patch's issue, when this device holds it. */
function issueName(read: InverseRead | undefined, ref: string): string {
  const row = read?.get('Issue', ref);
  const teamId = row?.['teamId'];
  const key = typeof teamId === 'string' ? read?.get('Team', teamId)?.['key'] : undefined;
  const number = row?.['number'];
  return typeof key === 'string' && typeof number === 'number' ? `${key}-${String(number)}` : ref;
}

function report(store: SendingStore, outcome: BulkOutcome, entry: string | undefined): void {
  const onUndo =
    entry === undefined
      ? undefined
      : () => {
          undoController.undoEntry(entry, store);
        };
  const read = store.readView?.();
  const onShowAll = () => {
    skippedList.show({
      message: outcome.message,
      rows: outcome.skipped.map((line) => ({
        name: issueName(read, line.issue),
        reason: line.message,
      })),
      onUndo: outcome.changed > 0 ? onUndo : undefined,
    });
  };
  showBulkOutcome(outcome, {
    onUndo: outcome.kind === 'updated' ? onUndo : undefined,
    onShowAll,
  });
}

/**
 * A bulk change is built from the rows the device holds, so the rest of a selection (My issues →
 * Subscribed lists issues it doesn't) is left out: say so (SPEC-040 §7).
 */
export function noteUnheld(chosen: number, held: number): void {
  const skipped = chosen - held;
  if (skipped <= 0) return;
  const what = chosen === 1 ? 'issue' : 'issues';
  toast({
    tone: 'danger',
    message: `${String(skipped)} of ${String(chosen)} ${what} skipped: not on this device, so they can’t be changed here.`,
  });
}

/** A change the server refused whole (nothing skipped, nothing changed) already has the shell's toast. */
export function sendBulk(store: SendingStore, patches: readonly BulkPatch[]): void {
  // Nothing differs from what the issues already have: nothing to send, like a single issue (§3.6).
  if (patches.length === 0) return;
  const online = store.connection === undefined || store.connection === 'online';
  const read = store.readView?.();
  if (read !== undefined) {
    const { available, hint } = bulkAvailability(
      patches.map((patch) => patch.issue),
      { isHeld: (id) => read.get('Issue', id) !== undefined, online },
    );
    if (!available) {
      toast({ tone: 'danger', message: hint ?? AVAILABLE_WHEN_ONLINE });
      return;
    }
  }
  sends += 1;
  const updating = `bulk-updating-${String(sends)}`;
  const before = undoController.newestId();
  let answered = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const recorded: { entry?: string | undefined } = {};
  const options: BulkOptions = {
    onOutcome: (outcome) => {
      answered = true;
      clearTimeout(waiting);
      overlayManager.dismissToast(updating);
      if (outcome.kind === 'none' && outcome.skipped.length === 0) return;
      report(store, outcome, recorded.entry);
    },
  };
  // On a manually ordered board the selection goes to the top of its new column (D16).
  const block = topBlockOf(patches);
  const result =
    block === null ? dispatchBulk(store, patches, options) : dispatchChunks(store, block, options);
  if ('refused' in result) {
    toast({ tone: 'danger', message: result.refused });
    return;
  }
  const newest = undoController.newestId();
  recorded.entry = newest === before ? undefined : newest;
  if (online && !answered) {
    waiting = setTimeout(() => {
      toast({ id: updating, message: updatingMessage(patches.length), duration: 60_000 });
    }, UPDATING_AFTER_MS);
  }
}
