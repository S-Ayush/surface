/**
 * `groupIssues`: the groups and sub-groups of a view (SPEC-020 §3.3, §3.9, §4.2). Pure: it reads
 * its arguments only, never the store, the clock (`now` is an argument) or the locale.
 *
 * - The issues are sorted once by the view's ordering, then dealt into groups in that order, so
 *   grouping is O(n log n) plus the output size, and no group sorts its own issues.
 * - An issue appears once per group its value selects (one row per label, so an issue with two
 *   labels has two rows), and **once** in any one group. Rows are keyed `(group path, issue id)`.
 * - An issue that a grouping can't place at all is left out: one whose status is unknown to the
 *   lookups under a Status or Status type (sub-)grouping (the rule of `statusGroups`), and one
 *   whose team is unknown under Team. Unknown assignees fall in No assignee and unknown label ids
 *   are skipped (`labelsOf`), so those issues are never lost.
 */
import { completedWindowIncludes } from './completed-window.js';
import { compareIssues, type ComparableIssue } from './issue-compare.js';
import { compareBytes, type GroupableStatus } from './issue-order.js';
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

/**
 * What `groupIssues` looks up. `teams` are the view's teams **already in the user's sidebar order**
 * (SPEC-021's `sidebarTeams`, so this slice doesn't need it); a view of one team is a team view.
 * `statuses` are those of the view's teams; Show empty groups lists the groups of `teams` only.
 */
export interface GroupLookups {
  readonly statuses: readonly LookupStatus[];
  readonly labels: readonly LookupLabel[];
  readonly users: readonly LookupUser[];
  readonly memberships: readonly { readonly teamId: string; readonly userId: string }[];
  readonly teams: readonly LookupTeam[];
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
  /** The label of lowest id among the merged same-name labels; null for No label. */
  | { readonly type: 'label'; readonly label: LookupLabel | null }
  | {
      readonly type: 'labelGroup';
      readonly group: LookupLabel;
      readonly label: LookupLabel | null;
    }
  | { readonly type: 'team'; readonly team: LookupTeam };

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
  /** Issues in the group (rows, when it has no sub-groups). */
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

interface GroupDef {
  readonly key: string;
  readonly name: string;
  ref: GroupRef;
  rank: number;
  pos: string;
  /** Lower-cased text for the case-insensitive orders; empty where the order has none. */
  fold: string;
}

function compareDefs(a: GroupDef, b: GroupDef): number {
  return (
    (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0) ||
    compareBytes(a.pos, b.pos) ||
    compareBytes(a.fold, b.fold) ||
    compareBytes(a.name, b.name) ||
    compareBytes(a.key, b.key)
  );
}

function compareStatuses(a: GroupableStatus, b: GroupableStatus): number {
  return (
    categoryRank(a.category) - categoryRank(b.category) ||
    compareBytes(a.position, b.position) ||
    compareBytes(a.id, b.id)
  );
}

/** One level of grouping: which groups an issue is in, and every group that could exist. */
interface Dimension<I> {
  /** False when the grouping can't place the issue at all (it is then left out). */
  accepts(issue: I): boolean;
  /** The groups the issue is in: each key once. */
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
  /** The view's teams; empty means "no team restriction" for the lists of empty groups. */
  readonly viewTeamIds: ReadonlySet<string>;
  readonly teamView: boolean;
}

const inView = (ctx: Ctx, teamId: string | null): boolean =>
  teamId === null || ctx.viewTeamIds.size === 0 || ctx.viewTeamIds.has(teamId);

function noValue(name: string, ref: GroupRef): GroupDef {
  return { key: NONE_KEY, name, ref, rank: NO_VALUE_RANK, pos: '', fold: '' };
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
  return {
    accepts: (issue) => ctx.statusById.has(issue.statusId),
    place(issue) {
      const status = ctx.statusById.get(issue.statusId);
      if (status === undefined) return [];
      return [
        get(idKey(status.id), () => ({
          key: idKey(status.id),
          name: status.name,
          ref: { type: 'status', status },
          rank: categoryRank(status.category),
          pos: status.position,
          fold: '',
        })),
      ];
    },
    everything() {
      return listedStatuses(ctx).map(
        (status) =>
          defs.get(idKey(status.id)) ?? {
            key: idKey(status.id),
            name: status.name,
            ref: { type: 'status', status },
            rank: categoryRank(status.category),
            pos: status.position,
            fold: '',
          },
      );
    },
  };
}

/** My issues' groups: one per status name and category, headed by the lowest position (§3.3). */
function namedStatusDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const define = (status: LookupStatus, key: string): GroupDef => ({
    key,
    name: status.name,
    ref: { type: 'namedStatus', status },
    rank: categoryRank(status.category),
    pos: status.position,
    fold: status.name,
  });
  return {
    accepts: (issue) => ctx.statusById.has(issue.statusId),
    place(issue) {
      const status = ctx.statusById.get(issue.statusId);
      if (status === undefined) return [];
      const key = namedStatusKey(status.category, status.name);
      const def = get(key, () => define(status, key));
      // Among the statuses of its issues, like `namedStatusGroups`, so the order doesn't move when
      // a status that no issue uses is added or Show empty groups is switched.
      if (def.ref.type === 'namedStatus' && compareStatuses(status, def.ref.status) < 0) {
        def.ref = { type: 'namedStatus', status };
        def.pos = status.position;
      }
      return [def];
    },
    everything() {
      const empty = new Map<string, GroupDef>();
      for (const status of listedStatuses(ctx)) {
        const key = namedStatusKey(status.category, status.name);
        const placed = defs.get(key);
        if (placed !== undefined) {
          empty.set(key, placed);
          continue;
        }
        const def = empty.get(key);
        if (def === undefined) empty.set(key, define(status, key));
        else if (def.ref.type === 'namedStatus' && compareStatuses(status, def.ref.status) < 0) {
          def.ref = { type: 'namedStatus', status };
          def.pos = status.position;
        }
      }
      return [...empty.values()];
    },
  };
}

function statusTypeDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const define = (category: StatusCategory): GroupDef => ({
    key: valueKey(category),
    name: CATEGORY_NAMES[category],
    ref: { type: 'statusType', category },
    rank: categoryRank(category),
    pos: '',
    fold: '',
  });
  return {
    accepts: (issue) => ctx.statusById.has(issue.statusId),
    place(issue) {
      const status = ctx.statusById.get(issue.statusId);
      if (status === undefined) return [];
      return [get(valueKey(status.category), () => define(status.category))];
    },
    everything: () =>
      STATUS_TYPE_CATEGORIES.map((category) => defs.get(valueKey(category)) ?? define(category)),
  };
}

function assigneeDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const none = noValue('No assignee', { type: 'assignee', user: null });
  defs.set(NONE_KEY, none);
  const define = (user: LookupUser): GroupDef => ({
    key: idKey(user.id),
    name: user.displayName,
    ref: { type: 'assignee', user },
    rank: 0,
    pos: '',
    fold: user.displayName.toLowerCase(),
  });
  return {
    accepts: () => true,
    place(issue) {
      // An assignee the lookups lack (deleted, or not visible) reads as no assignee.
      const user = issue.assigneeId === null ? undefined : ctx.userById.get(issue.assigneeId);
      return [user === undefined ? none : get(idKey(user.id), () => define(user))];
    },
    everything() {
      // A team view: the team's members; several teams: every active user (§3.9).
      const members = ctx.teamView
        ? new Set(
            ctx.lookups.memberships
              .filter((membership) => ctx.viewTeamIds.has(membership.teamId))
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
  const none = noValue('No priority', { type: 'priority', priority: 0 });
  // Priority 0 is the No-value group, but it sorts as Linear's list does: after Low (D3).
  none.rank = 5;
  defs.set(NONE_KEY, none);
  const define = (priority: number, name: string): GroupDef => ({
    key: valueKey(priority),
    name,
    ref: { type: 'priority', priority },
    rank: priority,
    pos: '',
    fold: '',
  });
  const valid = PRIORITIES.filter((entry) => entry.value >= 1);
  return {
    accepts: () => true,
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

/** The lower of two labels by id: the one a merged group's chip shows. */
const lowerLabel = (a: LookupLabel, b: LookupLabel): LookupLabel =>
  compareBytes(b.id, a.id) < 0 ? b : a;

function labelDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const { defs, get } = registry();
  const none = noValue('No label', { type: 'label', label: null });
  defs.set(NONE_KEY, none);
  const define = (label: LookupLabel): GroupDef => ({
    key: labelNameKey(label.name),
    name: label.name,
    ref: { type: 'label', label },
    rank: 0,
    pos: '',
    fold: label.name.toLowerCase(),
  });
  const note = (label: LookupLabel): GroupDef => {
    const def = get(labelNameKey(label.name), () => define(label));
    if (def.ref.type === 'label' && def.ref.label !== null) {
      def.ref = { type: 'label', label: lowerLabel(def.ref.label, label) };
    }
    return def;
  };
  return {
    accepts: () => true,
    place(issue) {
      const placed: GroupDef[] = [];
      for (const id of issue.labelIds) {
        const label = ctx.labelById.get(id);
        if (label === undefined) continue; // deleted, or not visible: skipped like `labelsOf`
        const def = note(label);
        if (!placed.includes(def)) placed.push(def);
      }
      return placed.length === 0 ? [none] : placed;
    },
    everything() {
      const result = new Map<string, GroupDef>([[NONE_KEY, none]]);
      for (const label of ctx.lookups.labels) {
        if (label.isGroup || label.archivedAt !== null || !inView(ctx, label.teamId)) continue;
        const key = labelNameKey(label.name);
        if (!result.has(key)) result.set(key, note(label));
      }
      return [...result.values()];
    },
  };
}

/** The labels of `group`, merged by name: a merged name's key is `label:<name>`, else the id. */
function labelGroupDimension<I extends DisplayIssue>(ctx: Ctx, group: LookupLabel): Dimension<I> {
  const groupId = group.id.toLowerCase();
  const byName = new Map<string, LookupLabel[]>();
  const childIds = new Map<string, LookupLabel>();
  for (const label of ctx.lookups.labels) {
    if (label.parentId === null || label.parentId.toLowerCase() !== groupId) continue;
    childIds.set(label.id, label);
    const same = byName.get(label.name);
    if (same === undefined) byName.set(label.name, [label]);
    else same.push(label);
  }
  const defs = new Map<string, GroupDef>();
  const none = noValue(`No ${group.name}`, { type: 'labelGroup', group, label: null });
  defs.set(NONE_KEY, none);
  const defOf = (label: LookupLabel): GroupDef => {
    const same = byName.get(label.name) ?? [label];
    const key = same.length > 1 ? labelNameKey(label.name) : idKey(label.id);
    let def = defs.get(key);
    if (def === undefined) {
      def = {
        key,
        name: label.name,
        ref: { type: 'labelGroup', group, label: same.reduce(lowerLabel) },
        rank: 0,
        pos: '',
        fold: label.name.toLowerCase(),
      };
      defs.set(key, def);
    }
    return def;
  };
  return {
    accepts: () => true,
    place(issue) {
      const placed: GroupDef[] = [];
      for (const id of issue.labelIds) {
        const label = childIds.get(id);
        if (label === undefined) continue;
        const def = defOf(label);
        if (!placed.includes(def)) placed.push(def);
      }
      if (placed.length === 0) return [none];
      // An exclusive group puts an issue in at most one group (INV-07); one that carries two
      // anyway (SPEC-010 D20) shows under the first in group order.
      if (group.exclusive && placed.length > 1) return [placed.sort(compareDefs)[0] ?? none];
      return placed;
    },
    everything() {
      const result: GroupDef[] = [none];
      for (const same of byName.values()) {
        if (same.every((label) => label.archivedAt !== null)) continue;
        const first = same[0];
        if (first !== undefined) result.push(defOf(first));
      }
      return result;
    },
  };
}

function teamDimension<I extends DisplayIssue>(ctx: Ctx): Dimension<I> {
  const defs = new Map<string, GroupDef>();
  const defOf = (team: LookupTeam, index: number): GroupDef => {
    let def = defs.get(idKey(team.id));
    if (def === undefined) {
      def = {
        key: idKey(team.id),
        name: team.name,
        ref: { type: 'team', team },
        rank: index,
        pos: '',
        fold: '',
      };
      defs.set(def.key, def);
    }
    return def;
  };
  const indexOf = new Map(ctx.lookups.teams.map((team, index) => [team.id, index]));
  return {
    accepts: (issue) => ctx.teamById.has(issue.teamId),
    place(issue) {
      const team = ctx.teamById.get(issue.teamId);
      return team === undefined ? [] : [defOf(team, indexOf.get(team.id) ?? 0)];
    },
    everything: () => ctx.lookups.teams.map((team, index) => defOf(team, index)),
  };
}

function noneDimension<I extends DisplayIssue>(): Dimension<I> {
  const only = noValue('', { type: 'none' });
  return { accepts: () => true, place: () => [only], everything: () => [only] };
}

/**
 * The grouping a view really uses: Team on a view of at most one team reads as None (E17, AC-32),
 * and so does a label group the lookups don't hold (the view-state resolver normally replaces it
 * with Status first, E12; this keeps every issue if it didn't).
 */
function effectiveGrouping(grouping: ViewGrouping, ctx: Ctx): ViewGrouping {
  if (grouping === 'team') return ctx.lookups.teams.length > 1 ? 'team' : 'none';
  if (typeof grouping === 'object') {
    const id = grouping.labelGroup.toLowerCase();
    const found = ctx.lookups.labels.some(
      (label) => label.isGroup && label.id.toLowerCase() === id,
    );
    return found ? grouping : 'none';
  }
  return grouping;
}

function dimensionOf<I extends DisplayIssue>(grouping: ViewGrouping, ctx: Ctx): Dimension<I> {
  if (typeof grouping === 'object') {
    const id = grouping.labelGroup.toLowerCase();
    const group = ctx.lookups.labels.find(
      (label) => label.isGroup && label.id.toLowerCase() === id,
    );
    return group === undefined ? noneDimension() : labelGroupDimension(ctx, group);
  }
  switch (grouping) {
    case 'none':
      return noneDimension();
    case 'status':
      return ctx.teamView ? statusDimension(ctx) : namedStatusDimension(ctx);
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
 * The groups of a view (SPEC-020 §3.3, §4.2). `now` is epoch milliseconds, a finite time, for the
 * completed window (§3.9); this function never reads the clock. Show empty groups uses the
 * switch of the view's layout.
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
    viewTeamIds: new Set(lookups.teams.map((team) => team.id)),
    teamView: lookups.teams.length === 1,
  };
  const grouping = effectiveGrouping(state.grouping, ctx);
  const requestedSub = effectiveGrouping(state.subGrouping, ctx);
  const subGrouping =
    requestedSub === 'none' || sameGrouping(requestedSub, grouping) ? 'none' : requestedSub;
  const top = dimensionOf<I>(grouping, ctx);
  const sub = subGrouping === 'none' ? null : dimensionOf<I>(subGrouping, ctx);

  const windowed = state.completedIssues !== 'all';
  const kept = issues.filter((issue) => {
    if (!top.accepts(issue) || (sub !== null && !sub.accepts(issue))) return false;
    if (!windowed) return true;
    return completedWindowIncludes(
      {
        statusCategory: ctx.statusById.get(issue.statusId)?.category,
        completedAt: issue.completedAt,
        canceledAt: issue.canceledAt,
      },
      state.completedIssues,
      now,
    );
  });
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
