// Restoring a selection (SPEC-022 §3.2 item 6): one `issue.bulkRestore` for the bar, `#`, the menu
// and `Mod+K`. Archived and deleted issues are never in the replica, so it needs a connection (D30).
import { toast } from '@surface/ui';
import type { SyncStore } from '@surface/sync-client';
import { dispatchBulkLifecycle } from '../issues/bulk-lifecycle.js';
import { lifecycleEvents } from './lifecycle-events.js';
import { RESTORE_NEEDS_NETWORK } from './restore-flow.js';

export function restoreSelection(store: SyncStore, ids: readonly string[]): void {
  if (store.connection !== 'online') {
    toast({ message: RESTORE_NEEDS_NETWORK });
    return;
  }
  for (const issueId of ids) lifecycleEvents.emit({ kind: 'restoring', issueId });
  const result = dispatchBulkLifecycle(store, 'restore', ids, (outcome) => {
    const confirmed = new Set(outcome.confirmed.flat());
    for (const issueId of ids) {
      lifecycleEvents.emit({
        kind: confirmed.has(issueId) ? 'confirmed' : 'refused',
        op: 'restore',
        issueId,
      });
    }
    if (outcome.kind === 'none' && outcome.skipped.length === 0) return;
    toast({ message: outcome.message, tone: outcome.kind === 'none' ? 'danger' : 'neutral' });
  });
  if ('refused' in result) toast({ tone: 'danger', message: result.refused });
}
