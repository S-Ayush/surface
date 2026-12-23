/**
 * Project view state (SPEC-034 §4; PLAN-034 S1): what a list of projects can be filtered by,
 * grouped by and ordered by, and the display options that go with it. Pure and shared: the
 * projects pages run it on the replica, and a saved project view stores the same documents
 * (`CustomView.filters` and `.display`).
 *
 * - Filters use the shared engine with `PROJECT_FILTER_FIELDS`, so a project filter has the same
 *   syntax, URL form and relative values as an issue filter. Reference fields hold ids.
 * - `ProjectViewStateSchema` is strict (what an operation writes); `readProjectViewState` never
 *   fails and falls back field by field, so a newer client's value still renders.
 * - Grouping by `team` uses the project's lead team, so each project sits in one group and group
 *   counts add up. The `team` filter still matches every team the project takes part in.
 * - There is no separate manual order: projects carry no sort key, so "manual" would be the same
 *   as name order (SPEC-034 §4 lists both; the second is dropped).
 */
import { z } from 'zod';
import {
  defineFilterFields,
  matches,
  resolveFilter,
  type FieldGetter,
  type Filter,
  type FilterContext,
} from './filter/index.js';
import { compareText, NAME_COLLATOR } from './issue-compare.js';
import { PROJECT_STATUSES, type ProjectStatus } from './project.js';
import { utf8Length } from './sha1.js';

export const PROJECT_FILTER_FIELDS = defineFilterFields({
  status: { type: 'enum', values: PROJECT_STATUSES },
  priority: { type: 'number' },
  lead: { type: 'ref' },
  member: { type: 'refs' },
  team: { type: 'refs' },
  startDate: { type: 'day' },
  targetDate: { type: 'day' },
  creator: { type: 'ref' },
});
export type ProjectFilterField = keyof typeof PROJECT_FILTER_FIELDS;

/** What a project row needs for filtering, grouping and ordering. Dates are `YYYY-MM-DD`. */
export interface ProjectViewRow {
  readonly id: string;
  readonly name: string;
  readonly status: ProjectStatus;
  /** 0 is no priority; 1 urgent to 4 low. */
  readonly priority: number;
  readonly leadId: string | null;
  readonly leadTeamId: string;
  readonly memberIds: readonly string[];
  /** Every team the project takes part in, the lead team included. */
  readonly teamIds: readonly string[];
  readonly startDate: string | null;
  readonly targetDate: string | null;
  readonly creatorId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const VALUES: { readonly [F in ProjectFilterField]: (row: ProjectViewRow) => unknown } = {
  status: (row) => row.status,
  priority: (row) => row.priority,
  lead: (row) => row.leadId,
  member: (row) => row.memberIds,
  team: (row) => row.teamIds,
  startDate: (row) => row.startDate,
  targetDate: (row) => row.targetDate,
  creator: (row) => row.creatorId,
};

const projectField = (field: string): field is ProjectFilterField => Object.hasOwn(VALUES, field);

const getter: FieldGetter<ProjectViewRow> = (row, field) =>
  projectField(field) ? VALUES[field](row) : undefined;

/**
 * The rows `filter` matches, in their order. Throws `FilterError` for a filter the server would
 * refuse (an unknown field, an operator its type lacks, a malformed value).
 */
export function filterProjects<Row extends ProjectViewRow>(
  rows: readonly Row[],
  filter: Filter,
  ctx: FilterContext,
): Row[] {
  const resolved = resolveFilter(filter, PROJECT_FILTER_FIELDS, ctx);
  return rows.filter((row) => matches(resolved, row, getter));
}

// --- View state --------------------------------------------------------------------------------

export const PROJECT_GROUPINGS = ['none', 'status', 'lead', 'priority', 'team'] as const;
export const PROJECT_ORDERING_FIELDS = [
  'name',
  'status',
  'priority',
  'targetDate',
  'updatedAt',
  'createdAt',
] as const;
/** Display properties in the order a row shows them. */
export const PROJECT_PROPERTIES = [
  'lead',
  'status',
  'priority',
  'targetDate',
  'teams',
  'progress',
] as const;

export type ProjectGrouping = (typeof PROJECT_GROUPINGS)[number];
export type ProjectOrderingField = (typeof PROJECT_ORDERING_FIELDS)[number];
export type ProjectProperty = (typeof PROJECT_PROPERTIES)[number];

/** A project view state is at most 2 KB as JSON. */
export const PROJECT_VIEW_STATE_MAX_BYTES = 2048;

const FIELDS = {
  version: z.literal(1),
  layout: z.literal('list'),
  grouping: z.enum(PROJECT_GROUPINGS),
  ordering: z.strictObject({ field: z.enum(PROJECT_ORDERING_FIELDS), reversed: z.boolean() }),
  properties: z
    .array(z.enum(PROJECT_PROPERTIES))
    .refine((list) => new Set(list).size === list.length, {
      message: 'Display properties can be listed only once each',
    }),
  showEmptyGroups: z.boolean(),
  /** Completed and Canceled projects, hidden by default (SPEC-034 §4). */
  showClosed: z.boolean(),
} as const;

export const ProjectViewStateSchema = z
  .strictObject(FIELDS)
  .refine((state) => utf8Length(JSON.stringify(state)) <= PROJECT_VIEW_STATE_MAX_BYTES, {
    message: 'A project view state must be 2 KB or less',
  });
export type ProjectViewState = z.infer<typeof ProjectViewStateSchema>;

export const DEFAULT_PROJECT_VIEW_STATE: ProjectViewState = {
  version: 1,
  layout: 'list',
  grouping: 'status',
  ordering: { field: 'targetDate', reversed: false },
  properties: [...PROJECT_PROPERTIES],
  showEmptyGroups: false,
  showClosed: false,
};

/** A stored value as a state: each field on its own, falling back to its default. */
export function readProjectViewState(value: unknown): ProjectViewState {
  const stored: Record<string, unknown> =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {};
  const field = <K extends keyof typeof FIELDS>(key: K): z.infer<(typeof FIELDS)[K]> => {
    const parsed = FIELDS[key].safeParse(stored[key]);
    return parsed.success
      ? (parsed.data as z.infer<(typeof FIELDS)[K]>)
      : (DEFAULT_PROJECT_VIEW_STATE[key] as z.infer<(typeof FIELDS)[K]>);
  };
  return {
    version: 1,
    layout: 'list',
    grouping: field('grouping'),
    ordering: field('ordering'),
    properties: field('properties'),
    showEmptyGroups: field('showEmptyGroups'),
    showClosed: field('showClosed'),
  };
}

// --- Ordering ----------------------------------------------------------------------------------

type Ordering = ProjectViewState['ordering'];

const STATUS_RANK: Readonly<Record<ProjectStatus, number>> = Object.fromEntries(
  PROJECT_STATUSES.map((status, index) => [status, index]),
) as Record<ProjectStatus, number>;

/** Urgent first, no priority last. */
const priorityRank = (priority: number): number => (priority === 0 ? 5 : priority);

/** Missing dates stay last in both directions; the others are compared as text (`YYYY-MM-DD`). */
function compareDates(a: string | null, b: string | null, reversed: boolean): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const order = compareText(a, b);
  return reversed ? -order : order;
}

/**
 * The comparator of an ordering. Total: ties fall to the name, then the id, so equal values
 * never swap between renders. `reversed` flips the primary key only. Natural directions: names
 * A to Z, statuses in workflow order, priority urgent first, target date earliest first, and
 * last updated and last created newest first.
 */
export function compareProjects(
  ordering: Ordering,
): (a: ProjectViewRow, b: ProjectViewRow) => number {
  const flip = ordering.reversed ? -1 : 1;
  const primary = (a: ProjectViewRow, b: ProjectViewRow): number => {
    switch (ordering.field) {
      case 'name':
        return flip * NAME_COLLATOR.compare(a.name, b.name);
      case 'status':
        return flip * (STATUS_RANK[a.status] - STATUS_RANK[b.status]);
      case 'priority':
        return flip * (priorityRank(a.priority) - priorityRank(b.priority));
      case 'targetDate':
        return compareDates(a.targetDate, b.targetDate, ordering.reversed);
      case 'updatedAt':
        return flip * -compareText(a.updatedAt, b.updatedAt);
      case 'createdAt':
        return flip * -compareText(a.createdAt, b.createdAt);
    }
  };
  return (a, b) =>
    primary(a, b) || NAME_COLLATOR.compare(a.name, b.name) || compareText(a.id, b.id);
}

export function sortProjects<Row extends ProjectViewRow>(
  rows: readonly Row[],
  ordering: Ordering,
): Row[] {
  return [...rows].sort(compareProjects(ordering));
}

// --- Grouping ----------------------------------------------------------------------------------

/** The names grouping needs; a lookup that is missing reads as a group with no name. */
export interface ProjectLookups {
  readonly users: readonly {
    readonly id: string;
    readonly displayName: string;
    readonly deactivated?: boolean;
  }[];
  readonly teams: readonly { readonly id: string; readonly name: string }[];
}

export interface ProjectGroup<Row> {
  /** Stable across renders: `all`, a status, `priority:<n>`, `lead:<id>`, `team:<id>` or `none`. */
  readonly key: string;
  readonly name: string;
  /** A group of a deactivated lead stays, marked (SPEC-034 E-1). */
  readonly deactivated: boolean;
  readonly rows: Row[];
}

const PRIORITY_NAMES = ['No priority', 'Urgent', 'High', 'Medium', 'Low'] as const;
export const PROJECT_STATUS_NAMES: Readonly<Record<ProjectStatus, string>> = {
  backlog: 'Backlog',
  planned: 'Planned',
  in_progress: 'In progress',
  paused: 'Paused',
  completed: 'Completed',
  canceled: 'Canceled',
};

/** Whether a project is Completed or Canceled. */
export const isClosedProject = (row: Pick<ProjectViewRow, 'status'>): boolean =>
  row.status === 'completed' || row.status === 'canceled';

/**
 * Groups already filtered and ordered rows. Each row lands in exactly one group, in its order.
 * Status and priority groups follow their natural order and may be shown empty; lead and team
 * groups are sorted by name, with "No lead" last, and exist only when they hold a row.
 */
export function groupProjects<Row extends ProjectViewRow>(
  rows: readonly Row[],
  state: Pick<ProjectViewState, 'grouping' | 'showEmptyGroups'>,
  lookups: ProjectLookups,
): ProjectGroup<Row>[] {
  const visible = rows;
  const group = (key: string, name: string, deactivated = false): ProjectGroup<Row> => ({
    key,
    name,
    deactivated,
    rows: [],
  });
  switch (state.grouping) {
    case 'none':
      return visible.length === 0 ? [] : [{ ...group('all', 'Projects'), rows: [...visible] }];
    case 'status': {
      const groups = PROJECT_STATUSES.map((status) => group(status, PROJECT_STATUS_NAMES[status]));
      for (const row of visible) groups[STATUS_RANK[row.status]]?.rows.push(row);
      return state.showEmptyGroups ? groups : groups.filter((g) => g.rows.length > 0);
    }
    case 'priority': {
      const groups = [1, 2, 3, 4, 0].map((p) =>
        group(`priority:${String(p)}`, PRIORITY_NAMES[p] ?? ''),
      );
      for (const row of visible) {
        const index = priorityRank(row.priority) - 1;
        groups[index]?.rows.push(row);
      }
      return state.showEmptyGroups ? groups : groups.filter((g) => g.rows.length > 0);
    }
    case 'lead': {
      const byId = new Map<string, ProjectGroup<Row>>();
      const none = group('none', 'No lead');
      for (const row of visible) {
        if (row.leadId === null) {
          none.rows.push(row);
          continue;
        }
        let g = byId.get(row.leadId);
        if (g === undefined) {
          const user = lookups.users.find((u) => u.id === row.leadId);
          g = group(`lead:${row.leadId}`, user?.displayName ?? '', user?.deactivated === true);
          byId.set(row.leadId, g);
        }
        g.rows.push(row);
      }
      const named = [...byId.values()].sort(
        (a, b) => NAME_COLLATOR.compare(a.name, b.name) || compareText(a.key, b.key),
      );
      return none.rows.length > 0 ? [...named, none] : named;
    }
    case 'team': {
      const byId = new Map<string, ProjectGroup<Row>>();
      for (const row of visible) {
        let g = byId.get(row.leadTeamId);
        if (g === undefined) {
          const team = lookups.teams.find((t) => t.id === row.leadTeamId);
          g = group(`team:${row.leadTeamId}`, team?.name ?? '');
          byId.set(row.leadTeamId, g);
        }
        g.rows.push(row);
      }
      return [...byId.values()].sort(
        (a, b) => NAME_COLLATOR.compare(a.name, b.name) || compareText(a.key, b.key),
      );
    }
  }
}

/**
 * The whole pipeline of a projects page: filter, hide closed ones unless asked, order, group.
 * `filter` is null for none.
 */
export function projectView<Row extends ProjectViewRow>(
  rows: readonly Row[],
  filter: Filter | null,
  state: ProjectViewState,
  lookups: ProjectLookups,
  ctx: FilterContext,
): ProjectGroup<Row>[] {
  const filtered = filter === null ? [...rows] : filterProjects(rows, filter, ctx);
  const shown = state.showClosed ? filtered : filtered.filter((row) => !isClosedProject(row));
  return groupProjects(sortProjects(shown, state.ordering), state, lookups);
}
