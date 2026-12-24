// Shows the delete dialog (SPEC-012 §3.11; PLAN-012 S6). Mounted once in `SHELL_HOSTS`.
// `Mod+Backspace`, the menus and "Delete issue" in `Mod+K` all `askDelete`; the dialog sends
// `issue.delete` (or `issue.bulkDelete`) only on **Delete**. PLAN-015 S4 owns `issue:restore` (`#`);
// `Mod+Z` is the undo stack's (PLAN-022 S22).
import { useNavigate } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { useApp } from '../../app/context.js';
import { liveSubIssueCount } from '../planning/planning-data.js';
import { DeleteIssueDialog } from './DeleteIssueDialog.js';
import { teamArchivePath } from '../archive/paths.js';
import { deleteIssue, deleteIssues, deleteRequests, type DeleteExtras } from './delete-flow.js';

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
      subIssues={
        app.readyStore === null ? 0 : liveSubIssueCount(app.readyStore.pool, request.issueId)
      }
      onConfirm={() => {
        const store = app.readyStore;
        deleteRequests.close();
        if (store === null) return;
        if (many === undefined) void deleteIssue(store, request, extras);
        else deleteIssues(store, many, extras);
      }}
      onCancel={() => {
        deleteRequests.close();
      }}
    />
  );
}
