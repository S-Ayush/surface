// Deleting or restoring a selection (SPEC-022 §3.2 item 6, §4.3; PLAN-022 S16): the issues are
// named by id, in view order, in chunks of at most 250 (`issue.bulkDelete`, `issue.bulkRestore`),
// dispatched in that order; the outcome is one for all chunks, in the delete or restore wording.
import { issueBulkDelete, issueBulkRestore, type InputOf } from '@surface/operations';
import type { InverseRead } from '@surface/operations';
import type { DispatchOptions, MutationOutcome, QueueResult } from '@surface/sync-client';
import { undoController } from '../undo/runtime.js';
import { chunkSelection } from './bulk-chunks.js';
import { bulkAggregator, type BulkOutcome, type BulkWords } from './bulk-outcome.js';

export const DELETE_WORDS: BulkWords = {
  past: 'Deleted',
  notDone: 'deleted',
  lost: 'Deleted. Some issues may not have been deleted.',
};

export const RESTORE_WORDS: BulkWords = {
  past: 'Restored',
  notDone: 'restored',
  lost: 'Restored. Some issues may not have been restored.',
};

type LifecycleOp = typeof issueBulkDelete | typeof issueBulkRestore;

export interface BulkLifecycleStore {
  /** The store before the change, for the undo entry (absent: no entry is made). */
  readView?(): InverseRead;
  dispatch(
    op: LifecycleOp,
    input: InputOf<LifecycleOp>,
    options?: DispatchOptions,
  ): Promise<MutationOutcome>;
}

export type LifecycleDispatch =
  | { readonly refused: string }
  | { readonly chunks: number; readonly outcome: Promise<BulkOutcome> };

/** `issues` are in view order. Every chunk is dispatched before the first answer is awaited. */
export function dispatchBulkLifecycle(
  store: BulkLifecycleStore,
  kind: 'delete' | 'restore',
  issues: readonly string[],
  onOutcome?: (outcome: BulkOutcome) => void,
): LifecycleDispatch {
  const split = chunkSelection(issues);
  if ('refused' in split) return { refused: split.refused };
  const { chunks } = split;
  const op = kind === 'delete' ? issueBulkDelete : issueBulkRestore;
  const words = kind === 'delete' ? DELETE_WORDS : RESTORE_WORDS;
  // One undo entry for all chunks, from the store before the first (SPEC-022 §4.3).
  const read = chunks.length === 0 ? undefined : store.readView?.();
  const recorded =
    read === undefined ? undefined : undoController.beginAction(op, { issues: [...issues] }, read);
  const outcome = new Promise<BulkOutcome>((resolve) => {
    const hear = bulkAggregator(
      chunks,
      (result) => {
        if (result.confirmed.length > 0) recorded?.narrow(result.confirmed.flat());
        recorded?.settle(result.confirmed.length > 0 ? { status: 'confirmed' } : undefined);
        onOutcome?.(result);
        resolve(result);
      },
      words,
    );
    chunks.forEach((chunk, at) => {
      const refuse = (message: string): QueueResult => ({
        status: 'rejected',
        error: { code: 'INVALID_INPUT', message },
      });
      try {
        void store
          .dispatch(
            op,
            { issues: chunk },
            { unrecorded: true, onResult: (result) => hear(at, result) },
          )
          .catch((error: unknown) =>
            hear(at, refuse(error instanceof Error ? error.message : 'That change failed.')),
          );
      } catch (error) {
        hear(at, refuse(error instanceof Error ? error.message : 'That change failed.'));
      }
    });
  });
  return { chunks: chunks.length, outcome };
}
