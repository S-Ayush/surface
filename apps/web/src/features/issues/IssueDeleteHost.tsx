// Shows the delete dialog and implements `Mod+Z` (SPEC-012 §3.11; PLAN-012 S6). Mounted once in
// `SHELL_HOSTS`. `Mod+Backspace`, the menus and "Delete issue" in `Mod+K` all `askDelete`; the
// dialog sends `issue.delete` only on **Delete**. PLAN-015 S4 owns `issue:restore` (`#`).
import { issuePath } from '@surface/domain';
import { useNavigate } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { DeleteIssueDialog } from './DeleteIssueDialog.js';
import { teamArchivePath } from '../archive/paths.js';
import {
  deleteIssue,
  deleteIssues,
  deleteRequests,
  lastDelete,
  restoreLastDeleted,
  type DeleteExtras,
} from './delete-flow.js';

/** The team key an identifier names (`ENG-42` gives `ENG`); a selection across teams has none. */
function commonTeamKey(identifiers: readonly string[]): string | undefined {
  const keys = new Set(identifiers.map((identifier) => identifier.replace(/-\d+$/, '')));
  const [only] = [...keys];
  return keys.size === 1 && only !== '' ? only : undefined;
}

export function IssueDeleteHost() {
  const app = useApp();
  const navigate = useNavigate();
  const request = useSyncExternalStore(
    deleteRequests.subscribe,
    deleteRequests.snapshot,
    deleteRequests.snapshot,
  );

  // Not while typing: the binding says so (`whileTyping: false`), and the field undoes its text.
  // Nothing remembered: the command is unavailable (E23).
  useCommand(
    'issue:restore-last-deleted',
    () => {
      const store = app.readyStore;
      // The restore flow (PLAN-015 S4): "Restored ENG-42" offers **Open**.
      if (store !== null) {
        void restoreLastDeleted(store, lastDelete, {
          open: (issue) => {
            void navigate({ href: issuePath(issue.identifier, '') });
          },
        });
      }
    },
    {
      // Nor while the delete dialog is open: the dialog is modal and a restore under it confuses.
      when: () =>
        app.readyStore !== null &&
        lastDelete.get() !== undefined &&
        deleteRequests.snapshot() === undefined,
    },
  );

  if (request === undefined) return null;
  const many =
    request.issues !== undefined && request.issues.length > 1 ? request.issues : undefined;
  const key = commonTeamKey(many?.map((issue) => issue.identifier) ?? [request.identifier]);
  const extras: DeleteExtras =
    key === undefined
      ? {}
      : {
          onView: () => {
            void navigate({ href: teamArchivePath(key, 'deleted') });
          },
        };
  return (
    <DeleteIssueDialog
      open
      identifier={request.identifier}
      title={request.title}
      {...(many === undefined ? {} : { count: many.length })}
      onConfirm={() => {
        const store = app.readyStore;
        deleteRequests.close();
        if (store === null) return;
        if (many === undefined) void deleteIssue(store, request, lastDelete, extras);
        else deleteIssues(store, many, extras);
      }}
      onCancel={() => {
        deleteRequests.close();
      }}
    />
  );
}
