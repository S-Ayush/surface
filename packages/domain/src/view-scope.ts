/**
 * The scope check of a view's `filters` and `display` (SPEC-021 §4.4). One pure function answers
 * the client (before it sends) and the server (on every write), both through `ViewScopeLookups`,
 * so a case can't pass on one side and fail on the other.
 *
 * Two steps, each over every id and name:
 * 1. **The actor can see it** (item 1). A value the actor can't see and an unknown one get the
 *    same problem: same code, message and path (item 8). Nothing here may tell them apart, so the
 *    lookups answer "not visible" and "not there" the same way and this file never branches on
 *    which. The path comes from the shape of the input, never from a value.
 * 2. **The whole scope can see it** (item 2), only for a workspace or team scope and only when
 *    step 1 found nothing. Its message names a team the actor can already see.
 *
 * `hiddenColumns` keys are read with `parseGroupKey` (PLAN-020 S1): this file builds no parser.
 */
import { isCycleWord } from './cycle-filter.js';
import type { Filter, FilterValue } from './filter/index.js';
import { ISSUE_FILTER_FIELDS } from './issue.js';
import { isUuid } from './refs.js';
import type { StatusCategory } from './status-category.js';
import { parseGroupingKey, parseGroupKey } from './view-state-keys.js';
import {
  DEFAULT_VIEW_STATE,
  sameGrouping,
  type ViewGrouping,
  type ViewState,
} from './view-state.js';

export const VIEW_SCOPE_UNKNOWN_MESSAGE =
  "This view names a team, status, label, user, project, cycle, milestone or issue that doesn't exist or that you can't see.";

/** The scope a view or default is stored in; `viewPreference.set` checks as `personal`. */
export type ViewScope =
  | { readonly kind: 'workspace' }
  | { readonly kind: 'team'; readonly teamId: string }
  | { readonly kind: 'personal' };

/** A team the actor can see. */
export interface ScopeTeam {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly private: boolean;
}

/**
 * What the actor can see (an API key's teams already cut out), over replica rows or SQL. Ids come
 * in lower case. A row the actor can't see is answered exactly like one that doesn't exist.
 */
export interface ViewScopeLookups {
  team(id: string): ScopeTeam | undefined;
  status(id: string): { readonly teamId: string } | undefined;
  /** `teamId` is null for a workspace label. */
  label(id: string): { readonly teamId: string | null } | undefined;
  user(id: string): boolean;
  /**
   * A project (by its lead team) or a cycle (by its team), for the Project and Cycle columns a
   * view can hide (SPEC-020 §3.10) and for `project`, `cycle` and `milestone` filter values. A
   * deleted project is absent.
   */
  project(id: string): { readonly teamId: string } | undefined;
  cycle(id: string): { readonly teamId: string } | undefined;
  /** A milestone, by the lead team of its project (SPEC-033): visible when that project is. */
  milestone(id: string): { readonly teamId: string } | undefined;
  /**
   * An issue, by its team, for a `parent` filter value. A deleted or archived issue is still a
   * row, so a view that names one keeps working until it is purged.
   */
  issue(id: string): { readonly teamId: string } | undefined;
  /** The ids of the visible teams that have a status of this category and exact name. */
  statusNameTeams(category: StatusCategory, name: string): readonly string[];
  /** The ids of the visible teams (null: a workspace label) that have a label of this exact name. */
  labelNameTeams(name: string): readonly (string | null)[];
}

export interface ViewScopeProblem {
  readonly code: 'NOT_FOUND' | 'INVALID_INPUT';
  readonly message: string;
  /** `filters.and[1].or[0].value[2]`, `display.hiddenColumns.status[3]`. */
  readonly path: string;
}

type IdKind = 'team' | 'status' | 'label' | 'user' | 'project' | 'cycle' | 'milestone' | 'issue';

/** What one id or name needs from the lookups, with the path of the value that holds it. */
export type ViewScopeRef =
  | { readonly kind: IdKind; readonly id: string; readonly path: string }
  | {
      readonly kind: 'statusName';
      readonly category: StatusCategory;
      readonly name: string;
      readonly path: string;
    }
  | { readonly kind: 'labelName'; readonly name: string; readonly path: string }
  // Names nothing a lookup can answer: an unreadable key, a value that is no id.
  | { readonly kind: 'unknown'; readonly path: string };

const FILTER_REF_KIND = {
  team: 'team',
  status: 'status',
  assignee: 'user',
  creator: 'user',
  labels: 'label',
  // SPEC-021 §4.4 item 2: a shared view can't name a private team's project, cycle or milestone.
  project: 'project',
  cycle: 'cycle',
  milestone: 'milestone',
  // A shared view can't name a private team's issue as a parent either.
  parent: 'issue',
} as const satisfies Record<string, IdKind>;

type FilterRefField = keyof typeof FILTER_REF_KIND;

const isFilterRefField = (field: string): field is FilterRefField =>
  Object.hasOwn(FILTER_REF_KIND, field) && Object.hasOwn(ISSUE_FILTER_FIELDS, field);

type Condition = Extract<Filter, { field: string }>;

function isCondition(node: Filter): node is Condition {
  return 'field' in node;
}

/** The values of a condition that can hold an id; `exists` holds a flag. */
function conditionValues(
  op: string,
  value: FilterValue,
): readonly { readonly raw: unknown; readonly segment: string }[] {
  if (op === 'exists') return [];
  if (Array.isArray(value)) return value.map((raw, i) => ({ raw, segment: `.value[${i}]` }));
  return [{ raw: value, segment: '.value' }];
}

function filterRefs(filter: Filter, out: ViewScopeRef[]): void {
  // Iterative, so a tree nobody validated can't overflow the stack; the order is the document's.
  const stack: { node: Filter; path: string }[] = [{ node: filter, path: 'filters' }];
  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) break;
    const { node, path } = item;
    if (isCondition(node)) {
      if (!isFilterRefField(node.field)) continue;
      const kind = FILTER_REF_KIND[node.field];
      for (const { raw, segment } of conditionValues(node.op, node.value)) {
        if (raw === 'me' || (node.field === 'cycle' && isCycleWord(raw))) continue;
        out.push(
          typeof raw === 'string' && isUuid(raw)
            ? { kind, id: raw.toLowerCase(), path: path + segment }
            : { kind: 'unknown', path: path + segment },
        );
      }
      continue;
    }
    const key = 'and' in node ? 'and' : 'or';
    const children = 'and' in node ? node.and : node.or;
    if (!Array.isArray(children)) continue;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child !== undefined) stack.push({ node: child, path: `${path}.${key}[${i}]` });
    }
  }
}

function groupingRef(grouping: ViewGrouping, path: string, out: ViewScopeRef[]): void {
  if (typeof grouping === 'string') return;
  out.push({ kind: 'label', id: grouping.labelGroup.toLowerCase(), path: `${path}.labelGroup` });
}

/** What an `id:<uuid>` key names, by the grouping it sits under. */
function idKindOf(groupingKey: string): IdKind | 'unknown' {
  const parsed = parseGroupingKey(groupingKey);
  if (parsed.kind === 'labelGroup') return 'label';
  if (parsed.kind === 'unreadable') return 'unknown';
  switch (parsed.name) {
    case 'status':
      return 'status';
    case 'assignee':
      return 'user';
    case 'team':
      return 'team';
    case 'label':
      return 'label';
    case 'project':
      return 'project';
    case 'cycle':
      return 'cycle';
    case 'parent':
      return 'issue';
    case 'priority':
    case 'statusType':
      // These have no ids: an `id:` key there names nothing.
      return 'unknown';
  }
}

/** The path segment of a `hiddenColumns` grouping; the id of `labelGroup:<id>` stays out. */
function groupingSegment(groupingKey: string): string {
  const parsed = parseGroupingKey(groupingKey);
  if (parsed.kind === 'grouping') return parsed.name;
  return parsed.kind === 'labelGroup' ? 'labelGroup' : 'other';
}

/** The ref a `hiddenColumns` key makes, or undefined when it names nothing to check. */
function keyRef(groupingKey: string, key: string, path: string): ViewScopeRef | undefined {
  const parsed = parseGroupKey(key);
  switch (parsed.kind) {
    case 'id': {
      const kind = idKindOf(groupingKey);
      return kind === 'unknown'
        ? { kind: 'unknown', path }
        : { kind, id: parsed.id.toLowerCase(), path };
    }
    case 'status':
      return { kind: 'statusName', category: parsed.category, name: parsed.name, path };
    case 'label':
      return { kind: 'labelName', name: parsed.name, path };
    case 'none':
    case 'value':
      return undefined;
    case 'unreadable':
      return { kind: 'unknown', path };
  }
}

function displayRefs(display: ViewState, out: ViewScopeRef[]): void {
  groupingRef(display.grouping, 'display.grouping', out);
  groupingRef(display.subGrouping, 'display.subGrouping', out);
  // `Object.entries` reads own keys only, so `__proto__` is never read as a grouping.
  for (const [groupingKey, keys] of Object.entries(display.hiddenColumns)) {
    const base = `display.hiddenColumns.${groupingSegment(groupingKey)}`;
    const parsed = parseGroupingKey(groupingKey);
    if (parsed.kind === 'labelGroup') {
      out.push({ kind: 'label', id: parsed.id.toLowerCase(), path: base });
    }
    if (!Array.isArray(keys)) continue;
    keys.forEach((key, i) => {
      const ref = keyRef(groupingKey, key, `${base}[${i}]`);
      if (ref !== undefined) out.push(ref);
    });
  }
}

/**
 * Every id and name of a filter and a display, with the path of each, in document order. The
 * server reads these once to load what the lookups will be asked about.
 *
 * This is only what the view names directly. A caller that preloads rows for `ViewScopeLookups`
 * must load, with ids in lower case and names matched exactly, limited to what the actor can see
 * (and `keyTeamLimit(actor)` for a key):
 * - a team id: the team;
 * - a status or label id: the row and its team (none for a workspace label);
 * - a user id: the user (deactivated users too: users can always be named, SPEC-021 §4.4 item 3);
 * - a status name together with its category, or a label name: every visible match with its team
 *   (`null` for a workspace label).
 * A team the lookups lack is never accepted: an id whose team is missing, and a name whose
 * holders are all missing, give `NOT_FOUND`. When several teams hold a name, a missing one drops
 * out of the answer, so a name another team would have passed can give `INVALID_INPUT` (or name
 * a different private team) instead. Wrong, but never wrongly accepted.
 */
export function viewScopeReferences(
  filters: Filter | null | undefined,
  display: ViewState | null | undefined,
): ViewScopeRef[] {
  const refs: ViewScopeRef[] = [];
  if (filters !== null && filters !== undefined) filterRefs(filters, refs);
  if (display !== null && display !== undefined) displayRefs(display, refs);
  return refs;
}

/**
 * What a ref resolved to for the actor: the teams that carry it, and whether it also exists
 * outside any team (a user, a workspace label), which every scope sees.
 */
interface Resolved {
  readonly teams: readonly ScopeTeam[];
  readonly open: boolean;
}

/** Undefined when the actor can't resolve the ref: unknown and invisible look the same here. */
function resolve(ref: ViewScopeRef, lookups: ViewScopeLookups): Resolved | undefined {
  switch (ref.kind) {
    case 'unknown':
      return undefined;
    case 'user':
      return lookups.user(ref.id) ? { teams: [], open: true } : undefined;
    case 'team': {
      const team = lookups.team(ref.id);
      return team === undefined ? undefined : { teams: [team], open: false };
    }
    case 'status': {
      const status = lookups.status(ref.id);
      const team = status === undefined ? undefined : lookups.team(status.teamId.toLowerCase());
      return team === undefined ? undefined : { teams: [team], open: false };
    }
    case 'label': {
      const label = lookups.label(ref.id);
      if (label === undefined) return undefined;
      if (label.teamId === null) return { teams: [], open: true };
      const team = lookups.team(label.teamId.toLowerCase());
      return team === undefined ? undefined : { teams: [team], open: false };
    }
    case 'project':
    case 'cycle':
    case 'milestone':
    case 'issue': {
      const row =
        ref.kind === 'project'
          ? lookups.project(ref.id)
          : ref.kind === 'cycle'
            ? lookups.cycle(ref.id)
            : ref.kind === 'milestone'
              ? lookups.milestone(ref.id)
              : lookups.issue(ref.id);
      const team = row === undefined ? undefined : lookups.team(row.teamId.toLowerCase());
      return team === undefined ? undefined : { teams: [team], open: false };
    }
    case 'statusName':
      return named(lookups.statusNameTeams(ref.category, ref.name), lookups);
    case 'labelName':
      return named(lookups.labelNameTeams(ref.name), lookups);
  }
}

/** A name resolves through a team the actor sees, or a workspace label; other ids are skipped. */
function named(ids: readonly (string | null)[], lookups: ViewScopeLookups): Resolved | undefined {
  const teams: ScopeTeam[] = [];
  let open = false;
  for (const id of ids) {
    if (id === null) {
      open = true;
      continue;
    }
    const team = lookups.team(id.toLowerCase());
    if (team !== undefined) teams.push(team);
  }
  return open || teams.length > 0 ? { teams, open } : undefined;
}

/** Whether a view of this scope may name the team (item 2). */
function scopeSees(team: ScopeTeam, scope: ViewScope): boolean {
  if (scope.kind === 'personal' || !team.private) return true;
  return scope.kind === 'team' && team.id.toLowerCase() === scope.teamId.toLowerCase();
}

function byName(a: ScopeTeam, b: ScopeTeam): number {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function wholeScopeProblem(
  ref: ViewScopeRef,
  resolved: Resolved,
  scope: ViewScope,
): ViewScopeProblem | undefined {
  if (resolved.open) return undefined;
  const isName = ref.kind === 'statusName' || ref.kind === 'labelName';
  // An id has one team. A name passes when any team the scope sees has it (item 7 b).
  const passes = isName
    ? resolved.teams.some((team) => scopeSees(team, scope))
    : resolved.teams.every((team) => scopeSees(team, scope));
  if (passes) return undefined;
  const first = resolved.teams.filter((team) => !scopeSees(team, scope)).sort(byName)[0];
  if (first === undefined) return undefined;
  const who = scope.kind === 'workspace' ? 'A workspace view' : 'A team view';
  return {
    code: 'INVALID_INPUT',
    message: `${who} can't name ${first.key}, a private team. Make it a ${first.key} view or a personal view instead.`,
    path: ref.path,
  };
}

/**
 * The problems of a filter and a display for a scope, in document order; empty when it passes.
 * Step 2 runs only when step 1 found nothing and the scope is shared (item 5). Pass `null` for
 * what the write doesn't set. Both inputs must already pass their schemas.
 */
export function viewScopeProblems(
  filters: Filter | null | undefined,
  display: ViewState | null | undefined,
  scope: ViewScope,
  lookups: ViewScopeLookups,
): ViewScopeProblem[] {
  return scopeProblemsOf(viewScopeReferences(filters, display), scope, lookups);
}

/**
 * The two steps over refs that are already collected: what `viewScopeProblems` does for an issue
 * view and `projectViewScopeProblems` for a project view (SPEC-034 §5), so both answer alike.
 */
export function scopeProblemsOf(
  refs: readonly ViewScopeRef[],
  scope: ViewScope,
  lookups: ViewScopeLookups,
): ViewScopeProblem[] {
  const resolved = refs.map((ref) => ({ ref, result: resolve(ref, lookups) }));
  const unresolved = resolved.filter((item) => item.result === undefined);
  if (unresolved.length > 0) {
    return unresolved.map((item) => ({
      code: 'NOT_FOUND',
      message: VIEW_SCOPE_UNKNOWN_MESSAGE,
      path: item.ref.path,
    }));
  }
  if (scope.kind === 'personal') return [];
  const problems: ViewScopeProblem[] = [];
  for (const { ref, result } of resolved) {
    if (result === undefined) continue;
    const problem = wholeScopeProblem(ref, result, scope);
    if (problem !== undefined) problems.push(problem);
  }
  return problems;
}

/** Whether the actor can resolve a ref: unknown and invisible answer alike. */
export function scopeRefResolves(ref: ViewScopeRef, lookups: ViewScopeLookups): boolean {
  return resolve(ref, lookups) !== undefined;
}

/** What `dropUnresolvable` did. */
export interface DroppedStale {
  readonly filters: Filter | null;
  readonly display: ViewState | null;
  /** Filter values and `hiddenColumns` keys removed; a reset grouping is not counted here. */
  readonly removed: number;
  /**
   * Paths of conditions this run left with no value; the change isn't sent until the user fixes
   * them. A list that was already `[]` is not listed, so a second run lists nothing.
   */
  readonly emptyConditions: readonly string[];
  /** "Removed 1 filter value that no longer exists.", or undefined when nothing was removed. */
  readonly note: string | undefined;
  /**
   * The groupings that named a label group the actor can't resolve and were reset in `display`
   * (`grouping` to Status, `subGrouping` to none; SPEC-020 §4.1, E12). The page shows E12's note.
   */
  readonly resetGroupings: readonly ('grouping' | 'subGrouping')[];
}

/**
 * Items 4 and 6: drops the ids and names the actor can't resolve, at every level of a filter and
 * from `hiddenColumns`, and counts them. A condition whose list is left empty keeps `[]` and is
 * listed in `emptyConditions` (dropping it inside an `or` would change what the group matches); a
 * single value that can't resolve stays and is listed the same way. A `{labelGroup}` in
 * `grouping` or `subGrouping` that can't resolve is reset in the returned value and reported in
 * `resetGroupings`, so item 1 doesn't refuse the edit (item 4: "in `display`, at every level"); the
 * stored value and `readViewState` are untouched. SPEC-020 §4.1: the resolver "maps a `{labelGroup}`
 * grouping or sub-grouping whose group no longer resolves … to the default grouping (Status)". The
 * grouping is worked out first; a missing sub-grouping then becomes Status too, unless the
 * grouping is now Status as well: the table's rule for `subGrouping` is "Never equal to `grouping`
 * (except `none`); a value equal to it reads as `none`" (what `readViewState` does), so it is none.
 * A second run changes nothing more.
 *
 * **Call it only once the replica has finished loading** (the label groups of every team the
 * actor sees are in the lookups). Before that, a group the user can see looks missing: it would be
 * reset, and the saved choice lost with the next change. Only the web client calls this (PLAN-021
 * S14, S16 and S18), and only when a change is about to be sent; the server never does, and a
 * filter read from a link keeps ids the person can't find.
 *
 * `emptyConditions` lists a condition this run left with no value. A second run doesn't list a
 * list that was already `[]`, so the UI must not rely on it alone for "Pick at least one value."
 *
 * Never mutates its input. The filter must already pass `FilterSchema`: it recurses at most 8
 * levels.
 */
export function dropUnresolvable(
  filters: Filter | null | undefined,
  display: ViewState | null | undefined,
  lookups: ViewScopeLookups,
): DroppedStale {
  let removed = 0;
  const emptyConditions: string[] = [];
  const resetGroupings: ('grouping' | 'subGrouping')[] = [];

  const cleanFilter = (node: Filter, path: string): Filter => {
    if (!isCondition(node)) {
      if ('and' in node) {
        return { and: node.and.map((child, i) => cleanFilter(child, `${path}.and[${i}]`)) };
      }
      return { or: node.or.map((child, i) => cleanFilter(child, `${path}.or[${i}]`)) };
    }
    if (!isFilterRefField(node.field) || node.op === 'exists') return node;
    const kind = FILTER_REF_KIND[node.field];
    const ok = (raw: unknown): boolean =>
      raw === 'me' ||
      (node.field === 'cycle' && isCycleWord(raw)) ||
      (typeof raw === 'string' &&
        isUuid(raw) &&
        resolve({ kind, id: raw.toLowerCase(), path }, lookups) !== undefined);
    if (Array.isArray(node.value)) {
      const kept = node.value.filter(ok);
      if (kept.length === node.value.length) return node;
      removed += node.value.length - kept.length;
      if (kept.length === 0) emptyConditions.push(path);
      return { ...node, value: kept };
    }
    if (!ok(node.value)) emptyConditions.push(path);
    return node;
  };

  let cleaned: ViewState | null = display ?? null;
  if (cleaned !== null) {
    const hidden: Record<string, string[]> = {};
    for (const [groupingKey, keys] of Object.entries(cleaned.hiddenColumns)) {
      const parsed = parseGroupingKey(groupingKey);
      if (
        parsed.kind === 'labelGroup' &&
        resolve({ kind: 'label', id: parsed.id.toLowerCase(), path: '' }, lookups) === undefined
      ) {
        removed += 1;
        continue;
      }
      const kept = keys.filter((key) => {
        const ref = keyRef(groupingKey, key, '');
        return ref === undefined || resolve(ref, lookups) !== undefined;
      });
      removed += keys.length - kept.length;
      // defineProperty, so a grouping key can never reach the prototype.
      Object.defineProperty(hidden, groupingKey, {
        value: kept,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    cleaned = { ...cleaned, hiddenColumns: hidden };
    const unresolved = (grouping: ViewGrouping): boolean =>
      typeof grouping !== 'string' &&
      resolve({ kind: 'label', id: grouping.labelGroup.toLowerCase(), path: '' }, lookups) ===
        undefined;
    if (unresolved(cleaned.grouping)) {
      resetGroupings.push('grouping');
      cleaned = { ...cleaned, grouping: DEFAULT_VIEW_STATE.grouping };
    }
    if (unresolved(cleaned.subGrouping)) {
      resetGroupings.push('subGrouping');
      cleaned = { ...cleaned, subGrouping: DEFAULT_VIEW_STATE.grouping };
    }
    if (cleaned.subGrouping !== 'none' && sameGrouping(cleaned.subGrouping, cleaned.grouping)) {
      cleaned = { ...cleaned, subGrouping: 'none' };
    }
  }

  const cleanedFilters =
    filters === null || filters === undefined ? null : cleanFilter(filters, 'filters');
  return {
    filters: cleanedFilters,
    display: cleaned,
    removed,
    emptyConditions,
    resetGroupings,
    note:
      removed === 0
        ? undefined
        : removed === 1
          ? 'Removed 1 filter value that no longer exists.'
          : `Removed ${removed} filter values that no longer exist.`,
  };
}
