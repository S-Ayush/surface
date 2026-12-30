// The bar for a selection on the archive pages (SPEC-015 §3.3, SPEC-022 §3.3; PLAN-022 S16):
// Restore for all of it, and Delete on the archived tab. The list behind it is read in pages, so
// the bar says when there are more rows than the ones loaded and selectable.
import { BulkActionBar, toast, type BulkAction } from '@surface/ui';
import { useApp } from '../../app/context.js';
import { dispatchBulkLifecycle } from '../issues/bulk-lifecycle.js';
import { askDelete } from '../issues/delete-flow.js';
import { lifecycleEvents } from './lifecycle-events.js';
import { RESTORE_NEEDS_NETWORK } from './restore-flow.js';
import type { LifecycleSubject } from './useLifecycleCommands.js';

export interface ArchiveBulkBarProps {
  /** The selected rows the page holds, in view order. */
  readonly subjects: readonly LifecycleSubject[];
  readonly hasMore: boolean;
  readonly onClear: () => void;
  readonly onOverlayClosed?: () => void;
}

export function archiveSummary(count: number, hasMore: boolean): string {
  return `${String(count)} selected${hasMore ? ' · more not loaded' : ''}`;
}

export function ArchiveBulkBar({
  subjects,
  hasMore,
  onClear,
  onOverlayClosed,
}: ArchiveBulkBarProps) {
  const app = useApp();
  const restore = () => {
    const store = app.readyStore;
    if (store === null) return;
    if (store.connection !== 'online') {
      toast({ message: RESTORE_NEEDS_NETWORK });
      return;
    }
    const ids = subjects.map((subject) => subject.id);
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
    onClear();
  };
  const remove = () => {
    const issues = subjects.flatMap((s) =>
      s.identifier === null ? [] : [{ issueId: s.id, identifier: s.identifier, title: s.title }],
    );
    const [first] = issues;
    if (first === undefined) return;
    askDelete({
      ...first,
      issues,
      ...(onOverlayClosed === undefined ? {} : { onClosed: onOverlayClosed }),
    });
  };
  const deletable = subjects.every((subject) => subject.lifecycle === 'archived');
  const actions: BulkAction[] = [
    { id: 'restore', label: 'Restore', onAction: restore },
    ...(deletable ? [{ id: 'delete', label: 'Delete…', destructive: true, onAction: remove }] : []),
  ];
  return (
    <BulkActionBar
      label={`Actions for ${String(subjects.length)} issues`}
      summary={archiveSummary(subjects.length, hasMore)}
      actions={actions}
      onClear={onClear}
    />
  );
}
