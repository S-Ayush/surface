// The one toast for a bulk change (SPEC-022 §3.2, E29; PLAN-022 S14): "Updated 12 issues" with
// Undo, or a partial or empty result with the reasons and Show all. The toast host takes one
// action, so Undo is offered when everything changed and Show all when something was left out
// (the undo of a partial change is `Mod+Z`, S22). Not called for a change that was wholly refused:
// SPEC-012's rejection toast already says so.
import { toast, type ToastOptions } from '@surface/ui';
import type { BulkOutcome } from './bulk-outcome.js';

export interface BulkToastHooks {
  /** Undoes the change the outcome describes (S22). Absent: no Undo is offered. */
  readonly onUndo?: (() => void) | undefined;
  /** Opens the list of skipped issues with their reasons. */
  readonly onShowAll?: (() => void) | undefined;
}

export function bulkToast(outcome: BulkOutcome, hooks: BulkToastHooks = {}): ToastOptions {
  const tone =
    outcome.kind === 'updated' ? 'success' : outcome.kind === 'none' ? 'danger' : 'neutral';
  if (outcome.kind === 'updated' && outcome.undoable && hooks.onUndo !== undefined) {
    return { message: outcome.message, tone, action: { label: 'Undo', onAction: hooks.onUndo } };
  }
  if (outcome.skipped.length > 0 && hooks.onShowAll !== undefined) {
    return {
      message: outcome.message,
      tone,
      action: { label: 'Show all', onAction: hooks.onShowAll },
    };
  }
  return { message: outcome.message, tone };
}

export function showBulkOutcome(outcome: BulkOutcome, hooks: BulkToastHooks = {}): string {
  return toast(bulkToast(outcome, hooks));
}
