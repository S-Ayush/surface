// The right-click menu of an issue and of a selection (SPEC-022 §3.5, PLAN-022 S29), in Linear's
// layout: property submenus, Create related, Copy, favorite, move and delete. Every item acts on
// the ids of the menu's target, never on the focused row. The list and the board say what only
// they know through `useIssueMenuSource`; the rest is read from the replica.
import { PRIORITIES, uuidv7 } from '@surface/domain';
import { Favorite, Team, User } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { PriorityIcon, StatusIcon, toast, type MenuEntry } from '@surface/ui';
import {
  ArchiveRestore,
  Box,
  Calendar,
  CircleDot,
  Copy,
  Gauge,
  Pencil,
  RefreshCcw,
  SignalHigh,
  Spline,
  Star,
  Tag,
  Trash2,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { createElement, useEffect, useRef, type ReactNode } from 'react';
import {
  contextTargetProps,
  contextTargets,
  type ItemTarget,
} from '../../command-menu/context-targets.js';
import { useApp } from '../../app/context.js';
import { shortcutsFor } from '../../command-menu/sources/shortcuts.js';
import type { CommandId } from '../../commands/catalog.js';
import {
  bulkAssignToMe,
  bulkDueDate,
  bulkLabelChoice,
  bulkPickerSpec,
  bulkSingleChoice,
} from '../issues/bulk-pickers.js';
import { sendBulk } from '../issues/bulk-send.js';
import { readComposerWorld } from '../issues/composer-world.js';
import { planCopy, runCopy, type CopyKind } from '../issues/copy-actions.js';
import { planCopyMany, type CopyManyTarget } from '../issues/copy-selection.js';
import { askDelete } from '../issues/delete-flow.js';
import {
  assignToMeInput,
  labelsInput,
  pickerSpec,
  readIssueFacts,
  singleInput,
  type IssueFacts,
  type MenuPageKind,
  type PickerKind,
} from '../issues/issue-pickers.js';
import { openPicker } from '../issues/pickers/picker-request.js';
import { sendIssueUpdate } from '../issues/pickers/send.js';
import { readPlanningChoices } from '../issues/planning-choices.js';
import { copyDescription } from '../issues/prefill.js';
import { planningRequests } from '../planning/planning-request.js';

/** An issue as a row knows it, for one the replica doesn't hold (an archive or search row). */
export interface MenuIssue {
  readonly identifier: string | null;
  readonly title: string;
}

/** What only the list or board knows. Every member is optional for a surface that lacks it. */
export interface IssueMenuSource {
  readonly selection?: () => readonly string[];
  readonly row?: (issueId: string) => MenuIssue | undefined;
  /** What a picker opened from the menu anchors to. */
  readonly anchor?: (issueId: string) => Element | null;
  /** After a picker or dialog closes: focus goes back to the row. */
  readonly refocus?: () => void;
  readonly rename?: (issueId: string) => void;
  /** For an archived or deleted row that can be restored. */
  readonly restore?: (issueId: string) => (() => void) | undefined;
}

const sources: { current: IssueMenuSource }[] = [];

const source = (): IssueMenuSource => sources.at(-1)?.current ?? {};

/** The signed-in user, from the newest surface that draws issues. */
let signedIn: () => string | undefined = () => undefined;

export function useIssueMenuSource(value: IssueMenuSource): void {
  const app = useApp();
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
    signedIn = () => app.session?.userId;
    if (contextTargets.get('issue') === undefined) registerIssueMenu(() => signedIn());
  });
  useEffect(() => {
    sources.push(latest);
    return () => {
      sources.splice(sources.indexOf(latest), 1);
    };
  }, []);
}

/** For the focusable element of an issue row or card, or the element around it. */
export const issueMenuProps = (issueId: string) => contextTargetProps('issue', issueId);

const icon = (Icon: typeof Tag): ReactNode => createElement(Icon, { 'aria-hidden': true });

const hint = (command: CommandId) => {
  const keys = shortcutsFor(command)[0];
  return keys === undefined ? {} : { shortcut: keys };
};

type Item = Extract<MenuEntry, { type: 'item' }>;

const item = (label: string, onSelect: () => void, extra: Partial<Item> = {}): Item => ({
  type: 'item',
  label,
  onSelect,
  ...extra,
});

const submenu = (
  label: string,
  iconOf: typeof Tag,
  items: readonly MenuEntry[],
  command?: CommandId,
): MenuEntry[] =>
  items.length === 0
    ? []
    : [
        {
          type: 'submenu',
          label,
          icon: icon(iconOf),
          items,
          ...(command === undefined ? {} : hint(command)),
        },
      ];

const clipboard = () => (typeof navigator === 'undefined' ? undefined : navigator.clipboard);

function isoDay(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Linear's due date presets, from `today`. */
export function duePresets(today: Date): readonly { label: string; value: string }[] {
  const plus = (days: number) =>
    isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days));
  return [
    { label: 'Tomorrow', value: plus(1) },
    // Friday of this week; on a weekend, next week's.
    { label: 'End of this week', value: plus((5 - today.getDay() + 7) % 7) },
    { label: 'In one week', value: plus(7) },
  ];
}

const identifierOf = (store: SyncStore, facts: IssueFacts): string | null => {
  const key = store.pool.get(Team, facts.teamId)?.key;
  return key === undefined || facts.number === null ? null : `${key}-${String(facts.number)}`;
};

/** What the menu knows about one of its issues. */
function describeIssue(store: SyncStore, id: string): MenuIssue | undefined {
  const facts = readIssueFacts(store.pool, id);
  return facts === undefined
    ? source().row?.(id)
    : { identifier: identifierOf(store, facts), title: facts.title };
}

function copyMenu(store: SyncStore, me: string, ids: readonly string[]): MenuEntry[] {
  const single = ids.length === 1;
  const name = () => store.pool.get(User, me)?.displayName ?? '';
  const copy = (kind: CopyKind) => () => {
    const targets = ids.flatMap((id): (CopyManyTarget & { id: string })[] => {
      const found = describeIssue(store, id);
      return found === undefined ? [] : [{ ...found, id }];
    });
    const [first] = targets;
    if (first === undefined) return;
    const origin = window.location.origin;
    void runCopy(
      single
        ? planCopy(kind, first, origin, name())
        : planCopyMany(
            kind,
            targets.map((t) => ({
              ...t,
              ...(kind === 'markdown'
                ? { markdownBody: copyDescription(store.content, t.id, undefined, origin) }
                : {}),
            })),
            origin,
            name(),
          ),
      clipboard(),
    );
  };
  const entry = (kind: CopyKind, one: string, many: string, command: CommandId) =>
    item(single ? one : many, copy(kind), hint(command));
  return submenu('Copy', Copy, [
    entry('id', 'Copy ID', 'Copy IDs', 'issue:copy-id'),
    entry('url', 'Copy URL', 'Copy URLs', 'issue:copy-url'),
    entry('title', 'Copy title', 'Copy titles', 'issue:copy-title'),
    entry('title-link', 'Copy title as link', 'Copy titles as links', 'issue:copy-title-link'),
    entry('markdown', 'Copy issue as Markdown', 'Copy issues as Markdown', 'issue:copy-markdown'),
    entry('branch', 'Copy git branch name', 'Copy git branch names', 'issue:copy-branch'),
  ]);
}

function favoriteItem(store: SyncStore, me: string, issueId: string): MenuEntry {
  const row = store.pool
    .all(Favorite)
    .find((f) => f.userId === me && f.target === 'issue' && f.issueId === issueId);
  return item(
    row === undefined ? 'Add to favorites' : 'Remove favorite',
    () => {
      const failed = () => {
        toast({ tone: 'danger', message: 'Your favorites could not be changed. Try again.' });
      };
      try {
        const sent =
          row === undefined
            ? store.dispatch(favoriteAdd, { id: uuidv7(), target: { issue: issueId } })
            : store.dispatch(favoriteRemove, { favorite: row.id });
        sent.then(undefined, failed);
      } catch (error) {
        // The cap is refused before anything is sent, with the server's own message.
        if (error instanceof Error) toast({ message: error.message });
        else failed();
      }
    },
    { icon: icon(Star), ...hint('issue:favorite') },
  );
}

/** The property submenus for live issues the replica holds. */
function propertyEntries(store: SyncStore, me: string, facts: readonly IssueFacts[]): MenuEntry[] {
  const [first] = facts;
  if (first === undefined) return [];
  const world = readComposerWorld(store.pool, me, null, []);
  const planning = readPlanningChoices(store.pool);
  const one = facts.length === 1 ? first : undefined;
  // Read again when chosen: another client may have changed the issues since the menu opened.
  const fresh = () =>
    facts.flatMap((f) => {
      const now = readIssueFacts(store.pool, f.id);
      return now === undefined ? [] : [now];
    });
  const single = (
    kind: 'status' | 'priority' | 'assignee' | 'estimate' | 'project' | 'cycle',
    iconOf: (id: string) => ReactNode = () => undefined,
  ): MenuEntry[] => {
    const spec =
      one !== undefined
        ? pickerSpec(kind, world, one, planning)
        : kind === 'project' || kind === 'cycle'
          ? undefined
          : bulkPickerSpec(kind, world, facts);
    if (spec === undefined || spec.kind === 'unavailable' || spec.mode !== 'single') return [];
    return spec.options.map((option) =>
      item(
        option.label,
        () => {
          const now = fresh();
          const [issue] = now;
          if (one !== undefined) {
            if (issue !== undefined) {
              void sendIssueUpdate(store, singleInput(kind, issue, option.id));
            }
          } else if (kind !== 'project' && kind !== 'cycle') {
            const byName = kind === 'status' && new Set(now.map((f) => f.teamId)).size > 1;
            sendBulk(store, bulkSingleChoice(kind, now, option.id, { byName }));
          }
        },
        {
          ...(iconOf(option.id) === undefined ? {} : { icon: iconOf(option.id) }),
          checked: spec.value === option.id,
        },
      ),
    );
  };

  const statusIcon = (id: string) => {
    const status =
      world.statuses.find((s) => s.id === id) ??
      world.statuses.find((s) => s.name === id && s.teamId === first.teamId);
    return status === undefined
      ? undefined
      : createElement(StatusIcon, { category: status.category, color: status.color });
  };
  const priorityIcon = (id: string) => {
    const priority = PRIORITIES.find((p) => String(p.value) === id);
    return priority === undefined
      ? undefined
      : createElement(PriorityIcon, { priority: priority.value });
  };

  const labels = (): MenuEntry[] => {
    const spec =
      one !== undefined ? pickerSpec('labels', world, one) : bulkPickerSpec('labels', world, facts);
    if (spec === undefined || spec.kind !== 'labels') return [];
    return spec.options.map((option): MenuEntry => ({
      type: 'checkbox',
      label: option.label,
      keepOpen: true,
      checked:
        'values' in spec ? spec.values.includes(option.id) : spec.states[option.id] === 'all',
      onCheckedChange: (checked) => {
        const now = fresh();
        const [issue] = now;
        if (issue === undefined) return;
        const opened = checked ? [] : [option.id];
        const chosen = checked ? [option.id] : [];
        if (one !== undefined) void sendIssueUpdate(store, labelsInput(issue, opened, chosen));
        else sendBulk(store, bulkLabelChoice(now, opened, chosen));
      },
    }));
  };

  const setDue = (dueDate: string | null) => () => {
    const now = fresh();
    const [issue] = now;
    if (one === undefined) sendBulk(store, bulkDueDate(now, dueDate));
    else if (issue !== undefined && issue.dueDate !== dueDate) {
      void sendIssueUpdate(store, { issue: issue.id, dueDate });
    }
  };
  const picker = (kind: PickerKind | MenuPageKind, frame?: 'menu') => () => {
    const refocus = source().refocus;
    openPicker({
      kind,
      issueId: first.id,
      ...(one === undefined ? { issueIds: facts.map((f) => f.id) } : {}),
      anchor: source().anchor?.(first.id) ?? null,
      ...(frame === undefined ? {} : { frame }),
      ...(refocus === undefined ? {} : { onClosed: refocus }),
    });
  };
  const hasDue = facts.some((f) => f.dueDate !== null);
  const due: MenuEntry[] = [
    ...duePresets(new Date()).map((preset) => item(preset.label, setDue(preset.value))),
    item('Custom date…', picker('dueDate'), hint('issue:due-date')),
    ...(hasDue ? [item('Remove due date', setDue(null), hint('issue:remove-due-date'))] : []),
  ];

  const assignToMe = () => {
    const now = fresh();
    const [issue] = now;
    if (one === undefined) sendBulk(store, bulkAssignToMe(world, now));
    else if (issue !== undefined) void sendIssueUpdate(store, assignToMeInput(world, issue));
  };
  const rename = source().rename;
  const related: MenuEntry[] =
    one === undefined
      ? []
      : [
          item(
            'Add sub-issue…',
            () => {
              planningRequests.open({ kind: 'subIssue', issueId: one.id });
            },
            hint('issue:add-sub-issue'),
          ),
          item('Set parent…', picker('parent', 'menu'), hint('issue:set-parent')),
          item('Mark as blocking…', picker('blocking', 'menu'), hint('issue:mark-blocking')),
          item('Mark as related…', picker('related', 'menu'), hint('issue:mark-related')),
          item('Mark as duplicate…', picker('duplicate', 'menu'), hint('issue:mark-duplicate')),
        ];
  return [
    ...submenu('Status', CircleDot, single('status', statusIcon), 'issue:status'),
    ...submenu(
      'Assignee',
      UserIcon,
      [item('Assign to me', assignToMe, hint('issue:assign-to-me')), ...single('assignee')],
      'issue:assignee',
    ),
    ...submenu('Priority', SignalHigh, single('priority', priorityIcon), 'issue:priority'),
    ...submenu('Labels', Tag, labels(), 'issue:labels'),
    ...submenu('Estimate', Gauge, single('estimate'), 'issue:estimate'),
    ...submenu('Due date', Calendar, due, 'issue:due-date'),
    ...submenu('Project', Box, single('project'), 'issue:project'),
    ...submenu('Cycle', RefreshCcw, single('cycle'), 'issue:cycle'),
    { type: 'separator' },
    ...(one === undefined || rename === undefined
      ? []
      : [
          item(
            'Rename…',
            () => {
              rename(one.id);
            },
            { icon: icon(Pencil), ...hint('issue:rename') },
          ),
        ]),
    ...submenu('Create related', Spline, related),
    ...(one === undefined
      ? []
      : [
          item('Move to team…', picker('moveTeam', 'menu'), {
            icon: icon(Users),
            ...hint('issue:move-team'),
          }),
        ]),
  ];
}

export function issueMenu(store: SyncStore, me: string, ids: readonly string[]): MenuEntry[] {
  const [first] = ids;
  if (first === undefined) return [];
  const facts = ids.flatMap((id) => {
    const found = readIssueFacts(store.pool, id);
    return found === undefined ? [] : [found];
  });
  const live = facts.length === ids.length && facts.every((f) => f.lifecycle === 'live');
  const copy = copyMenu(store, me, ids);
  if (!live) {
    const restore = ids.length === 1 ? source().restore?.(first) : undefined;
    return restore === undefined
      ? copy
      : [
          ...copy,
          { type: 'separator' },
          item('Restore', restore, { icon: icon(ArchiveRestore), ...hint('issue:restore') }),
        ];
  }
  // A pending issue has no number for the dialog to name.
  const named = facts.flatMap((f) => {
    const identifier = identifierOf(store, f);
    return identifier === null ? [] : [{ issueId: f.id, identifier, title: f.title }];
  });
  const [head] = named;
  const remove =
    head === undefined || named.length !== facts.length
      ? []
      : [
          { type: 'separator' } satisfies MenuEntry,
          item(
            ids.length === 1 ? 'Delete…' : `Delete ${String(ids.length)} issues…`,
            () => {
              const refocus = source().refocus;
              askDelete({
                ...head,
                ...(ids.length === 1 ? {} : { issues: named }),
                ...(refocus === undefined ? {} : { onClosed: refocus }),
              });
            },
            { icon: icon(Trash2), ...hint('issue:delete') },
          ),
        ];
  return [
    ...propertyEntries(store, me, facts),
    ...(ids.length === 1 ? [favoriteItem(store, me, first)] : []),
    ...copy,
    ...remove,
  ];
}

/** A row in the selection opens the selection's menu; any other row, its own (D8). */
export function issueTargetIds(id: string): readonly string[] {
  const selected = source().selection?.() ?? [];
  return selected.includes(id) ? selected : [id];
}

/** Registers the issue item type; `me` is read at each use, so a new sign-in is picked up. */
export function registerIssueMenu(me: () => string | undefined): () => void {
  return contextTargets.register({
    type: 'issue',
    contexts: ['issue', 'issues'],
    // The row is one item even where a part of it is a link.
    keepLinkMenu: true,
    describe: (id, { store }) => {
      if (store === null) return null;
      const ids = issueTargetIds(id);
      if (ids.length > 1) {
        return { kind: 'issues', ids, label: `${String(ids.length)} issues` };
      }
      const found = describeIssue(store, id);
      if (found === undefined) return null;
      return { ids, label: found.identifier ?? found.title };
    },
    menu: (target: ItemTarget, { store }) => {
      const user = me();
      return store === null || user === undefined ? [] : issueMenu(store, user, target.ids);
    },
    focusTarget: (element) =>
      element.matches('[role="row"], [role="option"]')
        ? element
        : element.querySelector<HTMLElement>('[role="row"], [role="option"]'),
  });
}
