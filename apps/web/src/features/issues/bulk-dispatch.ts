// Sending one change to many issues (SPEC-022 §4.3; PLAN-022 S14): the selection is split, in view
// order, into operations of at most 250 patches, dispatched in that order with consecutive seqs.
// A function takes a patch per issue, so the property pickers (the same fields everywhere) and a
// move (each issue's own position) share it. Each chunk is optimistic. Nothing here talks to the
// network: the store's queue does.
import { issueBulkUpdate, type InputOf } from '@surface/operations';
import type { DispatchOptions, MutationOutcome, QueueResult } from '@surface/sync-client';
import { bulkAggregator, type BulkOutcome } from './bulk-outcome.js';
import { chunkSelection } from './bulk-chunks.js';

export type BulkPatch = InputOf<typeof issueBulkUpdate>['updates'][number];

/** The part of the store a bulk change needs. */
export interface BulkStore {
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
  const { chunks } = split;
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
          .dispatch(issueBulkUpdate, { updates: chunk }, { onResult: (result) => hear(at, result) })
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
