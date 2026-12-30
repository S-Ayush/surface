// The `issue` scope's commands (SPEC-012 §3.6, §3.8; PLAN-012 S6): the property pickers
// (`S P A L Shift+E Shift+D`), assign to me (`I`), remove the due date, the copy keys, rename
// and delete. The issue list registers them for its focused row and the issue page for its open
// issue, each with the `subject` it acts on; the keys, the row and header menus and `Mod+K` then
// run the same handlers. A command whose subject isn't editable is unavailable, and its key shows
// the reason ("ENG-42 is archived. Restore it to edit it.").
import { type DocNodeJSON, type IssueLifecycle } from '@surface/domain';
import { Team, User } from '@surface/domain/model';
import { toast } from '@surface/ui';
import { useApp } from '../../app/context.js';
import { targetedIds } from '../context-menu/command-target.js';
import { menuSource } from '../context-menu/issue-menu.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { askDelete } from './delete-flow.js';
import { planCopy, runCopy } from './copy-actions.js';
import { planCopyMany, type CopyManyKind, type CopyManyTarget } from './copy-selection.js';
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
import {
  bulkAssignToMe,
  bulkPickerSpec,
  isBulkKind,
  RENAME_ONE_AT_A_TIME,
} from './bulk-pickers.js';
import { sendBulk } from './bulk-send.js';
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
  /** Why it can't be edited here, when its lifecycle doesn't say. */
  readonly blocked?: string;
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
  /**
   * The issues selected in the list, in view order (PLAN-022 S15). When there are some, the
   * property keys and `I` act on all of them instead of the focused row (SPEC-022 §3.2).
   */
  readonly selection?: () => readonly string[];
}

export function useIssueCommands(
  focused: () => IssueSubject | undefined,
  options: IssueCommandOptions,
): void {
  const app = useApp();
  /** The issue the listed target names (a right-clicked row need not be the focused one). */
  const subject = (): IssueSubject | undefined => {
    const ids = targetedIds('issue', 'issues');
    const own = focused();
    const id = ids?.[0];
    if (id === undefined || own?.id === id) return own;
    return menuSource().subject?.(id) ?? fromReplica(id);
  };
  /** An issue no list shows any more, e.g. moved out of it while its menu was open. */
  const fromReplica = (id: string): IssueSubject | undefined => {
    const store = app.readyStore;
    const facts = store === null ? undefined : readIssueFacts(store.pool, id);
    if (store === null || facts === undefined) return undefined;
    const teamKey = store.pool.get(Team, facts.teamId)?.key;
    if (teamKey === undefined) return undefined;
    return {
      id,
      identifier: facts.number === null ? null : `${teamKey}-${String(facts.number)}`,
      title: facts.title,
      teamKey,
      lifecycle: facts.lifecycle,
      editable: facts.lifecycle === 'live',
    };
  };
  const anchorFor = (kind: PickerKind): Element | null => {
    const id = targetedIds('issue', 'issues')?.[0];
    return id === undefined || focused()?.id === id
      ? options.anchor(kind)
      : (menuSource().anchor?.(id) ?? null);
  };
  const editable = () => subject()?.editable === true;
  const deletable = () => editable() || subject()?.lifecycle === 'archived';
  const reason = () => {
    const current = subject();
    return current === undefined
      ? undefined
      : (current.blocked ?? lifecycleReason(current.identifier ?? 'This issue', current.lifecycle));
  };
  const selected = (): readonly string[] => {
    const ids = targetedIds('issue', 'issues');
    if (ids === undefined) return options.selection?.() ?? [];
    return ids.length > 1 ? ids : [];
  };
  /** The selection as the replica holds it; undefined when one of its issues can't be edited. */
  const selectionFacts = () => {
    const store = app.readyStore;
    if (store === null) return undefined;
    const facts = selected().flatMap((id) => {
      const one = readIssueFacts(store.pool, id);
      return one === undefined ? [] : [one];
    });
    return facts.length > 0 && facts.every((f) => f.lifecycle === 'live')
      ? { store, facts }
      : undefined;
  };
  const editing = {
    when: () => (selected().length > 0 ? selectionFacts() !== undefined : editable()),
    reason: () =>
      selected().length > 0
        ? 'Some of these issues are archived or deleted. Restore them to edit them.'
        : reason(),
  };
  /** Keys that work on one issue only: with a selection they do nothing (PLAN-022 S15). */
  const oneIssue = {
    when: () => selected().length === 0 && editable(),
    reason: () =>
      selected().length > 0 ? 'Select one issue, or clear the selection, to do this.' : reason(),
  };

  const openFor = (kind: PickerKind | MenuPageKind) => {
    const chosen = selected();
    const first = chosen[0];
    if (first !== undefined && isBulkKind(kind)) {
      const found = selectionFacts();
      const me = app.session?.userId;
      if (found === undefined || me === undefined) return;
      const spec = bulkPickerSpec(
        kind,
        readComposerWorld(found.store.pool, me, null, []),
        found.facts,
        readPlanningChoices(found.store.pool),
      );
      // The estimate key with no scale to offer says why instead of opening an empty picker.
      if (kind === 'estimate' && spec.kind === 'unavailable') {
        toast({ message: spec.message });
        return;
      }
      openPicker({
        kind,
        issueId: first,
        issueIds: chosen,
        anchor: anchorFor(kind),
        ...(kind === 'dueDate' ? {} : { frame: 'menu' as const }),
        ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
      });
      return;
    }
    // "Set parent…" takes a selection too (SPEC-030 §3); the relations and moves don't.
    if (first !== undefined && kind === 'parent') {
      if (selectionFacts() === undefined) return;
      openPicker({
        kind,
        issueId: first,
        issueIds: chosen,
        anchor: null,
        frame: 'menu',
        ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
      });
      return;
    }
    if (first !== undefined) return;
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
      anchor: anchorFor(kind),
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
  useCommand('issue:mark-blocking', () => openFor('blocking'), oneIssue);
  useCommand('issue:mark-related', () => openFor('related'), oneIssue);
  useCommand('issue:mark-duplicate', () => openFor('duplicate'), oneIssue);
  useCommand('issue:move-team', () => openFor('moveTeam'), oneIssue);
  // `Mod+Shift+O`: the issue page's sub-issue field takes focus (opening the page first from a list).
  useCommand(
    'issue:add-sub-issue',
    () => {
      const current = subject();
      if (current === undefined) return;
      planningRequests.open({ kind: 'subIssue', issueId: current.id });
    },
    oneIssue,
  );

  useCommand(
    'issue:assign-to-me',
    () => {
      const found = selected().length > 0 ? selectionFacts() : undefined;
      const mine = app.session?.userId;
      if (found !== undefined && mine !== undefined) {
        sendBulk(
          found.store,
          bulkAssignToMe(readComposerWorld(found.store.pool, mine, null, []), found.facts),
        );
        return;
      }
      if (selected().length > 0) return;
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
      const found = selected().length > 0 ? selectionFacts() : undefined;
      if (found !== undefined) {
        sendBulk(
          found.store,
          found.facts
            .filter((f) => f.dueDate !== null)
            .map((f) => ({ issue: f.id, dueDate: null })),
        );
        return;
      }
      if (selected().length > 0) return;
      const current = subject();
      const store = app.readyStore;
      if (current === undefined || store === null) return;
      const facts = readIssueFacts(store.pool, current.id);
      if (facts?.dueDate == null) return;
      void sendIssueUpdate(store, { issue: facts.id, dueDate: null });
    },
    editing,
  );
  useCommand(
    'issue:rename',
    () => {
      // Rename works on one issue (SPEC-022 §3.2): with a selection it says so and opens nothing.
      if (selected().length > 1) toast({ message: RENAME_ONE_AT_A_TIME });
      else {
        const id = targetedIds('issue')?.[0];
        if (id === undefined || focused()?.id === id) options.rename();
        else if (menuSource().subject?.(id) !== undefined) menuSource().rename?.(id);
        else toast({ message: 'This issue is no longer in this list. Open it to rename it.' });
      }
    },
    editing,
  );

  const displayName = (): string => {
    const store = app.readyStore;
    const userId = app.session?.userId;
    if (store === null || userId === undefined) return '';
    return store.pool.get(User, userId)?.displayName ?? '';
  };
  // Copies work on any issue, archived or deleted too (§3.8).
  const copy = (kind: CopyManyKind) => () => {
    const chosen = selected();
    if (chosen.length > 0) {
      // A selection: one line per issue, in view order (SPEC-022 §3.5 item 6, PLAN-022 S18).
      void runCopy(planSelectionCopy(kind), clipboard());
      return;
    }
    const current = subject();
    if (current === undefined || kind === 'everything') return;
    void runCopy(planCopy(kind, current, window.location.origin, displayName()), clipboard());
  };
  const clipboard = () => (typeof navigator === 'undefined' ? undefined : navigator.clipboard);
  /** The selection's issues as the replica holds them, for the many-issue copy builders. */
  const planSelectionCopy = (kind: CopyManyKind) => {
    const store = app.readyStore;
    if (store === null)
      return { ok: false as const, message: "Couldn't copy. Reload and try again." };
    const targets: CopyManyTarget[] = [];
    for (const id of selected()) {
      const facts = readIssueFacts(store.pool, id);
      const key = facts === undefined ? undefined : store.pool.get(Team, facts.teamId)?.key;
      if (facts === undefined) {
        const row = menuSource().lifecycle?.(id) ?? menuSource().row?.(id);
        if (row !== undefined) targets.push({ identifier: row.identifier, title: row.title });
        continue;
      }
      targets.push({
        identifier:
          key === undefined || facts.number === null ? null : `${key}-${String(facts.number)}`,
        title: facts.title,
        ...(kind === 'everything'
          ? { markdownBody: copyDescription(store.content, id, undefined, window.location.origin) }
          : {}),
      });
    }
    return planCopyMany(kind, targets, window.location.origin, displayName());
  };
  const anyIssue = { when: () => selected().length > 0 || subject() !== undefined };
  const lone = { when: () => selected().length === 0 && subject() !== undefined };
  useCommand('issue:copy-id', copy('id'), anyIssue);
  useCommand('issue:copy-url', copy('url'), anyIssue);
  useCommand('issue:copy-title', copy('title'), anyIssue);
  useCommand('issue:copy-title-link', copy('title-link'), anyIssue);
  useCommand('issue:copy-markdown', copy('markdown'), anyIssue);
  useCommand('issue:copy-branch', copy('branch'), anyIssue);
  useCommand('issue:copy-everything', copy('everything'), {
    when: () => selected().length > 0,
  });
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
    lone,
  );

  // The selection as the delete dialog names it; undefined when one of its issues can't be deleted
  // (not held, or still without a number).
  const deletions = () => {
    const store = app.readyStore;
    if (store === null) return undefined;
    const targets: { issueId: string; identifier: string; title: string }[] = [];
    for (const id of selected()) {
      const facts = readIssueFacts(store.pool, id);
      if (facts === undefined) {
        // An archive row: the server holds it, so it needs a connection (D30).
        const row = menuSource().lifecycle?.(id);
        if (row?.identifier == null || row.lifecycle !== 'archived') return undefined;
        if (store.connection !== 'online') return undefined;
        targets.push({ issueId: id, identifier: row.identifier, title: row.title });
        continue;
      }
      const key = facts === undefined ? undefined : store.pool.get(Team, facts.teamId)?.key;
      if (key === undefined || facts.number === null) return undefined;
      if (facts.lifecycle !== 'live') return undefined;
      targets.push({
        issueId: id,
        identifier: `${key}-${String(facts.number)}`,
        title: facts.title,
      });
    }
    return targets.length === 0 ? undefined : targets;
  };
  useCommand(
    'issue:delete',
    () => {
      // A selection: one dialog for all of it (SPEC-022 §3.2 item 6); the command routes by target.
      if (selected().length > 0) {
        const targets = deletions();
        const [first] = targets ?? [];
        if (targets === undefined || first === undefined) return;
        askDelete({
          ...first,
          issues: targets,
          ...(options.onOverlayClosed === undefined ? {} : { onClosed: options.onOverlayClosed }),
        });
        return;
      }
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
      when: () =>
        selected().length > 0
          ? deletions() !== undefined
          : deletable() &&
            subject()?.identifier != null &&
            // An archived issue the device doesn't hold can't be deleted offline (D30).
            !(subject()?.lifecycle === 'archived' && app.readyStore?.connection !== 'online'),
      reason: () =>
        selected().length > 0
          ? 'Some of these issues are archived, deleted or have no number yet.'
          : subject()?.identifier == null
            ? 'Wait a moment: ENG-… has no number yet.'
            : reason(),
    },
  );
}
