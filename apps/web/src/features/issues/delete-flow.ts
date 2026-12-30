// Deleting an issue (SPEC-012 §3.11, SPEC-015 §3.1; PLAN-012 S6). Pure of React: `askDelete`
// leaves a request the dialog host shows and `deleteIssue` runs the operation. Taking a delete back
// is the undo stack's (`Mod+Z`, PLAN-022 S22): a delete is an ordinary entry there.
import { Issue } from '@surface/domain/model';
import { issueDelete } from '@surface/operations';
import { toast as showToast, type ToastOptions } from '@surface/ui';
import { lifecycleEvents } from '../archive/lifecycle-events.js';
import { submitMutation, toastIfFailed, type MutationStore } from '../teams/submit.js';
import { announce } from './announcer.js';
import { AVAILABLE_WHEN_ONLINE, bulkAvailability } from './bulk-availability.js';
import { dispatchBulkLifecycle, type BulkLifecycleStore } from './bulk-lifecycle.js';

/** An issue a delete names. */
export interface DeleteTarget {
  readonly issueId: string;
  /** `ENG-42`: a pending issue has none and is never offered Delete. */
  readonly identifier: string;
}

export interface DeleteRequest {
  /** The issue; for a selection, the first one. */
  readonly issueId: string;
  /** `ENG-42`: a pending issue has none and is never offered Delete. */
  readonly identifier: string;
  readonly title: string;
  /**
   * A selection (PLAN-022 S16): all of these are deleted, in view order, and the dialog reads
   * "Delete 12 issues?". Absent: the one issue above.
   */
  readonly issues?: readonly DeleteTarget[];
  /** Called once the dialog has closed, confirmed or not: a list moves focus back to its row. */
  readonly onClosed?: () => void;
}

/** One dialog at a time, like `PickerRequests`. */
export class DeleteRequests {
  #current: DeleteRequest | undefined;
  readonly #listeners = new Set<() => void>();

  ask(request: DeleteRequest): void {
    this.#current = request;
    this.#emit();
  }

  /** Closes the dialog and tells the request. */
  close(): void {
    const request = this.#current;
    if (request === undefined) return;
    this.#current = undefined;
    this.#emit();
    request.onClosed?.();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  snapshot = (): DeleteRequest | undefined => this.#current;

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}

export const deleteRequests = new DeleteRequests();

export const askDelete = (request: DeleteRequest): void => {
  deleteRequests.ask(request);
};

export const RESTORE_HINT = 'You can restore deleted issues from the archive';

/** "Deleted ENG-42" / "Deleted 12 issues" with where to find them (SPEC-022 §3.2 item 6, D7). */
export function deletedToast(message: string, onView: (() => void) | undefined): ToastOptions {
  return {
    message: `${message}. ${RESTORE_HINT}`,
    ...(onView === undefined
      ? {}
      : { action: { label: 'View recently deleted', onAction: onView } }),
  };
}

/** What a delete flow may be given besides the store: the toast and the archive link. */
export interface DeleteExtras {
  readonly toast?: (options: ToastOptions) => unknown;
  /** Opens the team's archive page on its Deleted tab; absent when the issues span teams. */
  readonly onView?: () => void;
}

/**
 * The confirmed delete. The optimistic change removes the issue at once and a refusal returns it
 * (SPEC-015 E25); there is no Undo toast (D8), and the live region says what happened.
 */
export async function deleteIssue(
  store: MutationStore,
  issue: { readonly issueId: string; readonly identifier: string },
  extras: DeleteExtras = {},
): Promise<void> {
  announce(`${issue.identifier} deleted`);
  // At once, like the issue leaving the list; a refusal then has the shell's toast.
  (extras.toast ?? showToast)(deletedToast(`Deleted ${issue.identifier}`, extras.onView));
  const result = await submitMutation(store, issueDelete, { issue: issue.issueId });
  // A refusal is the shell's toast with the server's message; the undo stack drops its entry.
  if (result.kind === 'rejected' || result.kind === 'failed') {
    lifecycleEvents.emit({ kind: 'refused', op: 'delete', issueId: issue.issueId });
  }
  // The archive page refreshes on the user's own confirmations (SPEC-015 §3.3 item 6).
  if (result.kind === 'confirmed') {
    lifecycleEvents.emit({ kind: 'confirmed', op: 'delete', issueId: issue.issueId });
  }
  toastIfFailed(result);
}

/**
 * Deleting a selection (SPEC-022 §3.2 item 6; PLAN-022 S16): `issue.bulkDelete` in chunks, the
 * issues leave the lists at once, and one toast says what was deleted. A change the server refused
 * whole has the shell's toast; the issues come back. `Mod+Z` is the undo stack's (S22).
 */
export function deleteIssues(
  store: BulkLifecycleStore & {
    readonly connection?: string;
    readonly pool?: { get(model: typeof Issue, id: string): unknown };
  },
  issues: readonly DeleteTarget[],
  extras: DeleteExtras = {},
): void {
  if (issues.length === 0) return;
  const show = extras.toast ?? showToast;
  // An issue the device doesn't hold (an archived one) can't be deleted offline (D30).
  const { available, hint } = bulkAvailability(
    issues.map((issue) => issue.issueId),
    {
      isHeld: (id) => store.pool?.get(Issue, id) !== undefined,
      online: store.connection === undefined || store.connection === 'online',
    },
  );
  if (!available) {
    show({ tone: 'danger', message: hint ?? AVAILABLE_WHEN_ONLINE });
    return;
  }
  const result = dispatchBulkLifecycle(
    store,
    'delete',
    issues.map((issue) => issue.issueId),
    (outcome) => {
      const left = new Set(outcome.skipped.map((line) => line.issue));
      const confirmed = new Set(outcome.confirmed.flat());
      for (const { issueId } of issues) {
        if (confirmed.has(issueId) && !left.has(issueId)) {
          lifecycleEvents.emit({ kind: 'confirmed', op: 'delete', issueId });
        } else {
          lifecycleEvents.emit({ kind: 'refused', op: 'delete', issueId });
        }
      }
      // Refused whole: the shell already said why.
      if (outcome.kind === 'none' && outcome.skipped.length === 0) return;
      if (outcome.changed === outcome.total) {
        show(deletedToast(outcome.message, extras.onView));
      } else {
        show({ message: outcome.message, tone: outcome.kind === 'none' ? 'danger' : 'neutral' });
      }
    },
  );
  if ('refused' in result) {
    show({ tone: 'danger', message: result.refused });
    return;
  }
  announce(
    issues.length === 1
      ? `${issues[0]?.identifier ?? 'Issue'} deleted`
      : `${issues.length} issues deleted`,
  );
}
