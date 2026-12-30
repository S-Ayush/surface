// The issue list as data (SPEC-012 §3.3, §3.9): which issues a list holds, how they group, and
// what each row and group header shows. Pure functions over plain rows, so the team list, My issues
// and PLAN-015 S4's archive pages share one model. `useIssueRows` feeds it from the replica.
import {
  CLOSED_CATEGORIES,
  COLOR_HUES,
  formatDueDate,
  formatEstimate,
  isPriority,
  isValidEstimate,
  issueIdentifier,
  labelsOf,
  namedStatusGroups,
  startsCollapsed,
  statusGroups,
  type ColorHue,
  type EstimateConfig,
  type GroupableIssue,
  type GroupableStatus,
  type IssueGroup,
  type Priority,
  type StatusCategory,
  namedStatusKey,
} from '@surface/domain';
import { forListVariant, type ListVariant } from './lifecycle-filter.js';

/**
 * `active` reads the replica. `archived` and `deleted` take their rows from PLAN-015 S4's server
 * data source (`features/archive/archive-source.ts`; the replica holds neither, SPEC-011 §5.7);
 * they show the archive day and the deletion day.
 */
export type { ListVariant };

/** Whose issues the list holds. */
export type ListScope =
  | { readonly kind: 'team'; readonly teamId: string }
  /** A workspace or personal view: the issues of the teams it shows (SPEC-021 §5.4). */
  | { readonly kind: 'teams'; readonly teamIds: readonly string[] }
  | { readonly kind: 'assigned'; readonly userId: string }
  | { readonly kind: 'created'; readonly userId: string }
  /** SPEC-040 §7: the issues the user follows, worked out by the caller. */
  | { readonly kind: 'subscribed'; readonly ids: ReadonlySet<string> };

/** The planning fields a row shows by name (SPEC-020 §3.8); a caller that has none leaves them out. */
export interface PlanningIssueFields {
  readonly projectId?: string | null;
  readonly cycleId?: string | null;
  readonly projectMilestoneId?: string | null;
}

/** What the list reads of an issue. */
export interface ListIssue extends GroupableIssue, PlanningIssueFields {
  readonly teamId: string;
  readonly title: string;
  readonly assigneeId: string | null;
  readonly creatorId: string;
  readonly labelIds: readonly string[];
  readonly estimate: number | null;
  readonly dueDate: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly createdAt: string;
}

export interface ListStatus extends GroupableStatus {
  readonly color: ColorHue;
}

export interface ListTeam {
  readonly key: string;
  readonly estimate: EstimateConfig;
}

export interface ListLookups {
  readonly statuses: readonly ListStatus[];
  readonly teams: ReadonlyMap<string, ListTeam>;
  readonly labels: ReadonlyMap<string, { readonly name: string; readonly color: ColorHue }>;
  readonly users: ReadonlyMap<string, { readonly name: string; readonly avatarUrl?: string }>;
  /** `YYYY-MM-DD` in the viewer's zone: overdue, and the year of a short date. */
  readonly today: string;
  /**
   * The names the Project, Cycle and Milestone properties show, by id. A deleted project is left
   * out, so it reads as none (SPEC-033 §4). Absent where a caller has no planning data.
   */
  /**
   * Why an issue shows the blocked icon: its tooltip, "Blocked by ENG-4 Fix the loop", by issue
   * id. Only blocked issues are in it (SPEC-030 §4.2).
   */
  readonly blocked?: ReadonlyMap<string, string>;
  /** Sub-issue progress by parent id, over the children the replica holds (SPEC-030 §5.3). */
  readonly subIssues?: ReadonlyMap<string, { readonly done: number; readonly total: number }>;
  readonly planning?: {
    readonly projects: ReadonlyMap<string, string>;
    readonly cycles: ReadonlyMap<string, string>;
    readonly milestones: ReadonlyMap<string, string>;
  };
}

export interface ListRow {
  readonly issueId: string;
  readonly teamId: string;
  /** `ENG-42`, or `ENG-…` while the number is pending. */
  readonly identifier: string;
  readonly pending: boolean;
  readonly title: string;
  readonly priority: Priority;
  readonly status: {
    readonly name: string;
    readonly category: StatusCategory;
    readonly color: ColorHue;
  };
  readonly labels: readonly {
    readonly id: string;
    readonly name: string;
    readonly color: ColorHue;
  }[];
  /** Undefined while the team doesn't use estimates (the column is hidden); null when empty. */
  readonly estimate: { readonly label: string; readonly offScale: boolean } | null | undefined;
  readonly dueDate: { readonly label: string; readonly overdue: boolean } | null;
  /** Names, only when the issue has one the viewer can read. */
  readonly project?: string;
  readonly cycle?: string;
  readonly milestone?: string;
  /** Set while an open issue blocks this one: the icon's text. */
  readonly blocked?: string;
  /** Set on a parent with visible sub-issues. */
  readonly subIssues?: { readonly done: number; readonly total: number };
  readonly assignee: { readonly name: string; readonly avatarUrl?: string } | null;
  /** The created day; the archive day on the archived variant, the deletion day on the deleted. */
  readonly createdLabel: string;
  /** The updated day, and the full time for its tooltip (SPEC-020 §3.8). */
  readonly updated?: { readonly label: string; readonly title: string };
}

/** What the composer needs from a group's `+` (PLAN-012 S5): the status to start with. */
export interface AddTarget {
  /** The team list's team; null in My issues (the composer picks the context team). */
  readonly teamId: string | null;
  /** The group's status on a team list; My issues matches by name and category. */
  readonly statusId: string;
  readonly statusName: string;
  readonly assignToMe: boolean;
  /** A board column or lane's own value (SPEC-020 §3.5). */
  readonly preset?: {
    readonly priority?: number;
    readonly assigneeId?: string;
    readonly labelIds?: string[];
    readonly projectId?: string;
    readonly cycleId?: string;
  };
}

export interface ListGroup {
  /** The status id (team list) or `category:name` (My issues): the key of the collapse state. */
  readonly key: string;
  readonly name: string;
  readonly category: StatusCategory;
  readonly color: ColorHue;
  readonly add: AddTarget;
  readonly rows: readonly ListRow[];
  // The rest is set only for a view state other than the default (PLAN-020 S14).
  /** Focus ids of `rows`, by index: an issue with two labels has two rows. */
  readonly rowKeys?: readonly string[];
  /** The issues in the group, when its rows are in `subGroups`. */
  readonly count?: number;
  /** The group's estimate total, shown in place of the count (SPEC-020 §3.3). */
  readonly estimateSum?: number;
  readonly subGroups?: readonly ListGroup[];
  readonly startsCollapsed?: boolean;
  /** Not a status group: no status icon. */
  readonly plain?: true;
  readonly noAdd?: true;
  /** The domain group key a drop on this group moves to (SPEC-020 §3.6). */
  readonly dropKey?: string;
}

/** One line of the flattened list: what `VirtualList` indexes. */
export type ListItem =
  | {
      readonly kind: 'header';
      readonly id: string;
      readonly group: ListGroup;
      /** 2 for a sub-group. */
      readonly level?: 2;
    }
  | { readonly kind: 'row'; readonly id: string; readonly row: ListRow };

/** The focus id of a group header (issue ids are uuids, so the two never collide). */
export const headerId = (groupKey: string) => `group:${groupKey}`;

/** The issues `scope` and `variant` select, before grouping. */
export function selectIssues<I extends ListIssue>(
  scope: ListScope,
  variant: ListVariant,
  issues: readonly I[],
  statuses: readonly GroupableStatus[],
  /**
   * Whether Triage issues stay (SPEC-042 §4.6): true when the page's filters name Triage. Left
   * out, only Created shows them. The archive and Recently deleted always do.
   */
  showTriage: boolean = scope.kind === 'created',
): I[] {
  const category = new Map(statuses.map((status) => [status.id, status.category]));
  // Every list view filters by lifecycle (SPEC-015 §5.2), so no view forgets.
  return forListVariant(issues, variant).filter((issue) => {
    if (!showTriage && variant === 'active' && category.get(issue.statusId) === 'triage')
      return false;
    switch (scope.kind) {
      case 'team':
        return issue.teamId === scope.teamId;
      case 'teams':
        return scope.teamIds.includes(issue.teamId);
      case 'assigned': {
        // Assigned holds open issues only (§3.9 item 2).
        const status = category.get(issue.statusId);
        return (
          issue.assigneeId === scope.userId &&
          status !== undefined &&
          !CLOSED_CATEGORIES.has(status)
        );
      }
      case 'created':
        return issue.creatorId === scope.userId;
      case 'subscribed':
        return scope.ids.has(issue.id);
    }
  });
}

const MONTH_DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

/** "Nov 6", with the year when it isn't this year (D2). `iso` is an instant; the day is local. */
export function formatCreated(iso: string, today: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const label = MONTH_DAY.format(date);
  return date.getFullYear() === Number(today.slice(0, 4))
    ? label
    : `${label}, ${String(date.getFullYear())}`;
}

/** The day a row shows (SPEC-015 §3.3): the archive day, the deletion day, else the created day. */
function dateShown(
  issue: Pick<ListIssue, 'createdAt' | 'archivedAt' | 'deletedAt'>,
  variant: ListVariant,
): string {
  if (variant === 'deleted') return issue.deletedAt ?? issue.createdAt;
  if (variant === 'archived') return issue.archivedAt ?? issue.createdAt;
  return issue.createdAt;
}

export function toRow(
  issue: ListIssue,
  variant: ListVariant,
  lookups: ListLookups,
  statusById: ReadonlyMap<string, ListStatus>,
): ListRow | undefined {
  const team = lookups.teams.get(issue.teamId);
  const status = statusById.get(issue.statusId);
  if (team === undefined || status === undefined) return undefined;
  const assignee = issue.assigneeId === null ? undefined : lookups.users.get(issue.assigneeId);
  const estimateOn = team.estimate.scale !== 'off';
  let estimate: ListRow['estimate'];
  if (issue.estimate === null) estimate = estimateOn ? null : undefined;
  else if (estimateOn) {
    estimate = {
      label: formatEstimate(team.estimate, issue.estimate),
      offScale: !isValidEstimate(team.estimate, issue.estimate),
    };
  } else {
    // A value left from an earlier scale stays visible, as its number (SPEC-010 E5).
    estimate = { label: String(issue.estimate), offScale: true };
  }
  const blockedText = lookups.blocked?.get(issue.id);
  const subIssues = lookups.subIssues?.get(issue.id);
  const planning = lookups.planning;
  const project = nameOf(planning?.projects, issue.projectId);
  const cycle = nameOf(planning?.cycles, issue.cycleId);
  // A milestone belongs to its project, so it is no use without one (INV-12).
  const milestone =
    project === undefined ? undefined : nameOf(planning?.milestones, issue.projectMilestoneId);
  return {
    issueId: issue.id,
    teamId: issue.teamId,
    identifier: issue.number === null ? `${team.key}-…` : issueIdentifier(team.key, issue.number),
    pending: issue.number === null,
    title: issue.title,
    priority: isPriority(issue.priority) ? issue.priority : 0,
    status: { name: status.name, category: status.category, color: status.color },
    // A label deleted while its deltas are on the way is skipped (SPEC-010 §5).
    labels: labelsOf(issue, (id) => {
      const label = lookups.labels.get(id);
      return label === undefined ? undefined : { id, ...label };
    }),
    estimate,
    dueDate:
      issue.dueDate === null
        ? null
        : {
            label: formatDueDate(issue.dueDate, lookups.today),
            overdue: issue.dueDate < lookups.today && !CLOSED_CATEGORIES.has(status.category),
          },
    ...(project === undefined ? {} : { project }),
    ...(cycle === undefined ? {} : { cycle }),
    ...(milestone === undefined ? {} : { milestone }),
    ...(blockedText === undefined ? {} : { blocked: blockedText }),
    ...(subIssues === undefined ? {} : { subIssues }),
    assignee: assignee ?? null,
    createdLabel: formatCreated(dateShown(issue, variant), lookups.today),
    updated: {
      label: formatCreated(issue.updatedAt, lookups.today),
      title: `Updated ${new Date(issue.updatedAt).toLocaleString('en-US')}`,
    },
  };
}

/** At most this many blockers are named in the icon's text; the rest are counted. */
const BLOCKERS_NAMED = 3;

/**
 * The text of the blocked icon (SPEC-030 §4.2). The blockers are the open ones the replica holds
 * an issue for, `unknown` counts those it doesn't (a client needs no blocker row to know it is
 * blocked).
 */
export function blockedText(
  blockers: readonly { readonly identifier: string; readonly title: string }[],
  unknown: number,
): string {
  const named = blockers.slice(0, BLOCKERS_NAMED).map((b) => `${b.identifier} ${b.title}`);
  const more = blockers.length - named.length + unknown;
  if (named.length === 0) return 'Blocked';
  return `Blocked by ${named.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
}

function nameOf(
  names: ReadonlyMap<string, string> | undefined,
  id: string | null | undefined,
): string | undefined {
  return id === null || id === undefined ? undefined : names?.get(id);
}

/**
 * The list's groups: by status in workflow order on a team list, by status name and category in
 * My issues (statuses belong to teams). Empty groups are left out; rows are in the fixed order of
 * D17 (`issue-order.ts`).
 */
export function buildGroups(
  scope: ListScope,
  variant: ListVariant,
  issues: readonly ListIssue[],
  lookups: ListLookups,
  showTriage?: boolean,
): ListGroup[] {
  const statusById = new Map(lookups.statuses.map((status) => [status.id, status]));
  const selected = selectIssues(scope, variant, issues, lookups.statuses, showTriage);
  const grouped: IssueGroup<ListIssue>[] =
    scope.kind === 'team'
      ? statusGroups(lookups.statuses, selected)
      : namedStatusGroups(lookups.statuses, selected);
  return grouped.flatMap((group): ListGroup[] => {
    const rows = group.issues.flatMap((issue) => toRow(issue, variant, lookups, statusById) ?? []);
    if (rows.length === 0) return [];
    const color = statusById.get(group.status.id)?.color ?? 'gray';
    return [
      {
        key: group.key,
        name: group.name,
        dropKey:
          scope.kind === 'team'
            ? `id:${group.status.id}`
            : namedStatusKey(group.category, group.name),
        category: group.category,
        color,
        add: {
          teamId: scope.kind === 'team' ? scope.teamId : null,
          statusId: group.status.id,
          statusName: group.name,
          assignToMe: scope.kind === 'assigned',
        },
        rows,
      },
    ];
  });
}

/** Per-group collapse choices: a group the user never toggled follows its category (D16). */
export type CollapseState = Readonly<Record<string, boolean>>;

export function isCollapsed(state: CollapseState, group: ListGroup): boolean {
  return state[group.key] ?? group.startsCollapsed ?? startsCollapsed(group.category);
}

/** The groups as the lines the virtual list shows: a header, then its rows unless collapsed. */
export function flattenGroups(
  groups: readonly ListGroup[],
  state: CollapseState,
  /** False for a flat list (the archive page): rows only, none collapsed. */
  headers = true,
): ListItem[] {
  const items: ListItem[] = [];
  const add = (group: ListGroup, level?: 2) => {
    if (headers) {
      items.push({
        kind: 'header',
        id: headerId(group.key),
        group,
        ...(level === undefined ? {} : { level }),
      });
      if (isCollapsed(state, group)) return;
    }
    group.rows.forEach((row, index) => {
      items.push({ kind: 'row', id: group.rowKeys?.[index] ?? row.issueId, row });
    });
    for (const sub of group.subGroups ?? []) add(sub, 2);
  };
  for (const group of groups) add(group);
  return items;
}

/** Every group, each followed by its sub-groups. */
export function allGroups(groups: readonly ListGroup[]): ListGroup[] {
  return groups.flatMap((group) => [group, ...allGroups(group.subGroups ?? [])]);
}

/** Issue ids in list order, collapsed groups included: the source list the issue page steps through. */
export function orderedIssueIds(groups: readonly ListGroup[]): string[] {
  // Once each: an issue in two label groups is one stop when the issue page steps through.
  return [...new Set(allGroups(groups).flatMap((group) => group.rows.map((row) => row.issueId)))];
}

/**
 * The issues a list holds, each once: with sub-grouping a group's rows are in its sub-groups, and
 * with label grouping one issue has a row per label (SPEC-020 §3.3).
 */
export function issueCount(groups: readonly ListGroup[]): number {
  return orderedIssueIds(groups).length;
}

// ---- The archive page (SPEC-015 §3.3; PLAN-015 S4) ----

/** An issue as `issue.list` and `issue.listDeleted` answer it: what an archive row reads. */
export interface ArchivedIssue {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly status: {
    readonly id: string;
    readonly name: string;
    readonly category: StatusCategory;
  };
  readonly priority: number;
  readonly assignee: { readonly id: string; readonly name: string } | null;
  readonly labels: readonly {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  }[];
  readonly estimate: number | null;
  readonly dueDate: string | null;
  readonly createdAt: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
}

const isHue = (value: string): value is ColorHue => COLOR_HUES.some((hue) => hue === value);

function archiveEstimate(team: ListTeam | undefined, estimate: number | null): ListRow['estimate'] {
  const estimateOn = team !== undefined && team.estimate.scale !== 'off';
  if (estimate === null) return estimateOn ? null : undefined;
  if (team === undefined || !estimateOn) return { label: String(estimate), offScale: true };
  return {
    label: formatEstimate(team.estimate, estimate),
    offScale: !isValidEstimate(team.estimate, estimate),
  };
}

/**
 * The archive page's rows (SPEC-015 §3.3): one flat group in the server's order (newest archived
 * or deleted first), normal issue rows whose date column shows the archive or deletion day. Rows
 * come from the server; status colours, estimate scales and avatars come from the replica when it
 * holds them. A row that doesn't belong in `variant` (it changed since it was read) is left out.
 */
export function archiveGroups(
  variant: Exclude<ListVariant, 'active'>,
  teamId: string,
  issues: readonly ArchivedIssue[],
  lookups: ListLookups,
  now: Date = new Date(),
): ListGroup[] {
  const team = lookups.teams.get(teamId);
  const statusById = new Map(lookups.statuses.map((status) => [status.id, status]));
  const rows = forListVariant(issues, variant, now).map((issue): ListRow => {
    const user = issue.assignee === null ? undefined : lookups.users.get(issue.assignee.id);
    return {
      issueId: issue.id,
      teamId,
      identifier: issue.identifier,
      pending: false,
      title: issue.title,
      priority: isPriority(issue.priority) ? issue.priority : 0,
      status: {
        name: issue.status.name,
        category: issue.status.category,
        color: statusById.get(issue.status.id)?.color ?? 'gray',
      },
      labels: issue.labels.map((label) => ({
        id: label.id,
        name: label.name,
        color: isHue(label.color) ? label.color : 'gray',
      })),
      estimate: archiveEstimate(team, issue.estimate),
      // Out of the live lists, nothing is overdue any more.
      dueDate:
        issue.dueDate === null
          ? null
          : { label: formatDueDate(issue.dueDate, lookups.today), overdue: false },
      assignee: issue.assignee === null ? null : (user ?? { name: issue.assignee.name }),
      createdLabel: formatCreated(dateShown(issue, variant), lookups.today),
    };
  });
  if (rows.length === 0) return [];
  return [
    {
      key: variant,
      name: variant === 'archived' ? 'Archived issues' : 'Recently deleted issues',
      category: 'completed',
      color: 'gray',
      add: { teamId, statusId: '', statusName: '', assignToMe: false },
      rows,
    },
  ];
}
