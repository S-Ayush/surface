/**
 * `groupIssues`: the groups and sub-groups of a view (SPEC-020 §3.3, §3.9, §4.2). Pure: it reads
 * its arguments only, never the store, the clock (`now` is an argument) or the machine's language.
 *
 * - **Which issues show never depends on the grouping.** Before grouping, an issue whose status or
 *   team the lookups lack is left out, as M1's lists do (`toRow` in the list model, and
 *   `statusGroups`). Everything after that places every remaining issue: an unknown assignee reads
 *   as No assignee (M1's rows show it unassigned), and unknown label ids are skipped (`labelsOf`).
 * - The issues are sorted once by the view's ordering, then dealt into groups in that order, so
 *   grouping is O(n log n) plus the output size, and no group sorts its own issues.
 * - An issue appears once per group its value selects (one row per label, so an issue with two
 *   labels has two rows), and **once** in any one group. Rows are keyed `(group path, issue id)`.
 */
import { completedWindowIncludes } from './completed-window.js';
import type { CycleState } from './cycle-rules.js';
import { compareIssues, compareNames, compareText, type ComparableIssue } from './issue-compare.js';
import type { GroupableStatus } from './issue-order.js';
import { PRIORITIES } from './priority.js';
import { STATUS_CATEGORIES, type StatusCategory } from './status-category.js';
import { NONE_KEY, idKey, labelNameKey, namedStatusKey, valueKey } from './view-state-keys.js';
import { sameGrouping, type ViewGrouping, type ViewState } from './view-state.js';

/** What the groupings read of an issue. */
export interface DisplayIssue extends ComparableIssue {
  readonly teamId: string;
  readonly labelIds: readonly string[];
  readonly completedAt: string | null;
  readonly canceledAt: string | null;
  /** M3 (SPEC-032, SPEC-033). Absent or null reads as No project / No cycle. */
  readonly projectId?: string | null;
  readonly cycleId?: string | null;
  /** M3 (SPEC-030): absent or null reads as No parent issue. */
  readonly parentId?: string | null;
}

export interface LookupStatus extends GroupableStatus {
  readonly teamId: string;
}

export interface LookupLabel {
  readonly id: string;
  readonly name: string;
  /** Null for a workspace label. */
  readonly teamId: string | null;
  readonly parentId: string | null;
  readonly isGroup: boolean;
  /** Groups only: single-select (SPEC-010 §4.2, INV-07). */
  readonly exclusive: boolean;
  readonly archivedAt: string | null;
}

export interface LookupUser {
  readonly id: string;
  readonly displayName: string;
  readonly active: boolean;
}

export interface LookupTeam {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

/** A live project the person can see. `teamId` is its lead team. */
export interface LookupProject {
  readonly id: string;
  readonly name: string;
  readonly teamId: string;
}

/**
 * An issue that is the parent of others, as a column. `name` is "ENG-12 Fix login"; `number` orders
 * the columns; `teamId` is the issue's team.
 */
export interface LookupParent {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly number: number;
}

/** A cycle of a team the person can see. `name` is the display name ("Cycle 3" or the custom one). */
export interface LookupCycle {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly number: number;
  readonly state: CycleState;
}

/**
 * What `groupIssues` looks up.
 * - `teamView` is **required and never worked out from `teams`**: true on a team's own pages (the
 *   team's statuses, one group each, keyed `id:<uuid>`; Team grouping reads as None, E17), false on
 *   My issues and on workspace and personal views (named status groups keyed
 *   `status:<category>:<name>`, as M1's My issues, even for someone in one team, so a stored
 *   `hiddenColumns` keeps matching when they join a second team).
 * - `teams` are the view's teams **already in the user's sidebar order** (SPEC-021's
 *   `sidebarTeams`, so this slice doesn't need it). An issue of another team is left out.
 *   **`teams` means the teams the view covers that the person can see, never the teams of the issues
 *   shown**: columns (Show empty groups, combined label groups) must not change with the data.
 * - `statuses` are those of the view's teams; Show empty groups lists the groups of `teams` only.
 */
export interface GroupLookups {
  readonly teamView: boolean;
  readonly statuses: readonly LookupStatus[];
  readonly labels: readonly LookupLabel[];
  readonly users: readonly LookupUser[];
  readonly memberships: readonly { readonly teamId: string; readonly userId: string }[];
  readonly teams: readonly LookupTeam[];
  /**
   * Live projects and the cycles the view can use (SPEC-033 §4: a deleted project is "no project"
   * everywhere, so the caller leaves it out). Left out, every issue reads as No project / No cycle.
   */
  readonly projects?: readonly LookupProject[];
  readonly cycles?: readonly LookupCycle[];
  /**
   * The live issues this view can show that have sub-issues, for grouping by Parent issue. A parent
   * the lookups lack (deleted, or not visible) reads as No parent issue. Left out, every issue does.
   */
  readonly parents?: readonly LookupParent[];
}

/** The part of the view state grouping reads. */
export type GroupingState = Pick<
  ViewState,
  'layout' | 'grouping' | 'subGrouping' | 'ordering' | 'completedIssues' | 'showEmptyGroups'
>;

/** What a group is, for its header, its icon and the composer's `+` (null where "No value"). */
export type GroupRef =
  | { readonly type: 'none' }
  | { readonly type: 'status'; readonly status: LookupStatus }
  /** The status of the group with the lowest position among those of its issues. */
  | { readonly type: 'namedStatus'; readonly status: LookupStatus }
  | { readonly type: 'statusType'; readonly category: StatusCategory }
  | { readonly type: 'assignee'; readonly user: LookupUser | null }
  | { readonly type: 'priority'; readonly priority: number }
  /**
   * For display only (never to handle a drop, SPEC-020 §3.6): the lowest id among the live labels
   * of the group's name that the view can use, else an archived one (`chipOf`). Null for No
   * label.
   */
  | {
      readonly type: 'label';
      readonly label: LookupLabel | null;
      /** Every label the column merges (same name, real labels of the view), by id. */
      readonly labels: readonly LookupLabel[];
    }
  | {
      readonly type: 'labelGroup';
      /** The group the view saved. */
      readonly group: LookupLabel;
      /** Every group combined into the columns: `group` first, then the others by id. */
      readonly groups: readonly LookupLabel[];
      readonly label: LookupLabel | null;
      /** Every label the column merges, from all the combined groups, by id. */
      readonly labels: readonly LookupLabel[];
    }
  | { readonly type: 'team'; readonly team: LookupTeam }
  | { readonly type: 'project'; readonly project: LookupProject | null }
  | { readonly type: 'cycle'; readonly cycle: LookupCycle | null }
  | { readonly type: 'parent'; readonly parent: LookupParent | null };

export interface GroupRow<I> {
  /** `rowKey(path, issue.id)`: unique in the result, even for an issue in several groups. */
  readonly key: string;
  readonly issue: I;
}

export interface DisplayGroup<I> {
  /** The tagged key of SPEC-020 §4.1 (what `hiddenColumns` stores). */
  readonly key: string;
  /** This group's key, or its parent's path and this key: `label:Bug/id:<uuid>`. */
  readonly path: string;
  /** The header text. Empty for the one group of grouping None. */
  readonly name: string;
  readonly ref: GroupRef;
  /** Issues in the group, each once (a group's rows, when it has no sub-groups). */
  readonly count: number;
  /** The sum of the stored estimates, issues with none skipped; "N pts" is the caller's text. */
  readonly estimateSum: number;
  /** The group's issues in the view's order, each once. */
  readonly issues: readonly I[];
  /** The group's rows: empty when `subGroups` is set (the rows are in the sub-groups). */
  readonly rows: readonly GroupRow<I>[];
  /** Null when the view has no sub-grouping. */
  readonly subGroups: readonly DisplayGroup<I>[] | null;
}

const CATEGORY_NAMES: Readonly<Record<StatusCategory, string>> = {
  triage: 'Triage',
  backlog: 'Backlog',
  unstarted: 'Unstarted',
  started: 'Started',
  completed: 'Completed',
  canceled: 'Canceled',
  duplicate: 'Duplicate',
};

/** The five categories a Status type grouping lists when empty (Triage and Duplicate left out). */
const STATUS_TYPE_CATEGORIES: readonly StatusCategory[] = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
];

const NO_VALUE_RANK = Number.MAX_SAFE_INTEGER;

const categoryRank = (category: StatusCategory): number => STATUS_CATEGORIES.indexOf(category);

/**
 * One group before it is built. `nameOrder` is how names of this grouping tie-break: human text for
 * assignees, labels and label groups; M1's code-unit order for named status groups (M1's order
 * wins there); none where the rank or position already decides. The key is always the last rule,
 * so two groups with different keys never tie.
 */
interface GroupDef {
  readonly key: string;
  readonly name: string;
  readonly nameOrder: ((a: string, b: string) => number) | null;
  ref: GroupRef;
  rank: number;
  pos: string;
}

function compareDefs(a: GroupDef, b: GroupDef): number {
  return (
    (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0) ||
    compareText(a.pos, b.pos) ||
    (a.nameOrder === null ? 0 : a.nameOrder(a.name, b.name)) ||
    compareText(a.key, b.key)
  );
}

/** The status order of `namedStatusGroups`: category, position, then id. */
function compareStatuses(a: GroupableStatus, b: GroupableStatus): number {
  return (
    categoryRank(a.category) - categoryRank(b.category) ||
    compareText(a.position, b.position) ||
    compareText(a.id, b.id)
  );
}

/** One level of grouping: which groups an issue is in, and every group that could exist. */
interface Dimension<I> {
  /** The groups the issue is in: each key once, at least one. */
  place(issue: I): readonly GroupDef[];
  /** Every possible group of §3.9 (the placed ones are the same objects). Call after all `place`s. */
  everything(): readonly GroupDef[];
}

interface Ctx {
  readonly lookups: GroupLookups;
  readonly statusById: ReadonlyMap<string, LookupStatus>;
  readonly labelById: ReadonlyMap<string, LookupLabel>;
  readonly userById: ReadonlyMap<string, LookupUser>;
  readonly teamById: ReadonlyMap<string, LookupTeam>;
  readonly projectById: ReadonlyMap<string, LookupProject>;
  readonly cycleById: ReadonlyMap<string, LookupCycle>;
  readonly parentById: ReadonlyMap<string, LookupParent>;
}

/** Whether a team's statuses and labels are listed by Show empty groups (workspace labels are). */
const inView = (ctx: Ctx, teamId: string | null): boolean =>
  teamId === null || ctx.teamById.has(teamId);

function noValue(name: string, ref: GroupRef, rank = NO_VALUE_RANK): GroupDef {
  return { key: NONE_KEY, name, nameOrder: null, ref, rank, pos: '' };
}

/** A map of defs by key that creates a def on first use. */
function registry(): {
  readonly defs: Map<string, GroupDef>;
  readonly get: (key: string, make: () => GroupDef) => GroupDef;
} {
  const defs = new Map<string, GroupDef>();
  return {
    defs,
    get(key, make) {
      let def = defs.get(key);
      if (def === undefined) {
        def = make();
        defs.set(key, def);
      }
      return def;
    },
  };
}

/** The statuses of the view's teams that Show empty groups lists (Triage, Duplicate left out). */
function listedStatuses(ctx: Ctx): LookupStatus[] {
  return ctx.lookups.statuses.filter(
    (status) =>
      inView(ctx, status.teamId) && status.category !== 'triage' && status.category !== 'duplicate',
  );
}

function statusDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const define = (status: LookupStatus): GroupDef => ({
    key: idKey(status.id),
    name: status.name,
    nameOrder: null,
    ref: { type: 'status', status },
    rank: categoryRank(status.category),
    pos: status.position,
  });
  return {
    place(issue) {
      const status = ctx.statusById.get(issue.statusId);
      return status === undefined ? [] : [get(idKey(status.id), () => define(status))];
    },
    everything: () =>
      listedStatuses(ctx).map((status) => defs.get(idKey(status.id)) ?? define(status)),
  };
}

/** My issues' groups: one per status name and category, headed by the lowest position (§3.3). */
function namedStatusDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const define = (status: LookupStatus, key: string): GroupDef => ({
    key,
    name: status.name,
    // M1's order (`namedStatusGroups`): the plain name, never a collator.
    nameOrder: compareText,
    ref: { type: 'namedStatus', status },
    rank: categoryRank(status.category),
    pos: status.position,
  });
  const lower = (def: GroupDef, status: LookupStatus): void => {
    if (def.ref.type === 'namedStatus' && compareStatuses(status, def.ref.status) < 0) {
      def.ref = { type: 'namedStatus', status };
      def.pos = status.position;
    }
  };
  return {
    place(issue) {
      const status = ctx.statusById.get(issue.statusId);
      if (status === undefined) return [];
      const key = namedStatusKey(status.category, status.name);
      const def = get(key, () => define(status, key));
      // Among the statuses of its issues, like `namedStatusGroups`, so the order doesn't move when
      // a status that no issue uses is added or Show empty groups is switched.
      lower(def, status);
      return [def];
    },
    everything() {
      const all = new Map<string, GroupDef>();
      for (const status of listedStatuses(ctx)) {
        const key = namedStatusKey(status.category, status.name);
        const placed = defs.get(key);
        if (placed !== undefined) all.set(key, placed);
        else {
          const empty = all.get(key);
          if (empty === undefined) all.set(key, define(status, key));
          else lower(empty, status);
        }
      }
      return [...all.values()];
    },
  };
}

function statusTypeDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const define = (category: StatusCategory): GroupDef => ({
    key: valueKey(category),
    name: CATEGORY_NAMES[category],
    nameOrder: null,
    ref: { type: 'statusType', category },
    rank: categoryRank(category),
    pos: '',
  });
  return {
    place(issue) {
      const status = ctx.statusById.get(issue.statusId);
      return status === undefined
        ? []
        : [get(valueKey(status.category), () => define(status.category))];
    },
    everything: () =>
      STATUS_TYPE_CATEGORIES.map((category) => defs.get(valueKey(category)) ?? define(category)),
  };
}

function assigneeDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const none = noValue('No assignee', { type: 'assignee', user: null });
  const define = (user: LookupUser): GroupDef => ({
    key: idKey(user.id),
    name: user.displayName,
    nameOrder: compareNames,
    ref: { type: 'assignee', user },
    rank: 0,
    pos: '',
  });
  return {
    place(issue) {
      // An assignee the lookups lack (deleted, or not visible) reads as no assignee, as M1's rows.
      const user = issue.assigneeId === null ? undefined : ctx.userById.get(issue.assigneeId);
      return [user === undefined ? none : get(idKey(user.id), () => define(user))];
    },
    everything() {
      // A team view: the team's members; otherwise every active user (§3.9).
      const members = ctx.lookups.teamView
        ? new Set(
            ctx.lookups.memberships
              .filter((membership) => ctx.teamById.has(membership.teamId))
              .map((membership) => membership.userId),
          )
        : null;
      const result: GroupDef[] = [none];
      for (const user of ctx.lookups.users) {
        const placed = defs.get(idKey(user.id));
        if (placed !== undefined) result.push(placed);
        else if (user.active && (members === null || members.has(user.id))) {
          result.push(define(user));
        }
      }
      return result;
    },
  };
}

function priorityDimension<I extends DisplayIssue>(): Dimension<I> {
  const { defs, get } = registry();
  // Priority 0 is the No-value group (`none`), but it follows Low (D3).
  const none = noValue('No priority', { type: 'priority', priority: 0 }, 5);
  const define = (priority: number, name: string): GroupDef => ({
    key: valueKey(priority),
    name,
    nameOrder: null,
    ref: { type: 'priority', priority },
    rank: priority,
    pos: '',
  });
  const valid = PRIORITIES.filter((entry) => entry.value >= 1);
  return {
    place(issue) {
      const entry = valid.find((candidate) => candidate.value === issue.priority);
      return [
        entry === undefined
          ? none
          : get(valueKey(entry.value), () => define(entry.value, entry.label)),
      ];
    },
    everything: () => [
      ...valid.map((entry) => defs.get(valueKey(entry.value)) ?? define(entry.value, entry.label)),
      none,
    ],
  };
}

/** The labels of the lookups by name. */
function labelsByName(labels: readonly LookupLabel[]): Map<string, LookupLabel[]> {
  const byName = new Map<string, LookupLabel[]>();
  for (const label of labels) {
    const same = byName.get(label.name);
    if (same === undefined) byName.set(label.name, [label]);
    else same.push(label);
  }
  return byName;
}

/** The real labels (never label groups) among `candidates` that `usable` allows, by id. */
const labelPool = (
  candidates: readonly LookupLabel[] | undefined,
  usable: (label: LookupLabel) => boolean,
): LookupLabel[] =>
  (candidates ?? [])
    .filter((label) => !label.isGroup && usable(label))
    .sort((a, b) => compareText(a.id, b.id));

/**
 * The label a merged column's chip shows (display only; a drop looks the label up by name, SPEC-020
 * §3.6): the lowest id of the pool, live labels first, an archived one only when nothing else has
 * the name. Plan choice: the spec doesn't say which label to show. It reads the lookups alone, so
 * it doesn't change with the issues or with Show empty groups. `fallback`, the label an issue
 * carries, is the last resort, so a column always has a chip.
 */
const chipOf = (pool: readonly LookupLabel[], fallback: LookupLabel): LookupLabel =>
  pool.find((label) => label.archivedAt === null) ?? pool[0] ?? fallback;

function labelDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { get } = registry();
  const none = noValue('No label', { type: 'label', label: null, labels: [] });
  const byName = labelsByName(ctx.lookups.labels);
  const defOf = (label: LookupLabel): GroupDef =>
    get(labelNameKey(label.name), () => {
      const pool = labelPool(byName.get(label.name), (other) => inView(ctx, other.teamId));
      return {
        key: labelNameKey(label.name),
        name: label.name,
        nameOrder: compareNames,
        ref: {
          type: 'label',
          label: chipOf(pool, label),
          labels: pool.length > 0 ? pool : [label],
        },
        rank: 0,
        pos: '',
      };
    });
  return {
    place(issue) {
      const placed: GroupDef[] = [];
      for (const id of issue.labelIds) {
        const label = ctx.labelById.get(id);
        if (label === undefined) continue; // deleted, or not visible: skipped like `labelsOf`
        const def = defOf(label);
        if (!placed.includes(def)) placed.push(def);
      }
      return placed.length === 0 ? [none] : placed;
    },
    everything() {
      const result = new Map<string, GroupDef>([[NONE_KEY, none]]);
      for (const label of ctx.lookups.labels) {
        if (label.isGroup || label.archivedAt !== null || !inView(ctx, label.teamId)) continue;
        const def = defOf(label);
        result.set(def.key, def);
      }
      return [...result.values()];
    },
  };
}

/**
 * The label groups a Label group grouping combines (SPEC-020 §3.3, AC-23; the user's decisions of
 * 2026-12-01, on views of several teams and then on a team's own page): the chosen group and every
 * label group of exactly the same name in a team of the view or the workspace. On a team's page
 * the view's teams are that team alone, so it combines the team's group with the workspace's and
 * never another team's. The chosen group comes first, then the others by id. Only groups in the
 * lookups exist, so a group the person can't see changes nothing.
 */
function combinedGroups(ctx: Ctx, chosen: LookupLabel): LookupLabel[] {
  const others = ctx.lookups.labels
    .filter(
      (label) =>
        label.isGroup &&
        label.id !== chosen.id &&
        label.name === chosen.name &&
        inView(ctx, label.teamId),
    )
    .sort((a, b) => compareText(a.id, b.id));
  return [chosen, ...others];
}

/**
 * One column per label name across the combined groups. The key is `label:<name>` on every view,
 * even when one label has that name, so a group added in another team or the workspace never
 * changes a saved key (SPEC-020 §4.1). INV-07 applies to each original
 * group alone: an exclusive group puts an issue in at most one of its columns (D20: the first in
 * group order when it carries two), a multi-select group in all of them, and an issue is in a
 * column once however many groups give it.
 */
function labelGroupDimension<I extends DisplayIssue>(ctx: Ctx, chosen: LookupLabel): Dimension<I> {
  const groups = combinedGroups(ctx, chosen);
  const groupById = new Map(groups.map((group) => [group.id.toLowerCase(), group]));
  const children = ctx.lookups.labels.filter(
    (label) => label.parentId !== null && groupById.has(label.parentId.toLowerCase()),
  );
  const byName = labelsByName(children);
  const childById = new Map(children.map((label) => [label.id, label]));
  const defs = new Map<string, GroupDef>();
  const none = noValue(`No ${chosen.name}`, {
    type: 'labelGroup',
    group: chosen,
    groups,
    label: null,
    labels: [],
  });
  const defOf = (label: LookupLabel): GroupDef => {
    const key = labelNameKey(label.name);
    let def = defs.get(key);
    if (def === undefined) {
      const pool = labelPool(byName.get(label.name), () => true);
      def = {
        key,
        name: label.name,
        nameOrder: compareNames,
        ref: {
          type: 'labelGroup',
          group: chosen,
          groups,
          label: chipOf(pool, label),
          labels: pool.length > 0 ? pool : [label],
        },
        rank: 0,
        pos: '',
      };
      defs.set(key, def);
    }
    return def;
  };
  return {
    place(issue) {
      // The columns each group gives, so INV-07 is applied group by group.
      const perGroup = new Map<string, GroupDef[]>();
      for (const id of issue.labelIds) {
        const label = childById.get(id);
        if (label === undefined || label.parentId === null) continue;
        const groupId = label.parentId.toLowerCase();
        const columns = perGroup.get(groupId);
        const def = defOf(label);
        if (columns === undefined) perGroup.set(groupId, [def]);
        else if (!columns.includes(def)) columns.push(def);
      }
      const placed: GroupDef[] = [];
      for (const [groupId, columns] of perGroup) {
        const kept =
          groupById.get(groupId)?.exclusive === true && columns.length > 1
            ? [columns.reduce((first, def) => (compareDefs(def, first) < 0 ? def : first))]
            : columns;
        for (const def of kept) if (!placed.includes(def)) placed.push(def);
      }
      return placed.length === 0 ? [none] : placed;
    },
    everything() {
      const result: GroupDef[] = [none];
      for (const same of byName.values()) {
        const live = labelPool(same, () => true).find((label) => label.archivedAt === null);
        if (live !== undefined) result.push(defOf(live));
      }
      // Two groups can give one column (`label:<name>`): keep each key once.
      return [...new Map(result.map((def) => [def.key, def])).values()];
    },
  };
}

function teamDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const defs = new Map<string, GroupDef>();
  const rankOf = new Map(ctx.lookups.teams.map((team, index) => [team.id, index]));
  const defOf = (team: LookupTeam): GroupDef => {
    let def = defs.get(idKey(team.id));
    if (def === undefined) {
      def = {
        key: idKey(team.id),
        name: team.name,
        nameOrder: null,
        ref: { type: 'team', team },
        rank: rankOf.get(team.id) ?? 0,
        pos: '',
      };
      defs.set(def.key, def);
    }
    return def;
  };
  return {
    place(issue) {
      const team = ctx.teamById.get(issue.teamId);
      return team === undefined ? [] : [defOf(team)];
    },
    everything: () => ctx.lookups.teams.map(defOf),
  };
}

function projectDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const none = noValue('No project', { type: 'project', project: null });
  const define = (project: LookupProject): GroupDef => ({
    key: idKey(project.id),
    name: project.name,
    nameOrder: compareNames,
    ref: { type: 'project', project },
    rank: 0,
    pos: '',
  });
  return {
    place(issue) {
      // A project the lookups lack (deleted, or not visible) reads as no project (SPEC-033 §4).
      const project = issue.projectId == null ? undefined : ctx.projectById.get(issue.projectId);
      return [project === undefined ? none : get(idKey(project.id), () => define(project))];
    },
    everything() {
      const result: GroupDef[] = [none];
      for (const project of ctx.lookups.projects ?? []) {
        if (!inView(ctx, project.teamId)) continue;
        result.push(defs.get(idKey(project.id)) ?? define(project));
      }
      return result;
    },
  };
}

/** Zero-padded so the text order of `pos` is the number order. */
const CYCLE_POS_WIDTH = 10;
const CYCLE_NUMBER_CEILING = 10 ** CYCLE_POS_WIDTH - 1;
const padNumber = (n: number): string => String(n).padStart(CYCLE_POS_WIDTH, '0');

/**
 * Current cycles first, then upcoming (soonest first), then past (latest first), No cycle last.
 * A plan choice: SPEC-032 doesn't say. Cycles of different teams in one view interleave by number.
 */
function cycleOrder(cycle: LookupCycle): { rank: number; pos: string } {
  switch (cycle.state) {
    case 'active':
    case 'closing':
      return { rank: 0, pos: padNumber(cycle.number) };
    case 'upcoming':
      return { rank: 1, pos: padNumber(cycle.number) };
    case 'completed':
      return { rank: 2, pos: padNumber(CYCLE_NUMBER_CEILING - cycle.number) };
  }
}

function cycleDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const none = noValue('No cycle', { type: 'cycle', cycle: null });
  const define = (cycle: LookupCycle): GroupDef => ({
    key: idKey(cycle.id),
    name: cycle.name,
    nameOrder: compareNames,
    ref: { type: 'cycle', cycle },
    ...cycleOrder(cycle),
  });
  return {
    place(issue) {
      const cycle = issue.cycleId == null ? undefined : ctx.cycleById.get(issue.cycleId);
      return [cycle === undefined ? none : get(idKey(cycle.id), () => define(cycle))];
    },
    everything() {
      const result: GroupDef[] = [none];
      for (const cycle of ctx.lookups.cycles ?? []) {
        if (!inView(ctx, cycle.teamId)) continue;
        result.push(defs.get(idKey(cycle.id)) ?? define(cycle));
      }
      return result;
    },
  };
}

/** Parents run by number, so a team's older issues come first; the columns of two teams interleave. */
function parentDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const none = noValue('No parent issue', { type: 'parent', parent: null });
  const define = (parent: LookupParent): GroupDef => ({
    key: idKey(parent.id),
    name: parent.name,
    nameOrder: compareNames,
    ref: { type: 'parent', parent },
    rank: 0,
    pos: padNumber(Math.min(parent.number, CYCLE_NUMBER_CEILING)),
  });
  return {
    place(issue) {
      const parent = issue.parentId == null ? undefined : ctx.parentById.get(issue.parentId);
      return [parent === undefined ? none : get(idKey(parent.id), () => define(parent))];
    },
    everything() {
      const result: GroupDef[] = [none];
      for (const parent of ctx.lookups.parents ?? []) {
        if (!inView(ctx, parent.teamId)) continue;
        result.push(defs.get(idKey(parent.id)) ?? define(parent));
      }
      return result;
    },
  };
}

function noneDimension<I extends DisplayIssue>(): Dimension<I> {
  const only = noValue('', { type: 'none' });
  return { place: () => [only], everything: () => [only] };
}

/**
 * The grouping a view really uses: Team on a team page reads as None (E17, AC-32). A label group
 * `findLabelGroup` can't use (deleted, not visible to the person, or of a team outside the view)
 * goes back to Status, whatever other group has the same name (SPEC-020 §4.1, E12: the saved id
 * decides; the user's choice of 2026-12-01 for a group outside the view). The view-state resolver
 * normally does this first; a group that moved to the workspace keeps its id and resolves. A
 * sub-grouping equal to the grouping after this is None.
 */
function effectiveGrouping(grouping: ViewGrouping, ctx: Ctx): ViewGrouping {
  if (grouping === 'team') return ctx.lookups.teamView ? 'none' : 'team';
  if (typeof grouping === 'object') {
    return findLabelGroup(grouping.labelGroup, ctx) === undefined ? 'status' : grouping;
  }
  return grouping;
}

/**
 * The saved label group, or undefined when the view can't use it: ids compare without case
 * (PLAN-020 S1), and a group counts only if it is the workspace's or its team is in
 * `lookups.teams` (SPEC-020 §3.3, §4.1, E12; the user's choice of 2026-12-01, "Go back to Status").
 * This is the one place that decides it, so the grouping, the sub-grouping, the combined groups and
 * `sameCombinedGroups` always agree. The saved state itself is never changed: the grouping comes
 * back when the team joins the view.
 */
function findLabelGroup(id: string, ctx: Ctx): LookupLabel | undefined {
  const wanted = id.toLowerCase();
  return ctx.lookups.labels.find(
    (label) => label.isGroup && label.id.toLowerCase() === wanted && inView(ctx, label.teamId),
  );
}

/**
 * Two label groups the view combines into one set of columns are one choice, so a sub-grouping that
 * is one of them reads as None, whichever is the grouping (SPEC-020 §3.3 "except the current
 * grouping", §4.1 "a value equal to it reads as none"; a clarification, not a user decision). Both
 * directions are tried, so the answer doesn't depend on which one the person saved first. The same
 * on a team's own page, where the groups are the team's and the workspace's. Both groups come from
 * `findLabelGroup`, so each is in the view (the workspace's or a team of the view's); a group
 * outside the view never reaches this function, it is Status already.
 */
function sameCombinedGroups(a: ViewGrouping, b: ViewGrouping, ctx: Ctx): boolean {
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  const first = findLabelGroup(a.labelGroup, ctx);
  const second = findLabelGroup(b.labelGroup, ctx);
  if (first === undefined || second === undefined) return false;
  const holds = (set: readonly LookupLabel[], group: LookupLabel): boolean =>
    set.some((member) => member.id.toLowerCase() === group.id.toLowerCase());
  return holds(combinedGroups(ctx, first), second) || holds(combinedGroups(ctx, second), first);
}

function dimensionOf<I extends DisplayIssue>(grouping: ViewGrouping, ctx: Ctx): Dimension<I> {
  if (typeof grouping === 'object') {
    const group = findLabelGroup(grouping.labelGroup, ctx);
    return group === undefined ? noneDimension() : labelGroupDimension(ctx, group);
  }
  switch (grouping) {
    case 'none':
      return noneDimension();
    case 'status':
      return ctx.lookups.teamView ? statusDimension(ctx) : namedStatusDimension(ctx);
    case 'statusType':
      return statusTypeDimension(ctx);
    case 'assignee':
      return assigneeDimension(ctx);
    case 'priority':
      return priorityDimension();
    case 'label':
      return labelDimension(ctx);
    case 'team':
      return teamDimension(ctx);
    case 'project':
      return projectDimension(ctx);
    case 'cycle':
      return cycleDimension(ctx);
    case 'parent':
      return parentDimension(ctx);
  }
}

/** A path part: `%`, `/` and `#` are escaped, so two different paths never read the same. */
const pathPart = (key: string): string =>
  key.replace(/[%/#]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** The row key of an issue in a group: `path + '#' + issueId` (SPEC-020 §3.3, AC-26). */
export const rowKey = (path: string, issueId: string): string => `${path}#${issueId}`;

interface Node<I> {
  readonly def: GroupDef;
  readonly issues: I[];
  readonly children: Map<string, Node<I>> | null;
}

function nodeFor<I>(nodes: Map<string, Node<I>>, def: GroupDef, withChildren: boolean): Node<I> {
  let node = nodes.get(def.key);
  if (node === undefined) {
    node = { def, issues: [], children: withChildren ? new Map() : null };
    nodes.set(def.key, node);
  }
  return node;
}

function sumEstimates(issues: readonly { readonly estimate: number | null }[]): number {
  let sum = 0;
  for (const issue of issues) {
    if (issue.estimate !== null && Number.isFinite(issue.estimate)) sum += issue.estimate;
  }
  return sum;
}

function materialize<I extends DisplayIssue>(
  nodes: ReadonlyMap<string, Node<I>>,
  parentPath: string | null,
): DisplayGroup<I>[] {
  return [...nodes.values()]
    .sort((a, b) => compareDefs(a.def, b.def))
    .map((node) => {
      const part = pathPart(node.def.key);
      const path = parentPath === null ? part : `${parentPath}/${part}`;
      const subGroups = node.children === null ? null : materialize(node.children, path);
      return {
        key: node.def.key,
        path,
        name: node.def.name,
        ref: node.def.ref,
        count: node.issues.length,
        estimateSum: sumEstimates(node.issues),
        issues: node.issues,
        rows:
          subGroups === null
            ? node.issues.map((issue) => ({ key: rowKey(path, issue.id), issue }))
            : [],
        subGroups,
      };
    });
}

/**
 * The groups of a view (SPEC-020 §3.3, §4.2). `now` is epoch milliseconds and **must be a finite
 * number** for the completed window (§3.9), as in `completedWindowFilter`; any other value is not
 * supported, and is read as "no window" rather than silently hiding every closed issue. This
 * function never reads the clock. Show empty groups uses the switch of the view's layout.
 */
export function groupIssues<I extends DisplayIssue>(
  issues: readonly I[],
  state: GroupingState,
  lookups: GroupLookups,
  now: number,
): DisplayGroup<I>[] {
  const ctx: Ctx = {
    lookups,
    statusById: new Map(lookups.statuses.map((status) => [status.id, status])),
    labelById: new Map(lookups.labels.map((label) => [label.id, label])),
    userById: new Map(lookups.users.map((user) => [user.id, user])),
    teamById: new Map(lookups.teams.map((team) => [team.id, team])),
    projectById: new Map((lookups.projects ?? []).map((project) => [project.id, project])),
    cycleById: new Map((lookups.cycles ?? []).map((cycle) => [cycle.id, cycle])),
    parentById: new Map((lookups.parents ?? []).map((parent) => [parent.id, parent])),
  };
  const grouping = effectiveGrouping(state.grouping, ctx);
  const requestedSub = effectiveGrouping(state.subGrouping, ctx);
  const subGrouping =
    requestedSub === 'none' ||
    sameGrouping(requestedSub, grouping) ||
    sameCombinedGroups(grouping, requestedSub, ctx)
      ? 'none'
      : requestedSub;
  const top = dimensionOf<I>(grouping, ctx);
  const sub = subGrouping === 'none' ? null : dimensionOf<I>(subGrouping, ctx);

  const windowed = state.completedIssues !== 'all' && Number.isFinite(now);
  const kept: I[] = [];
  for (const issue of issues) {
    const status = ctx.statusById.get(issue.statusId);
    // The one rule for every grouping: M1 shows no issue whose status or team it can't look up.
    if (status === undefined || !ctx.teamById.has(issue.teamId)) continue;
    if (
      windowed &&
      !completedWindowIncludes(
        {
          statusCategory: status.category,
          completedAt: issue.completedAt,
          canceledAt: issue.canceledAt,
        },
        state.completedIssues,
        now,
      )
    ) {
      continue;
    }
    kept.push(issue);
  }
  kept.sort(compareIssues<I>(state.ordering, lookups));

  const nodes = new Map<string, Node<I>>();
  for (const issue of kept) {
    const subs = sub === null ? null : sub.place(issue);
    for (const def of top.place(issue)) {
      const node = nodeFor(nodes, def, sub !== null);
      node.issues.push(issue);
      if (subs !== null && node.children !== null) {
        for (const subDef of subs) nodeFor(node.children, subDef, false).issues.push(issue);
      }
    }
  }

  if (state.showEmptyGroups[state.layout]) {
    const everySub = sub === null ? null : sub.everything();
    for (const def of top.everything()) nodeFor(nodes, def, sub !== null);
    if (everySub !== null) {
      for (const node of nodes.values()) {
        if (node.children === null) continue;
        for (const subDef of everySub) nodeFor(node.children, subDef, false);
      }
    }
  }
  return materialize(nodes, null);
}
