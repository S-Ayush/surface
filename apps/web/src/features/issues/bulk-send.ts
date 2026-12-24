// Sends the patches a selection's picker or command built, and tells the person what happened
// (SPEC-022 §3.2; PLAN-022 S15). Shared by the pickers and the commands that act without one
// (`I`, Remove due date).
import { toast } from '@surface/ui';
import { dispatchBulk, type BulkPatch, type BulkStore } from './bulk-dispatch.js';
import { showBulkOutcome } from './bulk-toast.js';

/** A change the server refused whole (nothing skipped, nothing changed) already has the shell's toast. */
export function sendBulk(store: BulkStore, patches: readonly BulkPatch[]): void {
  // Nothing differs from what the issues already have: nothing to send, like a single issue (§3.6).
  if (patches.length === 0) return;
  const result = dispatchBulk(store, patches, {
    onOutcome: (outcome) => {
      if (outcome.kind === 'none' && outcome.skipped.length === 0) return;
      showBulkOutcome(outcome);
    },
  });
  if ('refused' in result) toast({ tone: 'danger', message: result.refused });
}
