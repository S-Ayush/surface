// The commands of the items that are rows: drafts, statuses, labels, members, groups, views,
// favorites and team tabs (SPEC-022 §3.11 "Gaps in the command sources"). They are web-app
// commands: `Mod+K` lists them for the focused item and its context menu lists the same ones.
// A row says what it can do with `useRowTarget`; the commands that need only the replica
// (favorites, copy URL, team settings) are built from it, for any surface that marks an element.
import { uuidv7, type BuiltInTab } from '@surface/domain';
import { CustomView, Favorite, Label, Team, User, WorkflowStatus } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import { observable, runInAction } from 'mobx';
import type { SyncStore } from '@surface/sync-client';
import { toast } from '@surface/ui';
import { useEffect, useId, useLayoutEffect, type ReactNode } from 'react';
import {
  contextTargetProps,
  contextTargets,
  type TargetContext,
} from '../../command-menu/context-targets.js';
import type { Command, CommandContext, CommandSource } from '../../command-menu/model.js';
import { favoriteItems } from '../favorites/favorite-items.js';
import { viewPath } from '../views/team-tab-paths.js';

/** Every id of the row commands, in the order SPEC-022 §3.11's table lists them per context. */
export const ROW_COMMANDS = {
  draft: ['draft:open', 'draft:discard'],
  status: ['status:edit', 'status:make-default', 'status:delete'],
  label: [
    'label:rename',
    'label:move-to-workspace',
    'label:view-issues',
    'label:favorite',
    'label:reset-display',
    'label:archive',
    'label:delete',
  ],
  member: [
    'member:open-profile',
    'member:favorite',
    'member:change-role',
    'member:reset-link',
    'member:remove',
  ],
  group: [
    'group:create-issue',
    'group:select-all',
    'group:toggle',
    'group:toggle-all',
    'group:hide-column',
    'group:show-column',
  ],
  view: ['view:edit', 'view:duplicate', 'view:copy-url', 'view:favorite', 'view:delete'],
  favorite: ['favorite:copy-url', 'favorite:remove'],
  teamTab: ['teamTab:favorite', 'teamTab:set-default', 'teamTab:reset-display'],
  team: ['op:issue.create', 'team:settings', 'favorite:team', 'op:team.join', 'op:team.leave'],
  comment: [
    'op:comment.update',
    'comment:edit',
    'reaction:add',
    'op:reaction.set',
    'op:comment.resolve',
    'op:comment.reopen',
    'comment:copy-link',
    'comment:copy-markdown',
    'comment:new-issue',
    'op:comment.delete',
  ],
  attachment: [
    'attachment:open',
    'attachment:download',
    'attachment:copy-link',
    'op:attachment.update',
    'op:attachment.delete',
  ],
} as const satisfies Partial<Record<TargetContext, readonly string[]>>;

export type RowKind = keyof typeof ROW_COMMANDS;

export interface RowAction {
  readonly id: string;
  /** Sentence case; ends with "…" when it asks for more. */
  readonly title: string;
  readonly destructive?: boolean;
  readonly shortcut?: string;
  readonly run?: () => void;
  /** A choice from a few: a page of `Mod+K`, a submenu of the context menu. */
  readonly choices?: readonly { readonly id: string; readonly title: string; run(): void }[];
}

type Row = { readonly label: string; readonly actions: readonly RowAction[] };

const rows = new Map<string, Row>();
const rowKey = (kind: string, id: string) => `${kind}\u0000${id}`;
/**
 * The rows on screen, observable: an open menu closes, with the name, as soon as its row goes
 * (AC-34, E32). Only coming and going is observed, so a re-render changes nothing.
 */
const onScreen = observable.set<string>();

function keep(key: string, row: Row): void {
  rows.set(key, row);
  if (!onScreen.has(key)) runInAction(() => onScreen.add(key));
}

function drop(key: string): void {
  rows.delete(key);
  runInAction(() => onScreen.delete(key));
}

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]';

const TAB_NAMES = { all: 'All issues', active: 'Active', backlog: 'Backlog' } as const;
const isTab = (value: string | undefined): value is BuiltInTab =>
  value !== undefined && value in TAB_NAMES;

/** The replica's model of the items whose id is an entity's. */
const MODELS = {
  team: Team,
  view: CustomView,
  favorite: Favorite,
  label: Label,
  status: WorkflowStatus,
  member: User,
} as const;

/** An item's name from the replica: null once it holds the item no more, else the row's own. */
function replicaLabel(
  kind: RowKind,
  id: string,
  store: SyncStore | null,
): string | null | undefined {
  if (store === null) return undefined;
  if (kind === 'teamTab') {
    const [teamId = '', tab] = id.split(':');
    const key = store.pool.get(Team, teamId)?.key;
    return key === undefined || !isTab(tab) ? null : `${key} ${TAB_NAMES[tab]}`;
  }
  if (!(kind in MODELS)) return undefined;
  if (store.pool.get(MODELS[kind as keyof typeof MODELS], id) === undefined) return null;
  if (kind === 'team') return store.pool.get(Team, id)?.key;
  if (kind === 'view') return store.pool.get(CustomView, id)?.name;
  if (kind === 'label') return store.pool.get(Label, id)?.name;
  if (kind === 'status') return store.pool.get(WorkflowStatus, id)?.name;
  if (kind === 'member') return store.pool.get(User, id)?.name;
  // A favorite's own name, which its row doesn't have.
  const row = store.pool.get(Favorite, id);
  return row === undefined
    ? null
    : favoriteItems(store.pool, row.userId).find((item) => item.id === id)?.name;
}

/** Items that are one link or cell as a whole: their menu is Surface's, not the link's. */
const WHOLE: readonly RowKind[] = ['favorite', 'member', 'team', 'view', 'teamTab'];

export function ensureTargetType(kind: RowKind): void {
  if (contextTargets.get(kind) !== undefined) return;
  contextTargets.register({
    type: kind,
    contexts: [kind],
    keepLinkMenu: !WHOLE.includes(kind),
    order: ROW_COMMANDS[kind],
    describe: (id, { store }) => {
      const key = rowKey(kind, id);
      const named = replicaLabel(kind, id, store);
      // `has` is what the open menu watches: the row leaving the screen closes it.
      const label = named ?? (onScreen.has(key) ? rows.get(key)?.label : undefined);
      return named === null || label === undefined ? null : { label };
    },
    focusTarget: (element) =>
      element.matches(FOCUSABLE) ? element : element.querySelector<HTMLElement>(FOCUSABLE),
  });
}

/** For a component that draws many items: the attributes for the one with this `id`. */
export function setRowTarget(
  kind: RowKind,
  id: string,
  label: string,
  actions: readonly RowAction[],
) {
  ensureTargetType(kind);
  keep(rowKey(kind, id), { label, actions });
  return contextTargetProps(kind, id);
}

/** The attributes for a row's element. `key` keeps the markup the same for the same data. */
export function useRowTarget(
  kind: RowKind,
  label: string,
  actions: readonly RowAction[] = [],
  key?: string,
) {
  const generated = useId();
  const id = key ?? generated;
  // Before paint, so a right-click never finds a row without its commands.
  useLayoutEffect(() => {
    setRowTarget(kind, id, label, actions);
  });
  useEffect(
    () => () => {
      drop(rowKey(kind, id));
    },
    [kind, id],
  );
  return contextTargetProps(kind, id);
}

const toCommand = (kind: RowKind, id: string, action: RowAction): Command => {
  const applies = (ctx: CommandContext) => ctx.target.kind === kind && ctx.target.ids[0] === id;
  const { choices, run } = action;
  return {
    id: action.id,
    title: action.title,
    section: 'settings',
    ...(action.destructive === true ? { destructive: true } : {}),
    ...(action.shortcut === undefined ? {} : { shortcuts: [action.shortcut] }),
    when: applies,
    appliesTo: applies,
    ...(run === undefined ? {} : { run: () => run() }),
    ...(choices === undefined
      ? {}
      : { page: () => ({ title: action.title, items: () => choices }) }),
  };
};

const failed = () => {
  toast({ tone: 'danger', message: 'Your favorites could not be changed. Try again.' });
};

function send(dispatch: () => Promise<unknown>): void {
  try {
    dispatch().then(undefined, failed);
  } catch (error) {
    // The cap is refused before anything is sent, with the server's own message.
    if (error instanceof Error) toast({ message: error.message });
    else failed();
  }
}

function copyUrl(path: string): void {
  const refused = () => {
    toast({ tone: 'danger', message: "Couldn't copy. Allow clipboard access and try again." });
  };
  if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
    refused();
    return;
  }
  navigator.clipboard.writeText(`${window.location.origin}${path}`).then(() => {
    toast({ message: 'Copied link' });
  }, refused);
}

/** What the replica alone can offer for a target. */
function replicaActions(ctx: CommandContext, id: string): RowAction[] {
  const { store, actor, target, navigate } = ctx;
  if (store === null || actor?.userId === undefined) return [];
  const mine = store.pool.all(Favorite).filter((f) => f.userId === actor.userId);
  const toggle = (
    commandId: string,
    existing: { readonly id: string } | undefined,
    add: { view: string } | { teamView: { team: string; tab: BuiltInTab } },
  ): RowAction => ({
    id: commandId,
    title: existing === undefined ? 'Add to favorites' : 'Remove favorite',
    shortcut: 'Alt+F',
    run: () => {
      send(() =>
        existing === undefined
          ? store.dispatch(favoriteAdd, { id: uuidv7(), target: add })
          : store.dispatch(favoriteRemove, { favorite: existing.id }),
      );
    },
  });
  if (target.kind === 'team') {
    const key = store.pool.get(Team, id)?.key;
    return key === undefined || navigate === undefined
      ? []
      : [
          {
            id: 'team:settings',
            title: 'Team settings',
            run: () => {
              navigate(`/settings/teams/${encodeURIComponent(key)}/general`);
            },
          },
        ];
  }
  if (target.kind === 'view') {
    const view = store.pool.get(CustomView, id);
    if (view === undefined) return [];
    const path = view.model === 'project' ? `/projects/view/${view.id}` : viewPath(view.id);
    return [
      { id: 'view:copy-url', title: 'Copy view URL', run: () => copyUrl(path) },
      toggle(
        'view:favorite',
        mine.find((f) => f.target === 'view' && f.viewId === id),
        { view: id },
      ),
    ];
  }
  if (target.kind === 'teamTab') {
    const [teamId = '', tab] = id.split(':');
    if (store.pool.get(Team, teamId) === undefined || !isTab(tab)) return [];
    return [
      toggle(
        'teamTab:favorite',
        mine.find((f) => f.target === 'teamView' && f.teamId === teamId && f.tab === tab),
        { teamView: { team: teamId, tab } },
      ),
    ];
  }
  if (target.kind === 'favorite') {
    const item = favoriteItems(store.pool, actor.userId).find((favorite) => favorite.id === id);
    if (item === undefined) return [];
    return [
      { id: 'favorite:copy-url', title: 'Copy URL', run: () => copyUrl(item.href) },
      {
        id: 'favorite:remove',
        title: 'Remove favorite',
        run: () => {
          send(() => store.dispatch(favoriteRemove, { favorite: id }));
        },
      },
    ];
  }
  return [];
}

export const rowSource: CommandSource = (ctx) => {
  const { target } = ctx;
  if (target.kind === 'global') return [];
  const [id] = target.ids;
  if (id === undefined) return [];
  const kind = target.kind as RowKind;
  return [...(rows.get(rowKey(kind, id))?.actions ?? []), ...replicaActions(ctx, id)].map(
    (action) => toCommand(kind, id, action),
  );
};

/** For an item the replica can describe (a team, a view, a team tab): just its attributes. */
export function rowTargetProps(kind: RowKind, id: string) {
  ensureTargetType(kind);
  return contextTargetProps(kind, id);
}

/**
 * For items drawn in a `map`: `children` gets the attributes of the item's element.
 */
export function RowTarget({
  kind,
  id,
  label,
  actions,
  children,
}: {
  kind: RowKind;
  id?: string;
  label: string;
  actions?: readonly RowAction[];
  children: (attributes: ReturnType<typeof useRowTarget>) => ReactNode;
}): ReactNode {
  return children(useRowTarget(kind, label, actions, id));
}

/** The team tab's row id. */
export const teamTabId = (teamId: string, tab: BuiltInTab): string => `${teamId}:${tab}`;
