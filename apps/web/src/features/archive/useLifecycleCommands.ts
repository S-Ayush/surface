// The commands that act on an archived or deleted issue (SPEC-015 §3.4, §7, AC-14, AC-15; PLAN-015
// S4): Restore (`#`, the menus, "Restore issue" in `Mod+K`) and Permanently delete… (Admins, no
// key). The issue page registers them for its issue and the archive list for its focused row,
// next to PLAN-012 S6's `useIssueCommands`. The operations' `ui.available` leaves an issue the
// replica doesn't hold to the server; these handlers' `when` refine it with what the page or the
// row knows, so the menu offers Restore only on an archived issue, or a deleted one before its
// `purgeAfter`.
import { canRestore, issuePath, lifecycleRefusal, type IssueLifecycle } from '@surface/domain';
import { useNavigate } from '@tanstack/react-router';
import { useApp } from '../../app/context.js';
import { targetedIds } from '../context-menu/command-target.js';
import { menuSource } from '../context-menu/issue-menu.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { askPurge } from './purge-flow.js';
import { RESTORE_NEEDS_NETWORK, restoreIssue, type RestoreTarget } from './restore-flow.js';
import { restoreSelection } from './restore-selection.js';

export interface LifecycleSubject {
  readonly id: string;
  /** `ENG-42`; null while the number is pending (a pending issue is live). */
  readonly identifier: string | null;
  readonly title: string;
  readonly lifecycle: IssueLifecycle;
  /** When it was deleted, if known: Restore stops at its `purgeAfter` (D6). */
  readonly deletedAt?: string | null;
}

/** Whether `subject` can be restored at `now`: archived, or deleted before its purgeAfter. */
export function restorable(subject: LifecycleSubject, now: Date = new Date()): boolean {
  if (subject.identifier === null) return false;
  switch (subject.lifecycle) {
    case 'live':
      return false;
    case 'archived':
      return true;
    case 'deleted':
      // Without the time the server decides (and refuses past purgeAfter, E4).
      return (
        subject.deletedAt == null ||
        canRestore({ archivedAt: null, deletedAt: subject.deletedAt }, now)
      );
  }
}

/**
 * The page's or row's lifecycle commands. `onOverlayClosed`: focus back to the row. `needsNetwork`:
 * the archive list, where a restore never queues (§3.3 item 7).
 */
export function useLifecycleCommands(
  focused: () => LifecycleSubject | undefined,
  options: {
    readonly onOverlayClosed?: () => void;
    readonly needsNetwork?: boolean;
    /** The selected rows of a list: `#` then restores all of them (SPEC-022 §3.2 item 6). */
    readonly selection?: () => readonly string[];
  } = {},
): void {
  const app = useApp();
  const subject = (): LifecycleSubject | undefined => {
    const id = targetedIds('issue')?.[0];
    const own = focused();
    return id === undefined || own?.id === id ? own : menuSource().lifecycle?.(id);
  };
  const offline = () => options.needsNetwork === true && app.readyStore?.connection !== 'online';
  /** The selection a command is for: a menu's own target, else the list's. */
  const chosen = (): readonly string[] => {
    const ids = targetedIds('issue', 'issues');
    if (ids === undefined) return options.selection?.() ?? [];
    return ids.length > 1 ? ids : [];
  };
  const allRestorable = (ids: readonly string[]) =>
    ids.every((id) => {
      const one = menuSource().lifecycle?.(id);
      return one !== undefined && restorable(one);
    });
  const navigate = useNavigate();
  const open = (issue: RestoreTarget) => {
    void navigate({ href: issuePath(issue.identifier, '') });
  };

  useCommand(
    'issue:restore',
    () => {
      const current = subject();
      const store = app.readyStore;
      const ids = chosen();
      if (ids.length > 0) {
        if (store !== null && !offline() && allRestorable(ids)) restoreSelection(store, ids);
        return;
      }
      if (current?.identifier == null || store === null || !restorable(current) || offline()) {
        return;
      }
      void restoreIssue(store, { id: current.id, identifier: current.identifier }, { open });
    },
    {
      when: () => {
        if (app.readyStore === null || offline()) return false;
        const ids = chosen();
        if (ids.length > 0) return allRestorable(ids);
        const current = subject();
        return current !== undefined && restorable(current);
      },
      reason: () => {
        const current = subject();
        if (current !== undefined && restorable(current) && offline()) return RESTORE_NEEDS_NETWORK;
        // Only a deleted issue past its purgeAfter has a reason; `#` on a live one does nothing.
        if (current?.identifier == null || current.lifecycle !== 'deleted') return undefined;
        return restorable(current) ? undefined : lifecycleRefusal(current.identifier, 'expired');
      },
    },
  );

  useCommand(
    'issue:purge',
    () => {
      const current = subject();
      if (current?.identifier == null || current.lifecycle !== 'deleted') return;
      askPurge({
        issueId: current.id,
        identifier: current.identifier,
        title: current.title,
        ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
      });
    },
    {
      // Admins only (SPEC-015 §5.3), on a deleted issue; the server checks both again.
      when: () => {
        const current = subject();
        return (
          app.isAdmin() === true && current?.lifecycle === 'deleted' && current.identifier !== null
        );
      },
    },
  );
}
