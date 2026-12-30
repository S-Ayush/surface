/**
 * `favorite.add`, `.remove`, `.reorder` and `.list` (SPEC-021 §3.7, §4.5, §6; PLAN-021 S6): the
 * actor's own favorites. The rows are synced only in `user:<id>`. `ui` entries (PLAN-021 S19): the
 * issue and team contexts have their own commands in the web app.
 */
import {
  CycleRef,
  FavoriteRef,
  IssueRef,
  jitterFromId,
  LabelRef,
  orAbsent,
  ProjectRef,
  scopedTo,
  TeamRef,
  UserRefIncludingInactive,
  ViewRef,
} from '@surface/domain';
import {
  FAVORITE_LIMIT,
  FAVORITE_LIMIT_MESSAGE,
  FAVORITE_TARGETS,
  favoriteColumns,
  Favorite,
  favoriteKeyBetween,
  VIEW_TABS,
  type FavoriteKey,
} from '@surface/domain/model';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import type { UiTarget } from '../ui.js';
import { IssueSummarySchema } from './issue.js';

/** One object with optional fields, not a union: references resolve only in object properties. */
const TargetSchema = z
  .strictObject({
    issue: IssueRef.optional(),
    view: ViewRef.optional(),
    /** A team's built-in view: All issues, Active or Backlog. */
    teamView: z.strictObject({ team: TeamRef, tab: z.enum(VIEW_TABS) }).optional(),
    team: TeamRef.optional(),
    /** A label or a label group. */
    label: LabelRef.optional(),
    /** A deactivated user can be a favorite too. */
    user: UserRefIncludingInactive.optional(),
    project: ProjectRef.optional(),
    /** One of the team named in `team`: a number, id, current, next or previous. */
    cycle: scopedTo(CycleRef, 'target.team').optional(),
  })
  .superRefine((target, ctx) => {
    // A cycle is named with its team, so `team` is the scope there, not a second target.
    const named = Object.entries(target).filter(
      ([key, value]) => value !== undefined && !(key === 'team' && target.cycle !== undefined),
    );
    if (named.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Name one target: issue, view, teamView, team, label, user, project, or cycle with its team. For example {issue: "ENG-42"} or {team: "ENG", cycle: "current"}.',
      });
    } else if (target.cycle !== undefined && target.team === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'Name the cycle’s team too. For example {team: "ENG", cycle: "current"}.',
      });
    }
  });

type Target = z.output<typeof TargetSchema>;

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

/** The key a target names in the replica, or `undefined` when the server has to decide. */
function keyOf(store: OptimisticStore, target: Target): FavoriteKey | undefined {
  const id = (model: string, ref: string) => text(store.get(model, ref), 'id');
  if (target.issue !== undefined) {
    const issueId = id('Issue', target.issue);
    return issueId === undefined ? undefined : { target: 'issue', issueId };
  }
  if (target.view !== undefined) {
    const viewId = id('CustomView', target.view);
    return viewId === undefined ? undefined : { target: 'view', viewId };
  }
  if (target.teamView !== undefined) {
    const teamId = id('Team', target.teamView.team);
    return teamId === undefined
      ? undefined
      : { target: 'teamView', teamId, tab: target.teamView.tab };
  }
  if (target.cycle !== undefined) {
    // Only a number or an id can be told from the replica; current, next and previous are the
    // server's to decide.
    const teamId = target.team === undefined ? undefined : id('Team', target.team);
    const ref = String(target.cycle);
    const row =
      teamId === undefined
        ? undefined
        : /^[1-9][0-9]*$/.test(ref)
          ? store.find('Cycle', { teamId, number: Number(ref) })[0]
          : store.get('Cycle', ref);
    const cycleId = text(row, 'id');
    return cycleId === undefined ? undefined : { target: 'cycle', cycleId };
  }
  if (target.team !== undefined) {
    const teamId = id('Team', target.team);
    return teamId === undefined ? undefined : { target: 'team', teamId };
  }
  if (target.label !== undefined) {
    const labelId = id('Label', target.label);
    return labelId === undefined ? undefined : { target: 'label', labelId };
  }
  if (target.project !== undefined) {
    const projectId = id('Project', target.project);
    return projectId === undefined ? undefined : { target: 'project', projectId };
  }
  const targetUserId = target.user === undefined ? undefined : id('User', target.user);
  return targetUserId === undefined ? undefined : { target: 'user', targetUserId };
}

interface FavoritePool {
  readonly pool: { all(model: typeof Favorite): readonly Readonly<Record<string, unknown>>[] };
}

const hasPool = (store: unknown): store is FavoritePool =>
  typeof store === 'object' && store !== null && 'pool' in store;

const COLUMN_OF: Partial<Record<UiTarget['kind'], string>> = {
  view: 'viewId',
  label: 'labelId',
  member: 'targetUserId',
  favorite: 'id',
};

/**
 * Whether the command's target is already a favorite. The replica holds only the user's own rows.
 * Undefined when there is no replica to read.
 */
function isFavorite(target: UiTarget, store: unknown): boolean | undefined {
  const column = COLUMN_OF[target.kind];
  if (column === undefined || !hasPool(store)) return undefined;
  return store.pool.all(Favorite).some((row) => row[column] === target.ids[0]);
}

function ownRows(store: OptimisticStore, me: string) {
  return store.find('Favorite', { userId: me }).flatMap((row) => {
    const id = text(row, 'id');
    const sortOrder = text(row, 'sortOrder');
    return id === undefined || sortOrder === undefined ? [] : [{ id, sortOrder }];
  });
}

export const favoriteAdd = defineOperation({
  name: 'favorite.add',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Add something to your favorites',
  description:
    'Adds an issue, a custom view, a team’s built-in view, a team, a label, a user, a project or a cycle to the end of your favorites, and returns the favorite’s id. Adding one you already have returns it unchanged. You can have 100 favorites.',
  keywords: ['add favorite', 'star', 'favorite issue', 'pin to sidebar'],
  input: z.object({
    /** Client-generated UUIDv7 for the new row; ignored when the favorite already exists. */
    id: z.uuid({ version: 'v7', error: 'Use a UUIDv7 for id, or leave it out' }).optional(),
    target: TargetSchema,
  }),
  output: z.object({ favorite: z.object({ id: z.uuid() }) }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ target: { team: 'ENG' } }],
  ui: {
    title: 'Add to favorites',
    icon: 'star',
    contexts: ['view', 'label', 'member'],
    shortcut: null,
    available: (target, store) => isFavorite(target, store) !== true,
  },
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    // Without an id the server decides it; nothing to predict.
    if (me === undefined || input.id === undefined) return;
    const key = keyOf(store, input.target);
    if (key === undefined) return;
    const columns = favoriteColumns(key);
    if (store.find('Favorite', { userId: me, ...columns }).length > 0) return;
    const rows = ownRows(store, me);
    if (rows.length >= FAVORITE_LIMIT) throw new OptimisticRefusal(FAVORITE_LIMIT_MESSAGE);
    const at = store.now.toISOString();
    store.insert('Favorite', {
      id: input.id,
      userId: me,
      ...columns,
      sortOrder: favoriteKeyBetween(rows, undefined, {}, jitterFromId(input.id)),
      createdAt: at,
      updatedAt: at,
    });
  },
});

export const favoriteRemove = defineOperation({
  name: 'favorite.remove',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Remove something from your favorites',
  description:
    'Removes one of your favorites, by its target or by the favorite’s id from favorite.list. By id you can also remove a favorite whose target you can no longer see, unless your API key is limited to some teams. Removing a favorite that is already gone succeeds.',
  keywords: ['remove favorite', 'unstar', 'unfavorite'],
  input: z
    .object({
      target: TargetSchema.optional(),
      favorite: orAbsent(FavoriteRef).optional(),
    })
    .superRefine((input, ctx) => {
      if ((input.target === undefined) === (input.favorite === undefined)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Name the favorite by target or by favorite id, not both.',
        });
      }
    }),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ target: { team: 'ENG' } }],
  ui: {
    title: 'Remove favorite',
    icon: 'star',
    contexts: ['view', 'label', 'member', 'favorite'],
    shortcut: null,
    available: (target, store) => isFavorite(target, store) !== false,
  },
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    if (input.favorite !== undefined) {
      const row = store.get('Favorite', input.favorite);
      const id = text(row, 'id');
      if (id !== undefined && text(row, 'userId') === me) store.remove('Favorite', id);
      return;
    }
    const key = input.target === undefined ? undefined : keyOf(store, input.target);
    if (key === undefined) return;
    const id = text(store.find('Favorite', { userId: me, ...favoriteColumns(key) })[0], 'id');
    if (id !== undefined) store.remove('Favorite', id);
  },
});

export const favoriteReorder = defineOperation({
  name: 'favorite.reorder',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Move one of your favorites in your list',
  description:
    'Moves a favorite to just after the favorite named in after, or just before the one named in before. With neither, it moves to the end. Ids come from favorite.list.',
  keywords: ['reorder favorites', 'move favorite', 'sort favorites'],
  input: z.object({
    favorite: FavoriteRef,
    after: FavoriteRef.nullable().optional(),
    before: FavoriteRef.nullable().optional(),
  }),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ favorite: '0192f0c1-7e5a-7b3c-9d4e-0000000000f1' }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    const rows = ownRows(store, me);
    const id = text(store.get('Favorite', input.favorite), 'id');
    if (id === undefined || !rows.some((row) => row.id === id)) return;
    let sortOrder: string;
    try {
      sortOrder = favoriteKeyBetween(
        rows,
        id,
        { after: input.after, before: input.before },
        jitterFromId(id),
      );
    } catch {
      // Two rows share a key: the server decides.
      return;
    }
    store.patch('Favorite', id, { sortOrder, updatedAt: store.now.toISOString() });
  },
});

const TeamSummary = z.object({ id: z.uuid(), key: z.string(), name: z.string() });

/** What a sidebar needs to draw each kind of favorite (SPEC-021 §6). */
const SummarySchema = z.object({
  issue: IssueSummarySchema.optional(),
  view: z
    .object({
      id: z.uuid(),
      name: z.string(),
      icon: z.string().nullable(),
      color: z.string().nullable(),
      scope: z.string(),
      url: z.string(),
    })
    .optional(),
  teamView: z.object({ team: TeamSummary, tab: z.enum(VIEW_TABS) }).optional(),
  team: TeamSummary.optional(),
  label: z
    .object({
      id: z.uuid(),
      name: z.string(),
      color: z.string(),
      group: z.string().nullable(),
      team: z.object({ id: z.uuid(), key: z.string() }).nullable(),
    })
    .optional(),
  user: z
    .object({ id: z.uuid(), name: z.string(), displayName: z.string(), active: z.boolean() })
    .optional(),
  project: z
    .object({ id: z.uuid(), name: z.string(), icon: z.string().nullable(), color: z.string() })
    .optional(),
  cycle: z
    .object({
      id: z.uuid(),
      number: z.int(),
      name: z.string().nullable(),
      team: z.object({ id: z.uuid(), key: z.string() }),
    })
    .optional(),
});

export const favoriteList = defineOperation({
  name: 'favorite.list',
  kind: 'query',
  domain: 'personal',
  summary: 'List your favorites',
  description:
    'Lists your favorites in your order, each with a summary of what it points to under the name of its target. Favorites whose target you cannot see now are left out. The order is yours: filter and orderBy are not supported.',
  keywords: ['list favorites', 'my favorites', 'starred'],
  input: z.object({ ...listInput }),
  output: connectionOf(
    z.object({
      id: z.uuid(),
      target: z.enum(FAVORITE_TARGETS),
      sortOrder: z.string(),
      summary: SummarySchema,
    }),
  ),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}],
});
