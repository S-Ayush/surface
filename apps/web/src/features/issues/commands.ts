// Command-menu entries for the issue operations (SPEC-011 §6.1, SPEC-005 §4.1). "Create issue…"
// (`issue.create`) opens the composer through the `issue:create` command, the one `C` triggers
// (SPEC-012 §3.6). The composer is PLAN-012 S5, which registers that command's handler; until then
// the command is unavailable, so the menu doesn't offer the entry (`commands.isAvailable`).
// `issue.update` has no `ui`: its commands are SPEC-012 property commands (PLAN-012 S6), below.
// "Delete issue" and "Restore issue" (SPEC-015 §6.1) open the app commands `issue:delete` (the
// confirm dialog, PLAN-012 S6) and `issue:restore` (the restore flow, PLAN-015 S4), the ones
// `Mod+Backspace` and `#` trigger; until those slices register them, the menu doesn't offer them.
// "Permanently delete…" (`issue.purge`, PLAN-015 S2) opens `issue:purge`, PLAN-015 S4's dialog.
import { Team } from '@surface/domain/model';
import type { SyncStore } from '@surface/sync-client';
import type { CommandContext, CommandPage, PageItem } from '../../command-menu/model.js';
import type { OperationCommand } from '../../command-menu/sources/operations.js';
import type { PropertyCommand, PropertyTarget } from '../../command-menu/sources/properties.js';
import { readComposerWorld } from './composer-world.js';
import {
  assignToMeInput,
  readIssueFacts,
  type IssueFacts,
  type PickerKind,
} from './issue-pickers.js';
import { bulkAssignToMe, isBulkKind } from './bulk-pickers.js';
import { noteUnheld, sendBulk } from './bulk-send.js';
import { bulkPickerBody, pickerBody } from './pickers/menu-page.js';
import { openPicker } from './pickers/picker-request.js';
import { sendIssueUpdate } from './pickers/send.js';

/** The focused team, for the permission pre-check (any member may create an issue in it). */
function targetTeamRefs({ target }: CommandContext) {
  const id = target.kind === 'team' ? target.ids[0] : undefined;
  return id === undefined ? {} : { team: { id } };
}

/** The focused issue (anyone who can see an issue may delete or restore it). */
function targetIssueRefs({ target }: CommandContext) {
  const id = target.kind === 'issue' || target.kind === 'issues' ? target.ids[0] : undefined;
  return id === undefined ? {} : { issue: { id } };
}

export const ISSUE_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'issue.create': {
    opens: 'issue:create',
    refs: targetTeamRefs,
    // On a team item the menu says which team (SPEC-022 §3.11).
    title: (ctx) => {
      const id = ctx.target.kind === 'team' ? ctx.target.ids[0] : undefined;
      const key = id === undefined ? undefined : ctx.store?.pool.get(Team, id)?.key;
      return key === undefined ? 'Create issue…' : `Create issue in ${key}`;
    },
  },
  'issue.delete': {
    opens: 'issue:delete',
    refs: targetIssueRefs,
    title: (ctx) =>
      ctx.target.kind === 'issues' && ctx.target.ids.length > 1
        ? `Delete ${String(ctx.target.ids.length)} issues…`
        : 'Delete issue',
  },
  'issue.restore': {
    opens: 'issue:restore',
    refs: targetIssueRefs,
    title: (ctx) =>
      ctx.target.kind === 'issues' && ctx.target.ids.length > 1
        ? `Restore ${String(ctx.target.ids.length)} issues`
        : 'Restore issue',
  },
  // Admin only (the pre-check hides it from Members); the dialog is PLAN-015 S4's.
  'issue.purge': { opens: 'issue:purge', refs: targetIssueRefs },
};

// ---- Property commands (SPEC-012 §3.8, PLAN-012 S6) ----

/** `ui.available` and `ctx.store` hand the store over as `unknown` / nullable. */
function isSyncStore(value: unknown): value is SyncStore {
  return typeof value === 'object' && value !== null && 'pool' in value && 'dispatch' in value;
}

/** The issues of a target as the replica holds them; undefined when it holds one of them not live. */
function liveIssues(target: PropertyTarget, store: unknown): IssueFacts[] | undefined {
  if (!isSyncStore(store)) return undefined;
  const facts: IssueFacts[] = [];
  for (const id of target.ids) {
    const issue = readIssueFacts(store.pool, id);
    // An archived or deleted issue only has Restore and the copy commands (§3.8, AC-25); one the
    // replica doesn't hold can't be edited here.
    if (issue?.lifecycle !== 'live') return undefined;
    facts.push(issue);
  }
  return facts;
}

const editable = (target: PropertyTarget, store: unknown): boolean =>
  liveIssues(target, store) !== undefined;

const usesEstimates = (target: PropertyTarget, store: unknown): boolean => {
  const issues = liveIssues(target, store);
  if (issues === undefined || !isSyncStore(store)) return false;
  return issues.every((issue) => {
    const team = store.pool.get(Team, issue.teamId);
    return team !== undefined && team.estimateScale !== 'off';
  });
};

/** `{ issue: row }` for the permission pre-check; the target's first issue. */
const issueRefs = ({ target }: CommandContext) => {
  const id = target.kind === 'global' ? undefined : target.ids[0];
  return id === undefined ? {} : { issue: { id } };
};

function currentIssue(ctx: CommandContext): { store: SyncStore; facts: IssueFacts } | undefined {
  const id = ctx.target.kind === 'global' ? undefined : ctx.target.ids[0];
  if (id === undefined || ctx.store === null) return undefined;
  const facts = readIssueFacts(ctx.store.pool, id);
  return facts === undefined ? undefined : { store: ctx.store, facts };
}

/** The ids of a selection target ("12 selected issues"); undefined for one issue. */
const selectionIds = (ctx: CommandContext): readonly string[] | undefined =>
  ctx.target.kind === 'issues' ? ctx.target.ids : undefined;

const issuesLabel = (count: number) => (count === 1 ? '1 issue' : `${String(count)} issues`);

/** "ENG-142 · Fix login redirect" and the bound picker, for the issue the menu acts on. */
function pickerFrame(kind: Exclude<PickerKind, 'dueDate'>, ctx: CommandContext) {
  const ids = selectionIds(ctx);
  if (ids !== undefined) {
    // A selection (SPEC-022 §3.2): the chip counts it, and the picker changes all of it.
    return isBulkKind(kind)
      ? { chip: `${issuesLabel(ids.length)} selected`, body: bulkPickerBody(kind, ids) }
      : {};
  }
  const found = currentIssue(ctx);
  if (found === undefined) return {};
  const { facts, store } = found;
  const key = store.pool.get(Team, facts.teamId)?.key;
  const identifier =
    key === undefined || facts.number === null ? undefined : `${key}-${facts.number}`;
  return {
    chip: identifier === undefined ? facts.title : `${identifier} · ${facts.title}`,
    body: pickerBody(kind, facts.id),
  };
}

/**
 * A command-menu sub-page for a list picker (status, priority, assignee, estimate, labels): the
 * bound Property picker, the same component as the anchored popover (command-menu.md §3.5,
 * SPEC-012 D28 and D32). It owns its options and keys, so the page lists no items of its own;
 * labels keep Space to toggle and Enter to apply one `issue.update`.
 */
function pickerPage(
  kind: Exclude<PickerKind, 'dueDate'>,
  title: string,
  placeholder: string,
  /** The page's title for a selection: "Change status of 12 issues". */
  bulkTitle?: string,
) {
  return (ctx: CommandContext): CommandPage => ({
    title:
      selectionIds(ctx) === undefined || bulkTitle === undefined
        ? title
        : `${bulkTitle} ${issuesLabel(selectionIds(ctx)?.length ?? 0)}`,
    placeholder,
    ...pickerFrame(kind, ctx),
    // Where the picker takes a number key: positions (1 to 9), priority's own values (0 to 4).
    ...(kind === 'status' || kind === 'assignee'
      ? { quickKeys: ['1', '9'] as const }
      : kind === 'priority'
        ? { quickKeys: ['0', '4'] as const }
        : {}),
    items: (): readonly PageItem[] => [],
  });
}

/** Where a picker opened from the menu anchors: the panel's pill, else the focused row. */
function menuAnchor(kind: PickerKind): Element | null {
  return (
    document.querySelector(`[data-property="${kind}"]`) ??
    document.querySelector('[data-shortcut-scope="issue"] [role="row"][data-focused]')
  );
}

const common = {
  section: 'settings',
  // A selection too (SPEC-022 §3.2, PLAN-022 S15): status, priority, assignee, labels, estimate,
  // due date and Assign to me change all of it in one `issue.bulkUpdate`.
  appliesTo: ['issue', 'issues'],
  refs: issueRefs,
} as const satisfies Pick<PropertyCommand, 'section' | 'appliesTo' | 'refs'>;

/** The issues of a selection target as the replica holds them (for the commands that need no picker). */
function selectionFacts(
  ctx: CommandContext,
): { store: SyncStore; facts: IssueFacts[] } | undefined {
  const ids = selectionIds(ctx);
  if (ids === undefined || ctx.store === null) return undefined;
  const { store } = ctx;
  return {
    store,
    facts: ids.flatMap((id) => {
      const facts = readIssueFacts(store.pool, id);
      return facts === undefined ? [] : [facts];
    }),
  };
}

export const ISSUE_PROPERTY_COMMANDS: readonly PropertyCommand[] = [
  {
    ...common,
    id: 'prop:issue.status',
    title: 'Change status…',
    keywords: ['state', 'move to', 'todo', 'in progress', 'done'],
    shortcut: 'issue:status',
    available: editable,
    picker: pickerPage('status', 'Change status', 'Change status to…', 'Change status of'),
  },
  {
    ...common,
    id: 'prop:issue.priority',
    title: 'Set priority…',
    keywords: ['urgent', 'high', 'medium', 'low'],
    shortcut: 'issue:priority',
    available: editable,
    picker: pickerPage('priority', 'Set priority', 'Set priority to…', 'Set priority of'),
  },
  {
    ...common,
    id: 'prop:issue.assignee',
    title: 'Assign…',
    keywords: ['assignee', 'owner', 'person'],
    shortcut: 'issue:assignee',
    available: editable,
    picker: pickerPage('assignee', 'Assign', 'Assign to…', 'Assign'),
  },
  {
    ...common,
    id: 'prop:issue.assign-to-me',
    title: 'Assign to me',
    keywords: ['assignee', 'take', 'mine'],
    shortcut: 'issue:assign-to-me',
    available: editable,
    run: (ctx) => {
      const me = ctx.actor?.userId;
      const chosen = selectionFacts(ctx);
      if (chosen !== undefined) {
        if (me === undefined) return;
        sendBulk(
          chosen.store,
          bulkAssignToMe(readComposerWorld(chosen.store.pool, me, null, []), chosen.facts),
        );
        noteUnheld(selectionIds(ctx)?.length ?? 0, chosen.facts.length);
        return;
      }
      const found = currentIssue(ctx);
      if (found === undefined || me === undefined) return;
      const world = readComposerWorld(found.store.pool, me, null, []);
      return sendIssueUpdate(found.store, assignToMeInput(world, found.facts));
    },
  },
  {
    ...common,
    id: 'prop:issue.labels',
    title: 'Labels…',
    keywords: ['label', 'tag', 'add label', 'remove label'],
    shortcut: 'issue:labels',
    available: editable,
    picker: pickerPage('labels', 'Labels', 'Add or remove a label…', 'Change labels of'),
  },
  {
    ...common,
    id: 'prop:issue.estimate',
    title: 'Set estimate…',
    keywords: ['points', 'size', 'effort'],
    shortcut: 'issue:estimate',
    available: usesEstimates,
    picker: pickerPage('estimate', 'Set estimate', 'Set estimate to…', 'Set estimate of'),
  },
  {
    ...common,
    id: 'prop:issue.due-date',
    title: 'Set due date…',
    keywords: ['deadline', 'date', 'due'],
    shortcut: 'issue:due-date',
    available: editable,
    // A calendar and a typed date don't fit a list page, so the menu closes and the picker opens
    // anchored to the issue (the page's pill, else the focused row).
    run: (ctx) => {
      const ids = selectionIds(ctx);
      const first = ids?.[0];
      if (ids !== undefined && first !== undefined) {
        openPicker({
          kind: 'dueDate',
          issueId: first,
          issueIds: ids,
          anchor: menuAnchor('dueDate'),
        });
        return;
      }
      const found = currentIssue(ctx);
      if (found === undefined) return;
      openPicker({ kind: 'dueDate', issueId: found.facts.id, anchor: menuAnchor('dueDate') });
    },
  },
  {
    ...common,
    id: 'prop:issue.project',
    title: 'Add to project…',
    keywords: ['project', 'move to project', 'remove from project'],
    shortcut: 'issue:project',
    available: editable,
    picker: pickerPage('project', 'Add to project', 'Add to project…', 'Set project of'),
  },
  {
    ...common,
    id: 'prop:issue.cycle',
    title: 'Add to cycle…',
    keywords: ['cycle', 'sprint', 'move to cycle', 'remove from cycle'],
    shortcut: 'issue:cycle',
    available: editable,
    picker: pickerPage('cycle', 'Add to cycle', 'Add to cycle…', 'Set cycle of'),
  },
  {
    ...common,
    id: 'prop:issue.remove-due-date',
    title: 'Remove due date',
    keywords: ['clear due date', 'no deadline'],
    shortcut: 'issue:remove-due-date',
    // Offered only when an issue has one (any of a selection).
    available: (target, store) =>
      liveIssues(target, store)?.some((issue) => issue.dueDate !== null) === true,
    run: (ctx) => {
      const chosen = selectionFacts(ctx);
      if (chosen !== undefined) {
        sendBulk(
          chosen.store,
          chosen.facts
            .filter((f) => f.dueDate !== null)
            .map((f) => ({ issue: f.id, dueDate: null })),
        );
        noteUnheld(selectionIds(ctx)?.length ?? 0, chosen.facts.length);
        return;
      }
      const found = currentIssue(ctx);
      if (found === undefined || found.facts.dueDate === null) return;
      return sendIssueUpdate(found.store, { issue: found.facts.id, dueDate: null });
    },
  },
];
