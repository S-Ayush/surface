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
import { pickerBody } from './pickers/menu-page.js';
import { openPicker } from './pickers/picker-request.js';
import { sendIssueUpdate } from './pickers/send.js';

/** The focused team, for the permission pre-check (any member may create an issue in it). */
function targetTeamRefs({ target }: CommandContext) {
  const id = target.kind === 'team' ? target.ids[0] : undefined;
  return id === undefined ? {} : { team: { id } };
}

/** The focused issue (anyone who can see an issue may delete or restore it). */
function targetIssueRefs({ target }: CommandContext) {
  const id = target.kind === 'issue' ? target.ids[0] : undefined;
  return id === undefined ? {} : { issue: { id } };
}

export const ISSUE_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'issue.create': { opens: 'issue:create', refs: targetTeamRefs },
  'issue.delete': { opens: 'issue:delete', refs: targetIssueRefs },
  'issue.restore': { opens: 'issue:restore', refs: targetIssueRefs },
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

/** "ENG-142 · Fix login redirect" and the bound picker, for the issue the menu acts on. */
function pickerFrame(kind: Exclude<PickerKind, 'dueDate'>, ctx: CommandContext) {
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
function pickerPage(kind: Exclude<PickerKind, 'dueDate'>, title: string, placeholder: string) {
  return (ctx: CommandContext): CommandPage => ({
    title,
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
  // PLAN-014: multi-issue targets. Until then an `issues` target would update only `ids[0]`.
  appliesTo: ['issue'],
  refs: issueRefs,
} as const satisfies Pick<PropertyCommand, 'section' | 'appliesTo' | 'refs'>;

export const ISSUE_PROPERTY_COMMANDS: readonly PropertyCommand[] = [
  {
    ...common,
    id: 'prop:issue.status',
    title: 'Change status…',
    keywords: ['state', 'move to', 'todo', 'in progress', 'done'],
    shortcut: 'issue:status',
    available: editable,
    picker: pickerPage('status', 'Change status', 'Change status to…'),
  },
  {
    ...common,
    id: 'prop:issue.priority',
    title: 'Set priority…',
    keywords: ['urgent', 'high', 'medium', 'low'],
    shortcut: 'issue:priority',
    available: editable,
    picker: pickerPage('priority', 'Set priority', 'Set priority to…'),
  },
  {
    ...common,
    id: 'prop:issue.assignee',
    title: 'Assign…',
    keywords: ['assignee', 'owner', 'person'],
    shortcut: 'issue:assignee',
    available: editable,
    picker: pickerPage('assignee', 'Assign', 'Assign to…'),
  },
  {
    ...common,
    id: 'prop:issue.assign-to-me',
    title: 'Assign to me',
    keywords: ['assignee', 'take', 'mine'],
    shortcut: 'issue:assign-to-me',
    available: editable,
    run: (ctx) => {
      const found = currentIssue(ctx);
      const me = ctx.actor?.userId;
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
    picker: pickerPage('labels', 'Labels', 'Add or remove a label…'),
  },
  {
    ...common,
    id: 'prop:issue.estimate',
    title: 'Set estimate…',
    keywords: ['points', 'size', 'effort'],
    shortcut: 'issue:estimate',
    available: usesEstimates,
    picker: pickerPage('estimate', 'Set estimate', 'Set estimate to…'),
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
    picker: pickerPage('project', 'Add to project', 'Add to project…'),
  },
  {
    ...common,
    id: 'prop:issue.cycle',
    title: 'Add to cycle…',
    keywords: ['cycle', 'sprint', 'move to cycle', 'remove from cycle'],
    shortcut: 'issue:cycle',
    available: editable,
    picker: pickerPage('cycle', 'Add to cycle', 'Add to cycle…'),
  },
  {
    ...common,
    id: 'prop:issue.remove-due-date',
    title: 'Remove due date',
    keywords: ['clear due date', 'no deadline'],
    shortcut: 'issue:remove-due-date',
    // Offered only on an issue that has one.
    available: (target, store) =>
      liveIssues(target, store)?.every((issue) => issue.dueDate !== null) === true,
    run: (ctx) => {
      const found = currentIssue(ctx);
      if (found === undefined || found.facts.dueDate === null) return;
      return sendIssueUpdate(found.store, { issue: found.facts.id, dueDate: null });
    },
  },
];
