// The `issue` scope's commands (SPEC-012 §3.6, §3.8; PLAN-012 S6): the property pickers
// (`S P A L Shift+E Shift+D`), assign to me (`I`), remove the due date, the copy keys, rename
// and delete. The issue list registers them for its focused row and the issue page for its open
// issue, each with the `subject` it acts on; the keys, the row and header menus and `Mod+K` then
// run the same handlers. A command whose subject isn't editable is unavailable, and its key shows
// the reason ("ENG-42 is archived. Restore it to edit it.").
import { type DocNodeJSON, type IssueLifecycle } from '@surface/domain';
import { User } from '@surface/domain/model';
import { toast } from '@surface/ui';
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { askDelete } from './delete-flow.js';
import { planCopy, runCopy, type CopyKind } from './copy-actions.js';
import { estimatesOffMessage } from './picker-options.js';
import { readComposerWorld } from './composer-world.js';
import { readPlanningChoices } from './planning-choices.js';
import {
  assignToMeInput,
  isMenuPageKind,
  lifecycleReason,
  pickerSpec,
  readIssueFacts,
  type MenuPageKind,
  type PickerKind,
} from './issue-pickers.js';
import { copyDescription, planCreateUrlCopy } from './prefill.js';
import { planningRequests } from '../planning/planning-request.js';
import { openPicker } from './pickers/picker-request.js';
import { sendIssueUpdate } from './pickers/send.js';

/** The issue a command acts on: the focused row, or the open page. */
export interface IssueSubject {
  readonly id: string;
  /** `ENG-42`; null while the number is pending. */
  readonly identifier: string | null;
  readonly title: string;
  readonly teamKey: string;
  readonly lifecycle: IssueLifecycle;
  /** The replica holds it, live, and the viewer may change it (the page isn't read-only). */
  readonly editable: boolean;
  /** For "Copy issue as Markdown": the page has it once PLAN-012 S4b mounts the description. */
  readonly description?: DocNodeJSON | null;
  /**
   * For "Copy pre-filled create issue URL": a reader of what the page itself holds of the
   * description, apart from the replica. It is called only when that command runs, inside its
   * `try`, never while the subject is built (every command builds it, so it must not parse a row).
   * It gives undefined for no answer yet, null for loaded and empty, else the document. A live page
   * and a list row leave it out: their content is read from the replica, and only when ready.
   */
  readonly pageDescription?: () => DocNodeJSON | null | undefined;
}

export interface IssueCommandOptions {
  /** What a picker opened by key or menu anchors to: the focused row, or the panel's pill. */
  readonly anchor: (kind: PickerKind) => Element | null;
  /** After a picker or the delete dialog has closed: a list moves focus back to its row. */
  readonly onOverlayClosed?: () => void;
  /** `Shift+R`: the page focuses its title; a list opens the page with the title in edit mode. */
  readonly rename: () => void;
}

export function useIssueCommands(
  subject: () => IssueSubject | undefined,
  options: IssueCommandOptions,
): void {
  const app = useApp();
  const editable = () => subject()?.editable === true;
  const deletable = () => editable() || subject()?.lifecycle === 'archived';
  const reason = () => {
    const current = subject();
    return current === undefined
      ? undefined
      : lifecycleReason(current.identifier ?? 'This issue', current.lifecycle);
  };
  const editing = { when: editable, reason };

  const openFor = (kind: PickerKind | MenuPageKind) => {
    const current = subject();
    const store = app.readyStore;
    const me = app.session?.userId;
    if (current === undefined || store === null || me === undefined) return;
    const facts = readIssueFacts(store.pool, current.id);
    if (facts === undefined) return;
    // A page of the command menu (parent, relations, move to team): nothing to anchor to.
    if (isMenuPageKind(kind)) {
      openPicker({
        kind,
        issueId: current.id,
        anchor: null,
        frame: 'menu',
        ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
      });
      return;
    }
    // `Shift+E` on a team without estimates shows the hint and opens nothing (§3.5).
    const planning =
      kind === 'project' || kind === 'cycle' ? readPlanningChoices(store.pool) : undefined;
    if (
      pickerSpec(kind, readComposerWorld(store.pool, me, null, []), facts, planning) === undefined
    ) {
      if (kind === 'estimate') toast({ message: estimatesOffMessage(current.teamKey) });
      return;
    }
    openPicker({
      kind,
      issueId: current.id,
      anchor: options.anchor(kind),
      // A property key opens the picker in the command menu's frame; the calendar stays anchored.
      ...(kind === 'dueDate' ? {} : { frame: 'menu' as const }),
      ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
    });
  };
  useCommand('issue:status', () => openFor('status'), editing);
  useCommand('issue:priority', () => openFor('priority'), editing);
  useCommand('issue:assignee', () => openFor('assignee'), editing);
  useCommand('issue:labels', () => openFor('labels'), editing);
  useCommand('issue:estimate', () => openFor('estimate'), editing);
  useCommand('issue:due-date', () => openFor('dueDate'), editing);
  useCommand('issue:project', () => openFor('project'), editing);
  useCommand('issue:cycle', () => openFor('cycle'), editing);
  useCommand('issue:set-parent', () => openFor('parent'), editing);
  useCommand('issue:mark-blocking', () => openFor('blocking'), editing);
  useCommand('issue:mark-related', () => openFor('related'), editing);
  useCommand('issue:mark-duplicate', () => openFor('duplicate'), editing);
  useCommand('issue:move-team', () => openFor('moveTeam'), editing);
  // `Mod+Shift+O`: the issue page's sub-issue field takes focus (opening the page first from a list).
  useCommand(
    'issue:add-sub-issue',
    () => {
      const current = subject();
      if (current === undefined) return;
      planningRequests.open({ kind: 'subIssue', issueId: current.id });
    },
    editing,
  );

  useCommand(
    'issue:assign-to-me',
    () => {
      const current = subject();
      const store = app.readyStore;
      const me = app.session?.userId;
      if (current === undefined || store === null || me === undefined) return;
      const facts = readIssueFacts(store.pool, current.id);
      if (facts === undefined) return;
      // Does nothing when it is already mine (§3.6).
      void sendIssueUpdate(
        store,
        assignToMeInput(readComposerWorld(store.pool, me, null, []), facts),
      );
    },
    editing,
  );
  useCommand(
    'issue:remove-due-date',
    () => {
      const current = subject();
      const store = app.readyStore;
      if (current === undefined || store === null) return;
      const facts = readIssueFacts(store.pool, current.id);
      if (facts?.dueDate == null) return;
      void sendIssueUpdate(store, { issue: facts.id, dueDate: null });
    },
    editing,
  );
  useCommand('issue:rename', options.rename, editing);

  const displayName = (): string => {
    const store = app.readyStore;
    const userId = app.session?.userId;
    if (store === null || userId === undefined) return '';
    return store.pool.get(User, userId)?.displayName ?? '';
  };
  // Copies work on any issue, archived or deleted too (§3.8).
  const copy = (kind: CopyKind) => () => {
    const current = subject();
    if (current === undefined) return;
    void runCopy(
      planCopy(kind, current, window.location.origin, displayName()),
      typeof navigator === 'undefined' ? undefined : navigator.clipboard,
    );
  };
  const anyIssue = { when: () => subject() !== undefined };
  useCommand('issue:copy-id', copy('id'), anyIssue);
  useCommand('issue:copy-url', copy('url'), anyIssue);
  useCommand('issue:copy-title', copy('title'), anyIssue);
  useCommand('issue:copy-title-link', copy('title-link'), anyIssue);
  useCommand('issue:copy-markdown', copy('markdown'), anyIssue);
  useCommand('issue:copy-branch', copy('branch'), anyIssue);
  // SPEC-023 §3.9 item 6: the link that opens a composer with this issue's values.
  useCommand(
    'issue:copy-create-url',
    () => {
      const current = subject();
      const store = app.readyStore;
      const me = app.session?.userId;
      if (current === undefined || store === null || me === undefined) return;
      const facts = readIssueFacts(store.pool, current.id);
      if (facts === undefined) return;
      // undefined: not loaded on this device (the list rows hold no description, and the copy never
      // makes a request for one); null: loaded and empty. Uploaded files are left out (§3.9 item 6).
      let description: string | null | undefined;
      let unreadable = false;
      try {
        description = copyDescription(
          store.content,
          current.id,
          current.pageDescription,
          window.location.origin,
        );
      } catch {
        // A saved description that no longer matches the schema: the normal copy error, no crash.
        unreadable = true;
      }
      void runCopy(
        unreadable
          ? { ok: false, message: "This issue's description can't be read. Reload and try again." }
          : planCreateUrlCopy(
              readComposerWorld(store.pool, me, null, []),
              facts,
              description,
              window.location.origin,
            ),
        typeof navigator === 'undefined' ? undefined : navigator.clipboard,
      );
    },
    anyIssue,
  );

  useCommand(
    'issue:delete',
    () => {
      const current = subject();
      if (current?.identifier == null) return;
      askDelete({
        issueId: current.id,
        identifier: current.identifier,
        title: current.title,
        ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
      });
    },
    // A pending issue has no number to name in the dialog. An archived issue can be deleted but
    // not edited (SPEC-015 §3.4, SPEC-012 D29); a deleted one only restored.
    {
      when: () => deletable() && subject()?.identifier != null,
      reason: () =>
        subject()?.identifier == null ? 'Wait a moment: ENG-… has no number yet.' : reason(),
    },
  );
}
