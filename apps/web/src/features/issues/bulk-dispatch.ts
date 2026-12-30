// Sending one change to many issues (SPEC-022 §4.3; PLAN-022 S14): the selection is split, in view
// order, into operations of at most 250 patches, dispatched in that order with consecutive seqs.
// A function takes a patch per issue, so the property pickers (the same fields everywhere) and a
// move (each issue's own position) share it. Each chunk is optimistic. Nothing here talks to the
// network: the store's queue does.
import { issueBulkUpdate, type InputOf } from '@surface/operations';
import type { InverseRead } from '@surface/operations';
import type { DispatchOptions, MutationOutcome, QueueResult } from '@surface/sync-client';
import type { UndoRecord } from '../undo/controller.js';
import { undoController } from '../undo/runtime.js';
import { bulkAggregator, type BulkOutcome } from './bulk-outcome.js';
import { BULK_MAX_ISSUES, BULK_TOO_MANY, chunkSelection } from './bulk-chunks.js';

export type BulkPatch = InputOf<typeof issueBulkUpdate>['updates'][number];

/** The part of the store a bulk change needs. */
export interface BulkStore {
  /** The store before the change, for the undo entry (absent: no entry is made). */
  readView?(): InverseRead;
  dispatch(
    op: typeof issueBulkUpdate,
    input: InputOf<typeof issueBulkUpdate>,
    options?: DispatchOptions,
  ): Promise<MutationOutcome>;
}

export type BulkDispatch =
  /** Over the limit: nothing was sent. */
  | { readonly refused: string }
  | {
      readonly chunks: number;
      /** Settles with the whole change's outcome once every chunk has answered. */
      readonly outcome: Promise<BulkOutcome>;
    };

export interface BulkOptions {
  /** Hears the outcome once, wherever the user is by then (E26). */
  readonly onOutcome?: (outcome: BulkOutcome) => void;
  /** Called once after the user's own change is confirmed, to read the page's server part again. */
  readonly refreshServerPart?: () => void;
  /** Records the action for undo once, with the whole input; default: the tab's undo controller. */
  readonly record?: (store: BulkStore, patches: readonly BulkPatch[]) => UndoRecord | undefined;
}

/** The undo entry of a whole selection's change, made before its first chunk is dispatched. */
export function recordBulkUpdate(
  store: BulkStore,
  patches: readonly BulkPatch[],
): UndoRecord | undefined {
  const read = store.readView?.();
  return read === undefined
    ? undefined
    : undoController.beginAction(issueBulkUpdate, { updates: patches }, read);
}

/**
 * `patches` are in view order. Every chunk is dispatched before the first answer is awaited, so
 * their seqs follow the selection; the outcome is one for all of them.
 */
export function dispatchBulk(
  store: BulkStore,
  patches: readonly BulkPatch[],
  options: BulkOptions = {},
): BulkDispatch {
  const split = chunkSelection(patches);
  if ('refused' in split) return { refused: split.refused };
  return dispatchChunks(store, split.chunks, options);
}

/**
 * Chunks the caller has built, dispatched in the order given: a block move with no anchor below
 * sends its chunks in reverse view order so a skipped or rejected one never moves the rest
 * (SPEC-022 S19, SPEC-020 §3.6 item 6). Over the limit is refused before anything is sent.
 */
export function dispatchChunks(
  store: BulkStore,
  chunks: readonly (readonly BulkPatch[])[],
  options: BulkOptions = {},
): BulkDispatch {
  const patches = chunks.flat();
  if (patches.length > BULK_MAX_ISSUES) return { refused: BULK_TOO_MANY };
  // One undo entry for all chunks, from the store as it is before the first one (SPEC-022 §4.3).
  const recorded =
    chunks.length === 0 ? undefined : (options.record ?? recordBulkUpdate)(store, patches);
  if (chunks.length === 0) {
    return {
      chunks: 0,
      outcome: Promise.resolve({
        kind: 'updated',
        total: 0,
        changed: 0,
        skipped: [],
        confirmed: [],
        message: 'Updated 0 issues',
        undoable: false,
      }),
    };
  }
  const outcome = new Promise<BulkOutcome>((resolve) => {
    const hear = bulkAggregator(
      chunks.map((chunk) => chunk.map((patch) => patch.issue)),
      (result) => {
        if (result.confirmed.length > 0) recorded?.narrow(result.confirmed.flat());
        recorded?.settle(result.confirmed.length > 0 ? { status: 'confirmed' } : undefined);
        options.onOutcome?.(result);
        if (result.changed > 0) options.refreshServerPart?.();
        resolve(result);
      },
    );
    chunks.forEach((chunk, at) => {
      const refuse = (message: string): QueueResult => ({
        status: 'rejected',
        error: { code: 'INVALID_INPUT', message },
      });
      try {
        void store
          .dispatch(
            issueBulkUpdate,
            { updates: [...chunk] },
            { unrecorded: true, onResult: (result) => hear(at, result) },
          )
          .catch((error: unknown) =>
            hear(at, refuse(error instanceof Error ? error.message : 'That change failed.')),
          );
      } catch (error) {
        // The store did not take it (invalid input, not ready): nothing was queued for this chunk.
        hear(at, refuse(error instanceof Error ? error.message : 'That change failed.'));
      }
    });
  });
  return { chunks: chunks.length, outcome };
}
