/**
 * What a drop into another group changes (SPEC-020 §3.6, AC-8; PLAN-020 S4). Pure: drag,
 * `Alt+←`/`→` and a selection move all ask here, once per issue with that issue's own source key.
 * The answer is the fields of `issue.update`, or the toast text of a refused drop. It is a client
 * check before sending; the server refuses on its own rules (E9).
 */
import { cycleAcceptsIssues } from './cycle-rules.js';
import type { DisplayIssue, GroupLookups, GroupingState, LookupLabel } from './issue-groups.js';
import { isStatusCategory, type StatusCategory } from './status-category.js';
import { parseGroupKey, type ParsedGroupKey } from './view-state-keys.js';

export type DropIssue = Pick<
  DisplayIssue,
  'teamId' | 'statusId' | 'assigneeId' | 'priority' | 'labelIds'
> & {
  /** As shown to people, like `DES-12`. */
  readonly identifier: string;
};

export interface DropLookups extends GroupLookups {
  /** The teams only their members can see: an assignee must be able to see the issue. */
  readonly privateTeamIds: ReadonlySet<string>;
}

export interface DropInput {
  readonly status?: string;
  readonly assignee?: string | null;
  readonly priority?: number;
  readonly addLabels?: readonly string[];
  readonly removeLabels?: readonly string[];
  /** M3: a drop on a Project or Cycle column (null: the No project / No cycle column). */
  readonly project?: string | null;
  readonly cycle?: string | null;
}

export type DropResult =
  | { readonly ok: true; readonly input: DropInput }
  | { readonly ok: false; readonly message: string };

type Grouping = GroupingState['grouping'];

const CATEGORY_NAMES: Record<StatusCategory, string> = {
  triage: 'Triage',
  backlog: 'Backlog',
  unstarted: 'Unstarted',
  started: 'Started',
  completed: 'Completed',
  canceled: 'Canceled',
  duplicate: 'Duplicate',
};

const GONE = "That group isn't available any more. Reload and try again.";
const NO_TEAM_MOVES = 'Moving issues between teams arrives with M3.';

const done = (input: DropInput): DropResult => ({ ok: true, input });
const refuse = (message: string): DropResult => ({ ok: false, message });

const teamKey = (issue: DropIssue, lookups: DropLookups): string =>
  lookups.teams.find((team) => team.id === issue.teamId)?.key ?? 'This team';

export function dropPatch(
  issue: DropIssue,
  grouping: Grouping,
  fromKey: string,
  toKey: string,
  lookups: DropLookups,
): DropResult {
  if (fromKey === toKey || grouping === 'none') return done({});
  if (grouping === 'team') return refuse(NO_TEAM_MOVES);
  const to = parseGroupKey(toKey);
  if (to.kind === 'unreadable') return refuse(GONE);
  if (typeof grouping === 'object') {
    return labelGroupDrop(issue, grouping.labelGroup, parseGroupKey(fromKey), to, lookups);
  }
  switch (grouping) {
    case 'status':
      return statusDrop(issue, to, lookups);
    case 'statusType':
      return statusTypeDrop(issue, to, lookups);
    case 'assignee':
      return assigneeDrop(issue, to, lookups);
    case 'priority':
      return priorityDrop(to);
    case 'label':
      return labelDrop(issue, parseGroupKey(fromKey), to, lookups);
    case 'project':
      return projectDrop(to, lookups);
    case 'cycle':
      return cycleDrop(issue, to, lookups);
    case 'parent':
      // A parent can make a loop or be too deep (INV-09), which only the server checks in full;
      // the keys and the issue page set one with those checks.
      return refuse(
        'To change a parent, use "Set parent…" in the command menu or on the issue page.',
      );
  }
}

function projectDrop(to: ParsedGroupKey, lookups: DropLookups): DropResult {
  if (to.kind === 'none') return done({ project: null });
  if (to.kind !== 'id') return refuse(GONE);
  const project = (lookups.projects ?? []).find((candidate) => candidate.id === to.id);
  return project === undefined ? refuse(GONE) : done({ project: project.id });
}

/** A cycle takes the issues of its own team, and only while it is upcoming or active (E-4). */
function cycleDrop(issue: DropIssue, to: ParsedGroupKey, lookups: DropLookups): DropResult {
  if (to.kind === 'none') return done({ cycle: null });
  if (to.kind !== 'id') return refuse(GONE);
  const cycle = (lookups.cycles ?? []).find((candidate) => candidate.id === to.id);
  if (cycle === undefined) return refuse(GONE);
  if (cycle.teamId !== issue.teamId) {
    return refuse(`${cycle.name} belongs to another team, so ${issue.identifier} can't join it.`);
  }
  if (!cycleAcceptsIssues(cycle.state)) {
    return refuse(
      `${cycle.name} has ended and takes no new issues. Pick a current or upcoming cycle.`,
    );
  }
  return done({ cycle: cycle.id });
}

function statusDrop(issue: DropIssue, to: ParsedGroupKey, lookups: DropLookups): DropResult {
  const own = lookups.statuses.filter((status) => status.teamId === issue.teamId);
  if (to.kind === 'id') {
    const status = own.find((candidate) => candidate.id === to.id);
    return status === undefined ? refuse(GONE) : done({ status: status.id });
  }
  if (to.kind === 'status') {
    const status = own.find(
      (candidate) => candidate.category === to.category && candidate.name === to.name,
    );
    if (status !== undefined) return done({ status: status.id });
    const other = own.find((candidate) => candidate.name === to.name);
    return refuse(
      other === undefined
        ? `${teamKey(issue, lookups)} has no status named ${to.name}.`
        : `In ${teamKey(issue, lookups)}, ${to.name} is under ${CATEGORY_NAMES[other.category]}, not ${CATEGORY_NAMES[to.category]}. Set its status with S instead.`,
    );
  }
  return refuse(GONE);
}

function statusTypeDrop(issue: DropIssue, to: ParsedGroupKey, lookups: DropLookups): DropResult {
  if (to.kind !== 'value') return refuse(GONE);
  const category = to.value;
  if (!isStatusCategory(category)) return refuse(GONE);
  let first: GroupLookups['statuses'][number] | undefined;
  for (const status of lookups.statuses) {
    if (status.teamId !== issue.teamId || status.category !== category) continue;
    if (
      first === undefined ||
      status.position < first.position ||
      (status.position === first.position && status.id < first.id)
    ) {
      first = status;
    }
  }
  return first === undefined
    ? refuse(`${teamKey(issue, lookups)} has no ${CATEGORY_NAMES[category]} status.`)
    : done({ status: first.id });
}

function assigneeDrop(issue: DropIssue, to: ParsedGroupKey, lookups: DropLookups): DropResult {
  if (to.kind === 'none') return done({ assignee: null });
  if (to.kind !== 'id') return refuse(GONE);
  const user = lookups.users.find((candidate) => candidate.id === to.id);
  if (user === undefined) return refuse(GONE);
  const member = lookups.memberships.some(
    (membership) => membership.teamId === issue.teamId && membership.userId === user.id,
  );
  if (lookups.privateTeamIds.has(issue.teamId) && !member) {
    const key = teamKey(issue, lookups);
    return refuse(
      `${user.displayName} isn't a member of ${key}, so they can't be assigned ${key} issues.`,
    );
  }
  return done({ assignee: user.id });
}

function priorityDrop(to: ParsedGroupKey): DropResult {
  if (to.kind === 'none') return done({ priority: 0 });
  if (to.kind !== 'value' || !/^[1-4]$/.test(to.value)) return refuse(GONE);
  return done({ priority: Number(to.value) });
}

/** The label of this name the issue's team can take: its own first, else the workspace's. */
function resolveLabel(
  issue: DropIssue,
  name: string,
  candidates: readonly LookupLabel[],
  lookups: DropLookups,
): { readonly label: LookupLabel } | { readonly message: string } {
  const named = candidates.filter((label) => !label.isGroup && label.name === name);
  const usable = named.filter((label) => label.teamId === null || label.teamId === issue.teamId);
  const live = usable.filter((label) => label.archivedAt === null);
  const label = live.find((candidate) => candidate.teamId === issue.teamId) ?? live[0];
  if (label !== undefined) return { label };
  if (usable.length > 0) {
    return { message: `${name} is archived. Unarchive it in settings to add it.` };
  }
  const owners = new Set(named.map((candidate) => candidate.teamId));
  const [owner] = owners;
  const team = owners.size === 1 ? lookups.teams.find((t) => t.id === owner) : undefined;
  return {
    message:
      team === undefined
        ? `${teamKey(issue, lookups)} has no label named ${name}.`
        : `${name} is an ${team.key} label, so it can't go on ${issue.identifier}.`,
  };
}

/** A move between two columns of `candidates`: add the target, remove the source's labels. */
function moveLabel(
  issue: DropIssue,
  from: ParsedGroupKey,
  name: string,
  candidates: readonly LookupLabel[],
  lookups: DropLookups,
): DropResult {
  const held = candidates.filter((label) => issue.labelIds.includes(label.id));
  const removeLabels =
    from.kind === 'label'
      ? held.filter((label) => label.name === from.name).map((label) => label.id)
      : [];
  // Already in the target column through a label of that name: nothing to add, even an archived one.
  if (held.some((label) => label.name === name)) {
    return done(removeLabels.length === 0 ? {} : { removeLabels });
  }
  const found = resolveLabel(issue, name, candidates, lookups);
  if ('message' in found) return refuse(found.message);
  return done({
    addLabels: [found.label.id],
    ...(removeLabels.length === 0 ? {} : { removeLabels }),
  });
}

function labelDrop(
  issue: DropIssue,
  from: ParsedGroupKey,
  to: ParsedGroupKey,
  lookups: DropLookups,
): DropResult {
  // D17: No label means no label at all, so the issue lands where it was dropped.
  if (to.kind === 'none') {
    return done(issue.labelIds.length === 0 ? {} : { removeLabels: [...issue.labelIds] });
  }
  if (to.kind !== 'label') return refuse(GONE);
  return moveLabel(issue, from, to.name, lookups.labels, lookups);
}

function labelGroupDrop(
  issue: DropIssue,
  groupId: string,
  from: ParsedGroupKey,
  to: ParsedGroupKey,
  lookups: DropLookups,
): DropResult {
  const inView = (teamId: string | null): boolean =>
    teamId === null || lookups.teams.some((team) => team.id === teamId);
  const groups = lookups.labels.filter((label) => label.isGroup && inView(label.teamId));
  const chosen = groups.find((group) => group.id.toLowerCase() === groupId.toLowerCase());
  if (chosen === undefined) return refuse(GONE);
  // The same combined groups `groupIssues` builds its columns from: same name, in the view.
  const ids = new Set(
    groups.filter((group) => group.name === chosen.name).map((group) => group.id.toLowerCase()),
  );
  const children = lookups.labels.filter(
    (label) => label.parentId !== null && ids.has(label.parentId.toLowerCase()),
  );
  if (to.kind === 'none') {
    // D17: only this group's labels go; the others stay (E29).
    const removeLabels = children
      .filter((label) => issue.labelIds.includes(label.id))
      .map((label) => label.id);
    return done(removeLabels.length === 0 ? {} : { removeLabels });
  }
  if (to.kind !== 'label') return refuse(GONE);
  return moveLabel(issue, from, to.name, children, lookups);
}

export interface DropMove {
  readonly grouping: Grouping;
  readonly fromKey: string;
  readonly toKey: string;
}

/**
 * A drop on a board with swimlanes: the column's and the lane's change in one input. If either is
 * refused nothing is sent, and the lane's reason wins (E23). Where both set the status (Status
 * with Status type), the Status dimension's exact status wins over "the first of that type".
 */
export function dropPatchInSwimlane(
  issue: DropIssue,
  column: DropMove,
  lane: DropMove,
  lookups: DropLookups,
): DropResult {
  const inLane = dropPatch(issue, lane.grouping, lane.fromKey, lane.toKey, lookups);
  if (!inLane.ok) return inLane;
  const inColumn = dropPatch(issue, column.grouping, column.fromKey, column.toKey, lookups);
  if (!inColumn.ok) return inColumn;
  const [weaker, stronger] =
    column.grouping === 'statusType'
      ? [inColumn.input, inLane.input]
      : [inLane.input, inColumn.input];
  const addLabels = [...new Set([...(weaker.addLabels ?? []), ...(stronger.addLabels ?? [])])];
  const removeLabels = [
    ...new Set([...(weaker.removeLabels ?? []), ...(stronger.removeLabels ?? [])]),
  ].filter((id) => !addLabels.includes(id));
  return done({
    ...weaker,
    ...stronger,
    ...(addLabels.length === 0 ? {} : { addLabels }),
    ...(removeLabels.length === 0 ? {} : { removeLabels }),
  });
}

/** Whether a drop changes nothing but, perhaps, the position. */
export const isEmptyDrop = (input: DropInput): boolean => Object.keys(input).length === 0;
