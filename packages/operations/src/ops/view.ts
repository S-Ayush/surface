/**
 * View operations (SPEC-021 §6): `view.get` and `view.list` (PLAN-021 S4), `view.create` and
 * `view.update` (S7a). `.delete` and `.setDefaultDisplay` come in S7b and S8, in this file.
 *
 * A view is visible by its scope (SPEC-021 §3.4 item 1, §5.2): a workspace view to everyone, a
 * team view to those who see its team, a personal view to its owner alone. A view the caller
 * can't see is `NOT_FOUND`, answered exactly like an unknown id, and `view.list` leaves it out. An
 * API key limited to some teams reads workspace views and its teams' views, and never a personal
 * view, its owner's own included (SPEC-021 §5.2, E19). Both are queries: nothing here is
 * `optimistic`.
 */
import {
  DEFAULT_VIEW_STATE,
  DEFAULT_PROJECT_VIEW_STATE,
  FilterSchema,
  isViewColor,
  isViewIcon,
  ProjectViewStateSchema,
  TeamRef,
  UserRef,
  ViewRef,
  ViewStateSchema,
  type PermissionPredicates,
  type ResolvedRefs,
} from '@surface/domain';
import {
  customViewGroups,
  placeholderPreferenceId,
  preferenceColumns,
  VIEW_MODELS,
  VIEW_SCOPES,
  VIEW_TABS,
  viewDefaultGroups,
  type PreferenceKey,
} from '@surface/domain/model';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { Timestamp } from './shared.js';

/**
 * What `filters` and `display` hold when the caller can't be shown them (SPEC-021 §5.2, changed
 * 2026-12-01; PLAN-021 S7a): an API key limited to some teams reading a view that mentions
 * anything outside its teams. **Both** fields hold this marker, never part of a filter, so a
 * caller that picks only `filters` with `fields` still sees it (the notice is the value). It is
 * not a `Filter`: passing it on to `issue.list` is `INVALID_INPUT`, never "match everything".
 */
export const HiddenSettingsSchema = z.object({
  hidden: z.literal(true),
  reason: z.string(),
});

/**
 * What a view's `display` holds: an issue view's `ViewState`, or a project view's (SPEC-034 §4).
 * Both are strict and share no required field, so a value fits one only; the handler checks it
 * against the model of the view.
 */
const DisplaySchema = z.union([ViewStateSchema, ProjectViewStateSchema]);

/** `ViewOutput` (SPEC-021 §6). */
export const ViewSchema = z.object({
  id: z.uuid(),
  model: z.enum(VIEW_MODELS),
  name: z.string(),
  description: z.string(),
  /** A Lucide icon name or one emoji; null for none. */
  icon: z.string().nullable(),
  /** A preset swatch or `#rrggbb`; null for none. */
  color: z.string().nullable(),
  scope: z.enum(VIEW_SCOPES),
  /** The team of a team view; null for a workspace or personal view. */
  team: z.object({ id: z.uuid(), key: z.string(), name: z.string() }).nullable(),
  owner: z.object({ id: z.uuid(), name: z.string() }),
  /**
   * Relative values (`me`, `-P7D`) are stored and returned as written. `{hidden: true, reason}`
   * (with `display` the same) for a key limited to some teams when the view mentions anything
   * outside its teams (`HiddenSettingsSchema`).
   */
  filters: z.union([FilterSchema, HiddenSettingsSchema]),
  display: z.union([DisplaySchema, HiddenSettingsSchema]),
  /** Absolute link to `/view/:id/<slug>`. */
  url: z.string(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

export const viewGet = defineOperation({
  name: 'view.get',
  kind: 'query',
  domain: 'view',
  summary: 'Get a custom view',
  description:
    'Returns one custom view: name, scope, team, owner, filters, display options and link. Accepts a view id or an exact name. A view the caller cannot see is not found, like one that does not exist. Pass its filters to issue.list for its issues. A key limited to some teams gets filters and display as {hidden: true, reason} when they mention anything outside its teams (workspace labels excepted).',
  keywords: ['get view', 'saved view', 'custom view', 'view filters'],
  input: z.object({ view: ViewRef }),
  output: ViewSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ view: 'Open bugs' }],
});

export const viewList = defineOperation({
  name: 'view.list',
  kind: 'query',
  domain: 'view',
  summary: 'List custom views',
  description:
    'Lists the custom views the caller can see, by name: workspace views, the views of teams the caller can see, and the caller’s own personal views. Filter by scope or team; sort by name, createdAt or updatedAt. An API key limited to some teams sees workspace views and those teams’ views, and no personal views.',
  keywords: ['list views', 'saved views', 'custom views', 'what views exist'],
  input: z.object({
    ...listInput,
    scope: z.enum(VIEW_SCOPES).optional(),
    team: TeamRef.optional(),
  }),
  output: connectionOf(ViewSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}, { scope: 'workspace' }, { team: 'ENG' }],
});

// ---------------------------------------------------------------------------------------------
// Writes (PLAN-021 S7a)

/** SPEC-021 §3.4 item 6: `owner` on a personal view, or with `scope: 'personal'`. */
export const VIEW_PERSONAL_OWNER_MESSAGE =
  'A personal view always belongs to its creator. Make it a shared view first to hand it over.';
/** SPEC-021 §3.4 item 6, E39: turning a shared view personal. */
export const VIEW_MAKE_PERSONAL_MESSAGE = "Only the view's owner or an Admin can make it personal.";
/** SPEC-021 §3.4 item 5. */
export const viewOwnerMustSeeTeamMessage = (teamKey: string): string =>
  `The owner must be able to see ${teamKey}. Pick a member of ${teamKey}.`;

const NewViewId = z
  .uuid({
    version: 'v7',
    error: 'Use a UUIDv7 for id, or leave it out and the server makes one',
  })
  .optional();

const ViewName = z
  .string()
  .trim()
  .min(1, { error: 'Name must be 1 to 80 characters.' })
  .max(80, { error: 'Name must be 1 to 80 characters.' });
const ViewDescription = z
  .string()
  .max(255, { error: 'Description can have up to 255 characters.' });
const ViewIconField = z
  .string()
  .refine(isViewIcon, { error: 'Pick an icon from the list, or one emoji.' });
const ViewColorField = z
  .string()
  .refine(isViewColor, { error: 'Pick a preset colour, or a hex colour like #3b82f6.' });

/**
 * Where a view lives, as the caller writes it (SPEC-021 §6): `'workspace'`, `'personal'`, or the
 * team of a team view. The output's `scope` is the plain kind and its `team` the team.
 * Clarification of 2026-12-01 (SPEC-003 §4, not a user decision): permission checks and handlers
 * decide which branch was used from the parsed input (`input.scope`), never from whether a
 * reference was resolved.
 */
const ViewScopeInput = z.union([z.enum(['workspace', 'personal']), z.object({ team: TeamRef })]);

/** Text of a store row's field. */
function text(row: StoreRow | undefined, field: string): string | undefined {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
}

/** JSON with sorted keys, to tell whether a write changes a stored filter or display. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** The view row as the caller's store shows it, by id or exact name (`ViewRef`). */
function findView(store: OptimisticStore, ref: string): StoreRow | undefined {
  return store.get('CustomView', ref);
}

export const viewCreate = defineOperation({
  name: 'view.create',
  kind: 'mutation',
  domain: 'view',
  summary: 'Create a custom view',
  description:
    'Saves filters and display options as a named view. scope is workspace, personal or {team: ENG}; the caller owns it. filters is a tree of ids that may name only what the caller sees, and, in a shared view, only what everyone in its scope sees. A key limited to some teams can make team views of its teams only, and its answer hides filters and display: read them with view.get.',
  keywords: ['create view', 'save view', 'new custom view', 'save filter as view'],
  input: z.object({
    /** Client-generated UUIDv7 (SPEC-003 §8, E7); generated by the server when absent. */
    id: NewViewId,
    name: ViewName,
    description: ViewDescription.optional(),
    icon: ViewIconField.nullable().optional(),
    color: ViewColorField.nullable().optional(),
    scope: ViewScopeInput,
    /** What the view lists. Defaults to issue; it never changes afterwards. */
    model: z.enum(VIEW_MODELS).optional(),
    filters: FilterSchema,
    /** Defaults to the default display options of the model. */
    display: DisplaySchema.optional(),
  }),
  output: ViewSchema,
  permission: (p, _refs, input) =>
    input.scope === 'workspace'
      ? p.any() && p.allTeamsKey('change workspace views')
      : input.scope === 'personal'
        ? p.any() && p.allTeamsKey('use personal views')
        : p.any(),
  destructive: false,
  examples: [
    {
      name: 'Urgent bugs',
      scope: 'personal',
      filters: { field: 'priority', op: 'eq', value: 1 },
      display: DEFAULT_VIEW_STATE,
    },
  ],
  optimistic: (store, input) => {
    // Without an id the server decides; nothing to predict.
    if (input.id === undefined) return;
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    let teamId: string | null = null;
    let scope: 'workspace' | 'team' | 'personal';
    let groups: string[];
    if (typeof input.scope === 'string') {
      scope = input.scope;
      groups = customViewGroups({ scope, teamId: null, ownerId: me });
    } else {
      const team = store.get('Team', input.scope.team);
      const id = text(team, 'id');
      if (team === undefined || id === undefined) return;
      scope = 'team';
      teamId = id;
      groups = customViewGroups(
        { scope, teamId, ownerId: me },
        { id, private: team['private'] === true },
      );
    }
    const at = store.now.toISOString();
    store.insert('CustomView', {
      id: input.id,
      model: input.model ?? 'issue',
      name: input.name,
      description: input.description ?? '',
      icon: input.icon ?? null,
      color: input.color ?? null,
      scope,
      teamId,
      ownerId: me,
      creatorId: me,
      filters: input.filters,
      display:
        input.display ??
        (input.model === 'project' ? DEFAULT_PROJECT_VIEW_STATE : DEFAULT_VIEW_STATE),
      groups,
      createdAt: at,
      updatedAt: at,
    });
  },
});

/**
 * Who may call `view.update` before the handler reads the locked row (SPEC-021 §5.2): a personal
 * view only its owner; a workspace view any user, never a key limited to some teams; a team view
 * anyone who sees it. The owner-or-Admin rule for making a view personal needs the locked row and
 * is the handler's (E39).
 */
function mayUpdate(
  p: PermissionPredicates,
  refs: ResolvedRefs,
  scope: z.infer<typeof ViewScopeInput> | undefined,
): boolean {
  const view = refs['view'];
  if (view === undefined || !('id' in view)) return false;
  let allowed: boolean;
  if (view['scope'] === 'personal') allowed = p.owner(view, 'ownerId');
  else if (view['scope'] === 'workspace') {
    allowed = p.any() && p.allTeamsKey('change workspace views');
  } else allowed = p.any();
  if (!allowed) return false;
  if (scope === 'workspace') return p.allTeamsKey('change workspace views');
  if (scope === 'personal') return p.allTeamsKey('use personal views');
  return true;
}

export const viewUpdate = defineOperation({
  name: 'view.update',
  kind: 'mutation',
  domain: 'view',
  summary: 'Edit a custom view',
  description:
    'Changes a view by id or exact name: name, description, icon, color, scope, filters, display or owner. Anyone who sees a shared view can edit it; a personal view only its owner; making a view personal needs its owner or an Admin. owner is for shared views. Changing nothing writes nothing. A key limited to some teams cannot replace or move settings it cannot see.',
  keywords: ['edit view', 'rename view', 'update view filters', 'change view owner'],
  input: z.object({
    view: ViewRef,
    name: ViewName.optional(),
    description: ViewDescription.optional(),
    icon: ViewIconField.nullable().optional(),
    color: ViewColorField.nullable().optional(),
    scope: ViewScopeInput.optional(),
    filters: FilterSchema.optional(),
    display: DisplaySchema.optional(),
    owner: UserRef.optional(),
  }),
  output: ViewSchema,
  permission: (p, refs, input) => mayUpdate(p, refs, input.scope),
  destructive: false,
  examples: [{ view: 'Open bugs', name: 'Open bugs this week' }],
  optimistic: (store, input) => {
    const row = findView(store, input.view);
    const id = text(row, 'id');
    const me = text(store.get('User', 'me'), 'id');
    if (row === undefined || id === undefined || me === undefined) return;
    const was = text(row, 'scope');
    const becomesPersonal = input.scope === 'personal';
    // The client sees both facts, so it refuses like the server (SPEC-021 §3.4 item 6).
    if (input.owner !== undefined && (was === 'personal' || becomesPersonal)) {
      throw new OptimisticRefusal(VIEW_PERSONAL_OWNER_MESSAGE);
    }
    const patch: Record<string, unknown> = {};
    const change = (field: string, value: unknown) => {
      if (canonicalJson(row[field]) !== canonicalJson(value)) patch[field] = value;
    };
    if (input.name !== undefined) change('name', input.name);
    if (input.description !== undefined) change('description', input.description);
    if (input.icon !== undefined) change('icon', input.icon);
    if (input.color !== undefined) change('color', input.color);
    if (input.filters !== undefined) change('filters', input.filters);
    if (input.display !== undefined) change('display', input.display);

    let scope = was;
    let teamId = text(row, 'teamId') ?? null;
    let ownerId = text(row, 'ownerId');
    let team: StoreRow | undefined = teamId === null ? undefined : store.get('Team', teamId);
    if (input.scope !== undefined) {
      if (typeof input.scope === 'string') {
        scope = input.scope;
        teamId = null;
        team = undefined;
        if (input.scope === 'personal' && was !== 'personal') {
          // The view becomes the actor's; only its owner or an Admin may (E39).
          const role = text(store.get('User', 'me'), 'role');
          if (ownerId !== me && role !== undefined && role !== 'admin') {
            throw new OptimisticRefusal(VIEW_MAKE_PERSONAL_MESSAGE);
          }
          ownerId = me;
        }
      } else {
        team = store.get('Team', input.scope.team);
        const next = text(team, 'id');
        if (team === undefined || next === undefined) return;
        scope = 'team';
        teamId = next;
      }
    }
    if (input.owner !== undefined) {
      const owner = text(store.get('User', input.owner), 'id');
      if (owner === undefined) return;
      ownerId = owner;
    }
    if (scope === 'team' && team === undefined) return;
    if (
      scope === 'team' &&
      team?.['private'] === true &&
      teamId !== null &&
      ownerId !== undefined
    ) {
      // A private team's view needs an owner who is a member (SPEC-021 §3.4 item 5); when the
      // replica can't show it the server decides.
      if (store.find('TeamMembership', { teamId, userId: ownerId }).length === 0) return;
    }
    change('scope', scope);
    change('teamId', teamId);
    change('ownerId', ownerId);
    if (scope === 'workspace' || scope === 'team' || scope === 'personal') {
      if (ownerId !== undefined) {
        change(
          'groups',
          customViewGroups(
            { scope, teamId, ownerId },
            team === undefined || teamId === null
              ? undefined
              : { id: teamId, private: team['private'] === true },
          ),
        );
      }
    }
    // Nothing differs: the server writes nothing, so no `updatedAt` either.
    if (Object.keys(patch).length === 0) return;
    store.patch('CustomView', id, { ...patch, updatedAt: store.now.toISOString() });
  },
});

// ---------------------------------------------------------------------------------------------
// The default display (PLAN-021 S8)

/** One object with optional fields, not a union: references resolve only in object properties. */
const DefaultTargetSchema = z
  .strictObject({
    team: TeamRef.optional(),
    /** With `team`: `all`, `active` or `backlog`. */
    tab: z.enum(VIEW_TABS).optional(),
    view: ViewRef.optional(),
  })
  .superRefine((target, ctx) => {
    if ((target.team === undefined) === (target.view === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Name one target: {team, tab} or {view}. For example {team: "ENG", tab: "all"}.',
      });
    } else if (target.team !== undefined && target.tab === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['tab'],
        message: 'A team target needs tab: all, active or backlog.',
      });
    } else if (target.view !== undefined && target.tab !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['tab'],
        message: 'Only a team target has a tab. Remove it, or name a team.',
      });
    }
  });

export const viewSetDefaultDisplay = defineOperation({
  name: 'view.setDefaultDisplay',
  kind: 'mutation',
  domain: 'view',
  summary: 'Set the default display options of a view for everyone',
  description:
    'Saves display (layout, grouping, ordering, properties, hidden columns) as the default of a team tab ({team, tab}) or as the display of a custom view ({view}), for everyone who sees it and has no display of their own. Also removes the caller’s own display for that target. A personal view only its owner; a key limited to some teams can set only its teams’ tabs and views.',
  keywords: ['set default display', 'save for everyone', 'team default view', 'default layout'],
  input: z.object({ target: DefaultTargetSchema, display: ViewStateSchema }),
  output: z.object({ display: ViewStateSchema }),
  permission: (p, refs) => {
    const view = refs['target.view'];
    if (view === undefined) return p.any();
    if (!('id' in view)) return false;
    if (view['scope'] === 'personal') {
      return p.owner(view, 'ownerId') && p.allTeamsKey('use personal views');
    }
    if (view['scope'] === 'workspace') return p.any() && p.allTeamsKey('change workspace views');
    return p.any();
  },
  destructive: false,
  examples: [{ target: { team: 'ENG', tab: 'all' }, display: DEFAULT_VIEW_STATE }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    const at = store.now.toISOString();
    const { target } = input;
    let key: PreferenceKey;
    if (target.view !== undefined) {
      const row = findView(store, target.view);
      const id = text(row, 'id');
      if (row === undefined || id === undefined) return;
      if (canonicalJson(row['display']) !== canonicalJson(input.display)) {
        store.patch('CustomView', id, { display: input.display, updatedAt: at });
      }
      key = { target: 'view', viewId: id };
    } else {
      const team = target.team === undefined ? undefined : store.get('Team', target.team);
      const teamId = text(team, 'id');
      const tab = target.tab;
      if (team === undefined || teamId === undefined || tab === undefined) return;
      const existing = store.find('ViewDefault', { teamId, tab })[0];
      const id = text(existing, 'id');
      if (existing === undefined || id === undefined) {
        store.insert('ViewDefault', {
          // A stand-in until the server's row arrives; the same for the same team and tab.
          id: placeholderPreferenceId(teamId, { target: 'team', teamId, tab }),
          teamId,
          tab,
          display: input.display,
          updatedById: me,
          groups: viewDefaultGroups({ teamId }, { id: teamId, private: team['private'] === true }),
          createdAt: at,
          updatedAt: at,
        });
      } else if (canonicalJson(existing['display']) !== canonicalJson(input.display)) {
        store.patch('ViewDefault', id, {
          display: input.display,
          updatedById: me,
          updatedAt: at,
        });
      }
      key = { target: 'team', teamId, tab };
    }
    const own = text(
      store.find('ViewPreference', { userId: me, ...preferenceColumns(key) })[0],
      'id',
    );
    if (own !== undefined) store.remove('ViewPreference', own);
  },
});

// ---------------------------------------------------------------------------------------------
// Delete (PLAN-021 S7b)

/** SPEC-021 §3.4 item 8. */
export const VIEW_DELETE_FORBIDDEN_MESSAGE = "Only the view's owner or an Admin can delete it.";

export const viewDelete = defineOperation({
  name: 'view.delete',
  kind: 'mutation',
  domain: 'view',
  summary: 'Delete a custom view',
  description:
    'Deletes a view by id or exact name, for everyone, with every user’s favorites and display options of it. It cannot be undone. A shared view can be deleted by its owner or an Admin who can see it, a personal view by its owner. A key limited to some teams cannot delete workspace views.',
  keywords: ['delete view', 'remove view', 'delete saved view'],
  input: z.object({ view: ViewRef }),
  output: z.object({ id: z.uuid() }),
  permission: (p, refs) => {
    const view = refs['view'];
    if (view === undefined || !('id' in view)) return false;
    if (view['scope'] === 'personal') {
      return p.owner(view, 'ownerId') && p.allTeamsKey('use personal views');
    }
    if (view['scope'] === 'workspace' && !p.allTeamsKey('change workspace views')) return false;
    return p.owner(view, 'ownerId') || p.admin();
  },
  destructive: true,
  examples: [{ view: 'Open bugs' }],
  optimistic: (store, input) => {
    const row = findView(store, input.view);
    const id = text(row, 'id');
    const me = text(store.get('User', 'me'), 'id');
    if (row === undefined || id === undefined || me === undefined) return;
    const role = text(store.get('User', 'me'), 'role');
    if (text(row, 'ownerId') !== me && role !== undefined && role !== 'admin') {
      throw new OptimisticRefusal(VIEW_DELETE_FORBIDDEN_MESSAGE);
    }
    // Only the rows this replica holds: the user's own favorites and displays of the view.
    for (const model of ['Favorite', 'ViewPreference']) {
      for (const own of store.find(model, { viewId: id })) {
        const ownId = text(own, 'id');
        if (ownId !== undefined) store.remove(model, ownId);
      }
    }
    store.remove('CustomView', id);
  },
});
