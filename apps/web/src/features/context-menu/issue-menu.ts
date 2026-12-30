// How the right-click menu of an issue and of a selection is drawn (SPEC-022 §3.5, PLAN-022 S29),
// in Linear's layout: property submenus, Create related and Copy. The items themselves are the
// commands `Mod+K` lists for the target (§3.11, AC-31); this file only says which of them open a
// submenu, what it offers, and their order. The list and the board say what only they know through
// `useIssueMenuSource`; the rest is read from the replica.
import { PRIORITIES } from '@surface/domain';
import { Favorite, Issue, Team } from '@surface/domain/model';
import type { SyncStore } from '@surface/sync-client';
import { PriorityIcon, StatusIcon, type MenuEntry } from '@surface/ui';
import {
  Bell,
  BellOff,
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
  type Presentation,
} from '../../command-menu/context-targets.js';
import { useApp } from '../../app/context.js';
import {
  bulkDueDate,
  bulkLabelChoice,
  bulkPickerSpec,
  bulkSingleChoice,
  isBulkKind,
} from '../issues/bulk-pickers.js';
import { sendBulk } from '../issues/bulk-send.js';
import { readComposerWorld } from '../issues/composer-world.js';
import {
  labelsInput,
  pickerSpec,
  readIssueFacts,
  singleInput,
  type IssueFacts,
} from '../issues/issue-pickers.js';
import { openPicker } from '../issues/pickers/picker-request.js';
import { sendIssueUpdate } from '../issues/pickers/send.js';
import { readPlanningChoices } from '../issues/planning-choices.js';
import type { IssueSubject, LifecycleSubject } from '../issues/subjects.js';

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
  /** The row as the issue commands act on it. */
  readonly subject?: (issueId: string) => IssueSubject | undefined;
  /** For an archived or deleted row, for Restore. */
  readonly lifecycle?: (issueId: string) => LifecycleSubject | undefined;
}

const sources: { current: IssueMenuSource }[] = [];

/** What the newest list or board says about its rows. */
export const menuSource = (): IssueMenuSource => sources.at(-1)?.current ?? {};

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

type Item = Extract<MenuEntry, { type: 'item' }>;

const item = (label: string, onSelect: () => void, extra: Partial<Item> = {}): Item => ({
  type: 'item',
  label,
  onSelect,
  ...extra,
});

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
    ? menuSource().row?.(id)
    : { identifier: identifierOf(store, facts), title: facts.title };
}

type Property =
  'status' | 'priority' | 'assignee' | 'estimate' | 'project' | 'cycle' | 'labels' | 'dueDate';

/** The choices of a property's submenu, for the target's live issues. */
export function propertyOptions(
  store: SyncStore,
  me: string,
  ids: readonly string[],
  kind: Property,
): MenuEntry[] {
  const facts = ids.flatMap((id) => {
    const found = readIssueFacts(store.pool, id);
    return found === undefined ? [] : [found];
  });
  const [first] = facts;
  if (first === undefined || facts.length !== ids.length) return [];
  const world = readComposerWorld(store.pool, me, null, []);
  const one = facts.length === 1 ? first : undefined;
  // Read again when chosen: another client may have changed the issues since the menu opened.
  const fresh = () =>
    facts.flatMap((f) => {
      const now = readIssueFacts(store.pool, f.id);
      return now === undefined ? [] : [now];
    });

  if (kind === 'labels') {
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
  }

  if (kind === 'dueDate') {
    const setDue = (dueDate: string) => () => {
      const now = fresh();
      const [issue] = now;
      if (one === undefined) sendBulk(store, bulkDueDate(now, dueDate));
      else if (issue !== undefined && issue.dueDate !== dueDate) {
        void sendIssueUpdate(store, { issue: issue.id, dueDate });
      }
    };
    const custom = () => {
      const refocus = menuSource().refocus;
      openPicker({
        kind: 'dueDate',
        issueId: first.id,
        ...(one === undefined ? { issueIds: ids } : {}),
        anchor: menuSource().anchor?.(first.id) ?? null,
        ...(refocus === undefined ? {} : { onClosed: refocus }),
      });
    };
    return [
      ...duePresets(new Date()).map((preset) =>
        item(preset.label, setDue(preset.value), { id: preset.value }),
      ),
      item('Custom date…', custom, { id: 'custom' }),
    ];
  }

  const spec =
    one !== undefined
      ? pickerSpec(kind, world, one, readPlanningChoices(store.pool))
      : isBulkKind(kind)
        ? bulkPickerSpec(kind, world, facts, readPlanningChoices(store.pool))
        : undefined;
  if (spec === undefined || spec.kind === 'unavailable' || spec.mode !== 'single') return [];
  const icon = (id: string): ReactNode => {
    if (kind === 'status') {
      const status =
        world.statuses.find((s) => s.id === id) ??
        world.statuses.find((s) => s.name === id && s.teamId === first.teamId);
      return status === undefined
        ? undefined
        : createElement(StatusIcon, { category: status.category, color: status.color });
    }
    const priority = kind === 'priority' && PRIORITIES.find((p) => String(p.value) === id);
    return priority ? createElement(PriorityIcon, { priority: priority.value }) : undefined;
  };
  // Number keys as in the pickers: priority's own values (0 to 4), else positions (1 to 9).
  const quickKey = (id: string, index: number) =>
    kind === 'priority'
      ? { quickKey: id }
      : (kind === 'status' || kind === 'assignee') && index < 9
        ? { quickKey: String(index + 1) }
        : {};
  return spec.options.map((option, index) => {
    const drawn = icon(option.id);
    return item(
      option.label,
      () => {
        const now = fresh();
        const [issue] = now;
        if (one !== undefined) {
          if (issue !== undefined) void sendIssueUpdate(store, singleInput(kind, issue, option.id));
        } else if (isBulkKind(kind)) {
          const byName = kind === 'status' && new Set(now.map((f) => f.teamId)).size > 1;
          const planning = readPlanningChoices(store.pool);
          sendBulk(store, bulkSingleChoice(kind, now, option.id, { byName, planning }));
        }
      },
      {
        ...(drawn === undefined ? {} : { icon: drawn }),
        id: option.id,
        ...quickKey(option.id, index),
        checked: spec.value === option.id,
      },
    );
  });
}

const PROPERTIES: Readonly<Record<string, readonly [string, typeof Tag, Property]>> = {
  'prop:issue.status': ['Status', CircleDot, 'status'],
  'prop:issue.priority': ['Priority', SignalHigh, 'priority'],
  'prop:issue.assignee': ['Assignee', UserIcon, 'assignee'],
  'prop:issue.due-date': ['Due date', Calendar, 'dueDate'],
  'prop:issue.labels': ['Labels', Tag, 'labels'],
  'prop:issue.estimate': ['Estimate', Gauge, 'estimate'],
  'prop:issue.project': ['Project', Box, 'project'],
  'prop:issue.cycle': ['Cycle', RefreshCcw, 'cycle'],
};

const RELATED = [
  'issue:add-sub-issue',
  'prop:issue.parent',
  'prop:issue.blocking',
  'prop:issue.blockedBy',
  'prop:issue.related',
  'prop:issue.duplicate',
];

/** The move commands (PLAN-020, PLAN-022 S27), listed once their source registers them. */
const MOVES = [
  'issue:move-up',
  'issue:move-down',
  'issue:move-top',
  'issue:move-bottom',
  'board:move-left',
  'board:move-right',
];

/** The Copy submenu's commands, in order; a selection's titles are plural already. */
const COPIES = [
  'issue:copy-id',
  'issue:copy-url',
  'issue:copy-create-url',
  'issue:copy-title',
  'issue:copy-title-link',
  'issue:copy-markdown',
  'issue:copy-everything',
  'issue:copy-branch',
];

/** SPEC-022 §3.5 item 3. */
export const ISSUE_MENU_ORDER: readonly string[] = [
  ...Object.keys(PROPERTIES),
  'prop:issue.assign-to-me',
  'prop:issue.remove-due-date',
  'issue:rename',
  ...RELATED,
  'prop:issue.moveTeam',
  ...MOVES,
  'issue:favorite',
  'prop:issue.subscribe',
  'prop:issue.unsubscribe',
  ...COPIES,
  'op:issue.restore',
];

const icon = (Icon: typeof Tag): ReactNode => createElement(Icon, { 'aria-hidden': true });

/** Whether the signed-in user has this issue among the favorites. */
const isFavorite = (store: SyncStore, me: string, issueId: string): boolean =>
  store.pool
    .all(Favorite)
    .some((f) => f.userId === me && f.target === 'issue' && f.issueId === issueId);

const isArchived = (store: SyncStore, ids: readonly string[]): boolean =>
  ids.some((id) => {
    const subject = menuSource().lifecycle?.(id);
    return subject === undefined
      ? store.pool.get(Issue, id)?.archivedAt != null
      : subject.lifecycle !== 'live';
  });

export function presentIssue(
  command: { readonly id: string; readonly title: string },
  ids: readonly string[],
  store: SyncStore,
  me: string,
): Presentation | undefined {
  const property = PROPERTIES[command.id];
  if (property !== undefined) {
    const [label, Icon, kind] = property;
    const options = propertyOptions(store, me, ids, kind);
    // Nothing to offer: the command stays an item, and runs as it does in `Mod+K`.
    return options.length === 0 ? { icon: icon(Icon) } : { label, icon: icon(Icon), options };
  }
  if (RELATED.includes(command.id)) {
    return { group: { label: 'Create related', icon: icon(Spline) } };
  }
  if (MOVES.includes(command.id)) return { group: { label: 'Move' } };
  if (COPIES.includes(command.id)) {
    // An archived issue reads Copy, Restore, Delete (SPEC-022 §3.11); a live one ends with Copy.
    return { group: { label: 'Copy', icon: icon(Copy), atEnd: !isArchived(store, ids) } };
  }
  if (command.id === 'issue:rename') return { label: 'Rename…', icon: icon(Pencil) };
  if (command.id === 'prop:issue.moveTeam') return { icon: icon(Users) };
  if (command.id === 'issue:favorite') {
    const [first = ''] = ids;
    return {
      label: isFavorite(store, me, first) ? 'Remove favorite' : 'Add to favorites',
      icon: icon(Star),
    };
  }
  if (command.id === 'prop:issue.subscribe') return { icon: icon(Bell) };
  if (command.id === 'prop:issue.unsubscribe') return { icon: icon(BellOff) };
  if (command.id === 'op:issue.delete') {
    return { icon: icon(Trash2), ...(ids.length > 1 ? {} : { label: 'Delete…' }) };
  }
  return undefined;
}

/** A row in the selection opens the selection's menu; any other row, its own (D8). */
export function issueTargetIds(id: string): readonly string[] {
  const selected = menuSource().selection?.() ?? [];
  return selected.includes(id) ? selected : [id];
}

/** Registers the issue item type; `me` is read at each use, so a new sign-in is picked up. */
export function registerIssueMenu(me: () => string | undefined): () => void {
  return contextTargets.register({
    type: 'issue',
    contexts: ['issue', 'issues'],
    // The row is one item even where a part of it is a link.
    keepLinkMenu: true,
    order: ISSUE_MENU_ORDER,
    describe: (id, { store }) => {
      if (store === null) return null;
      // A selection keeps an issue that was purged until the list prunes it: leave those out.
      const selected = issueTargetIds(id);
      const held = selected.filter(
        (one) =>
          store.pool.get(Issue, one) !== undefined ||
          // Archived rows are not in the replica; the list says what they are.
          menuSource().lifecycle?.(one) !== undefined,
      );
      // With nothing held, the clicked row is all there is to show.
      const ids = held.length === 0 ? [id] : held;
      // Rows the list draws that this device doesn't hold (Subscribed): the menu says it leaves
      // them out, and why (SPEC-040 §7).
      // One row on its own is just described.
      const unheld =
        selected.length === 1
          ? 0
          : selected.filter((one) => !held.includes(one) && menuSource().row?.(one) !== undefined)
              .length;
      const skipped = unheld === 0 ? '' : ` · ${String(unheld)} not on this device, skipped`;
      if (ids.length > 1) {
        return { kind: 'issues', ids, label: `${String(ids.length)} issues${skipped}` };
      }
      const found = describeIssue(store, ids[0] ?? id);
      if (found === undefined) return null;
      return { ids, label: `${found.identifier ?? found.title}${skipped}` };
    },
    present: (command, target: ItemTarget, { store }) => {
      const user = me();
      return store === null || user === undefined
        ? undefined
        : presentIssue(command, target.ids, store, user);
    },
    focusTarget: (element) =>
      element.matches('[role="row"], [role="option"], button, a[data-result]')
        ? element
        : element.querySelector<HTMLElement>('[role="row"], [role="option"]'),
  });
}
