// What the shell says about a rejected mutation that no open page shows itself (SPEC-002 §3.5):
// the store's `onRejected`, for a change sent after its page closed or after a reload. Pure of
// React and of the store, so the one toast per rejection is testable.
import type { Rejection } from '@surface/sync-client';
import type { ToastOptions } from '@surface/ui';
import {
  refusedDescription,
  refusedDraftText,
  refusedTextToast,
  type CopyTextDeps,
} from '../features/issues/locked-refusal.js';

export interface RejectionReportDeps {
  /** A comment's text back to its draft or **Copy text** (SPEC-013 §3.1 item 2, E21): true if so. */
  readonly queuedComment: (rejection: Rejection) => boolean;
  /** The message, naming a status this replica saw deleted when that is why (SPEC-010 E1). */
  readonly statusGone: (rejection: Rejection) => string;
  readonly toast: (options: ToastOptions) => unknown;
  readonly copyText: CopyTextDeps;
}

/** Shows one toast for `rejection`, or none when a comment's draft took its text back. */
export function reportRejection(rejection: Rejection, deps: RejectionReportDeps): void {
  // Recent history is recorded in the background: by operation name, so one sent again after a
  // reload is silent too (SPEC-023 AC-11).
  if (rejection.op === 'recent.record' || rejection.op === 'recent.remove') return;
  if (deps.queuedComment(rejection)) return;
  // A description or draft save refused after the page closed or a reload: the typed text goes with
  // the refusal, so the toast offers **Copy text**.
  const text =
    refusedDescription(rejection.op, rejection.input) ??
    refusedDraftText(rejection.op, rejection.input, rejection.message);
  if (text !== undefined) {
    deps.toast(refusedTextToast(rejection.message, text, deps.copyText));
    return;
  }
  deps.toast({ tone: 'danger', message: deps.statusGone(rejection) });
}
