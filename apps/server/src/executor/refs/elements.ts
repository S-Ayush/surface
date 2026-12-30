/**
 * Per-element reference resolution for bulk operations (PLAN-022 S4, SPEC-022 §6.2 item 2).
 *
 * A call with up to 250 elements resolves in a FIXED number of queries (at most 9: issues 2,
 * users 3, statuses 2, labels 2), never one per element or per label. Cycles, projects and
 * milestones are the exception: one lookup for each DISTINCT value (and team, for a cycle), by the
 * same function a single lookup uses; a bulk change names one value for all its issues. Names are matched by SQL
 * (`unnest(...) WITH ORDINALITY`, `lower()`), each request carries its own team, and the rows are
 * chosen and worded by the same functions a single lookup uses (`pickUser`, `pickStatus`,
 * `pickLabel`), so the two paths cannot disagree.
 *
 * Order per element: the scope issue first, checked against the key's teams BEFORE anything else
 * of that element is looked up or read; then every other reference in plan order, first failure
 * wins. A missing, a hidden and an out-of-key issue are the same answer and the same queries.
 */
import {
  keyTeamLimit,
  parseIssueRef,
  parseLabelRef,
  parseNamedRef,
  parseUserRef,
  type Actor,
  type RefEntity,
  type RefType,
} from '@surface/domain';
import type { AnyOperation, ResolvedRef } from '@surface/operations';
import type { Queryable } from '../../db/pool.js';
import type { SurfaceError } from '../errors.js';
import { type ErrorCandidate } from '../errors.js';
import { rowOutsideKeyTeams } from '../key-scope.js';
import { refPlan, type RefLocation } from './plan.js';
import {
  groupsFilter,
  isElementFailure,
  isIssueNumberInRange,
  lookup,
  meRequiresUser,
  pickLabel,
  pickStatus,
  pickUser,
  refNotFound,
  type IssueRow,
  type LabelRow,
  type ResolveActor,
  type StatusRow,
  type UserRow,
} from './sources.js';

/** One element's outcome, aligned with the input array. `path` is relative to the element. */
export type ElementResult =
  | { readonly ok: true; readonly refs: Readonly<Record<string, ResolvedRef | null>> }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly path: readonly (string | number)[];
        readonly candidates?: readonly ErrorCandidate[];
      };
      /**
       * What a failed element still tells a block move (SPEC-020 §4.3 item 2): its own `orAbsent`
       * neighbours, each checked for visibility and the key's teams (`null`: given and not
       * found; missing: not given). When the element failed after its issue resolved, the issue
       * row is in it too. When the scope itself failed there is no scope field, so an unknown,
       * hidden and out-of-key scope give the same result. It never reaches output, logs or
       * permission checks.
       */
      readonly known?: Readonly<Record<string, ResolvedRef | null>>;
    };

/** Results by element group (`'updates'`, `'issues'`): the dot-joined path of the array. */
export type ElementRefs = Readonly<Record<string, readonly ElementResult[]>>;

export interface ElementHooks {
  /** The per-element key check; replaced in tests to prove it runs for every resolved row. */
  readonly keyCheck?: (actor: Actor, type: RefType, row: RefEntity) => boolean;
}

type Path = readonly (string | number)[];

interface Element {
  readonly group: string;
  readonly index: number;
  readonly scope: RefLocation;
  readonly raw: unknown;
}

interface Pending {
  readonly location: RefLocation;
  readonly rel: string;
  readonly value: string;
  readonly index?: number;
}

const NUL = '\u0000';
const usable = (value: string): boolean => !value.includes(NUL);

/** True when the plan has element references: operations without any make no query here. */
export function hasElementRefs(def: AnyOperation): boolean {
  return refPlan(def).some((l) => l.element !== undefined);
}

export async function resolveElementRefs(
  def: AnyOperation,
  input: unknown,
  actor: ResolveActor & Actor,
  db: Queryable,
  hooks: ElementHooks = {},
): Promise<ElementRefs> {
  const plan = refPlan(def).filter((l) => l.element !== undefined);
  if (plan.length === 0) return {};
  const keyCheck = hooks.keyCheck ?? rowOutsideKeyTeams;
  const groups = new Map<string, RefLocation[]>();
  for (const location of plan) {
    const key = location.element?.group.join('.') ?? '';
    groups.set(key, [...(groups.get(key) ?? []), location]);
  }

  // The elements of every group, with the values each location reads from them.
  const elements: Element[] = [];
  for (const [group, locations] of groups) {
    const scope = locations.find((l) => l.mode === 'eachOrSkip');
    const first = locations[0]?.element;
    if (scope === undefined || first === undefined)
      throw new Error(`${def.name}: ${group} has no scope`);
    // An optional group that was not given is an empty group (implementation choice, PLAN-022 S4).
    const list = valueAt(input, first.group) ?? [];
    if (!Array.isArray(list)) throw new Error(`${def.name}: ${group} must be an array`);
    list.forEach((raw: unknown, index) => elements.push({ group, index, scope, raw }));
  }
  const valueOf = (element: Element, location: RefLocation): unknown =>
    location.element !== undefined && location.element.rel.length === 0
      ? element.raw
      : valueAt(element.raw, location.element?.rel ?? []);

  // 1. Issues: every scope issue and every `orAbsent` neighbour, in two queries.
  const issues = await findIssues(
    db,
    actor,
    elements.flatMap((element) =>
      (groups.get(element.group) ?? [])
        .filter((l) => l.type === 'IssueRef')
        .map((l) => valueOf(element, l)),
    ),
  );

  // An element's `orAbsent` neighbours from the step 1 lookup, no query of their own: `null` when
  // given and not found, hidden or outside the key's teams, and missing when not given.
  const neighbours = (element: Element): Record<string, ResolvedRef | null> => {
    const out: Record<string, ResolvedRef | null> = {};
    for (const location of groups.get(element.group) ?? []) {
      if (location.mode !== 'orAbsent') continue;
      const value = valueOf(element, location);
      if (typeof value !== 'string') continue;
      const row = issues.get(issueKey(value));
      out[relKey(location)] = row === undefined || keyCheck(actor, 'IssueRef', row) ? null : row;
    }
    return out;
  };

  // 2. Scope check per element, before anything else of the element is read.
  const results = new Map<Element, ElementResult>();
  const live: { element: Element; team: RefEntity; scopeRow: IssueRow }[] = [];
  for (const element of elements) {
    const value = valueOf(element, element.scope);
    const row = typeof value === 'string' ? issues.get(issueKey(value)) : undefined;
    if (row === undefined || keyCheck(actor, 'IssueRef', row) || typeof value !== 'string') {
      // The scope field stays out of `known`: an unknown, hidden and out-of-key scope must give
      // the same result (PLAN-022 S4 rule 2, corrected 2026-12-01). Neighbours are the element's own.
      results.set(element, {
        ...failure(refNotFound('IssueRef', String(value), relPath(element.scope))),
        known: neighbours(element),
      });
      continue;
    }
    live.push({ element, team: { id: row.teamId, key: row.teamKey }, scopeRow: row });
  }

  // 3. The rest, for the elements whose scope passed: collect requests, then query in groups.
  const requests = {
    userIds: new Map<string, number>(),
    userEmails: new Map<string, number>(),
    userNames: new Map<string, number>(),
    statusIds: new Map<string, number>(),
    statusNames: new Map<string, number>(),
    labelIds: new Map<string, number>(),
    labelNames: new Map<string, number>(),
  };
  const todo = new Map<Element, Pending[]>();
  for (const { element, team } of live) {
    const pending: Pending[] = [];
    for (const location of groups.get(element.group) ?? []) {
      if (location === element.scope) continue;
      // An `elementFail` issue (a new parent) was fetched in step 1; step 4 picks it from there.
      if (location.type === 'IssueRef' && location.mode !== 'elementFail') continue;
      const value = valueOf(element, location);
      if (value === undefined || value === null) continue;
      const rel = relKey(location);
      const values = location.many ? (Array.isArray(value) ? value : []) : [value];
      values.forEach((given: unknown, index) => {
        // A cycle may be given by its number (`CycleRef`); a single lookup reads it as text too.
        const item =
          location.type === 'CycleRef' && typeof given === 'number' ? String(given) : given;
        if (typeof item !== 'string') throw new Error(`${def.name}: ${location.key} must be text`);
        pending.push({ location, rel, value: item, ...(location.many ? { index } : {}) });
        if (usable(item)) register(requests, location.type, item, team.id, actor.userId);
      });
    }
    todo.set(element, pending);
  }
  const found = await runGroups(db, actor, requests);
  const singles = await lookupSingles(db, actor, live, todo);

  // 4. Each element's references, in plan order; the first marked failure is its result.
  for (const { element, team } of live) {
    const refs: Record<string, ResolvedRef | null> = {
      [relKey(element.scope)]:
        issues.get(issueKey(String(valueOf(element, element.scope)))) ?? null,
      ...neighbours(element),
    };
    // What an element that fails below still tells a block move: its issue and neighbours.
    const known = { ...refs };
    let failed: ElementResult | undefined;
    const many = new Map<string, RefEntity[]>();
    // A list that was given, even empty, resolves to a list; only a list not given stays out.
    for (const location of groups.get(element.group) ?? []) {
      if (location.many && Array.isArray(valueOf(element, location)))
        many.set(relKey(location), []);
    }
    for (const item of todo.get(element) ?? []) {
      const path: Path = [
        ...(item.location.element?.rel ?? []),
        ...(item.index === undefined ? [] : [item.index]),
      ];
      try {
        const resolve = (): RefEntity => {
          if (SINGLE_LOOKUP.has(item.location.type)) return takeSingle(singles, item, team, path);
          if (item.location.type === 'IssueRef') return pickIssue(issues, item.value, path);
          return pick(found, item, team, path, actor);
        };
        const row = usable(item.value)
          ? resolve()
          : (() => {
              throw refNotFound(item.location.type, item.value, path, scopeOf(item.location, team));
            })();
        // The key check runs for every resolved row of an element, the status and labels included.
        if (keyCheck(actor, item.location.type, row)) {
          throw refNotFound(item.location.type, item.value, path, scopeOf(item.location, team));
        }
        if (item.location.many) many.set(item.rel, [...(many.get(item.rel) ?? []), row]);
        else refs[item.rel] = row;
      } catch (error) {
        if (!isElementFailure(error)) throw error;
        failed = { ...failure(error), known };
        break;
      }
    }
    if (failed === undefined) for (const [rel, rows] of many) refs[rel] = rows;
    results.set(element, failed ?? { ok: true, refs });
  }

  // Every group of the plan first, so an empty group answers [] (M6's review). A Map, because a
  // group name like 'constructor' must not find a property of Object.prototype.
  const out = new Map<string, ElementResult[]>([...groups.keys()].map((g) => [g, []]));
  for (const element of elements) {
    const list = out.get(element.group);
    const result = results.get(element);
    if (list === undefined || result === undefined)
      throw new Error(`${def.name}: element ${element.index} has no result`);
    list[element.index] = result;
  }
  return Object.fromEntries(out);
}

const relKey = (location: RefLocation): string => location.element?.rel.join('.') ?? '';
const relPath = (location: RefLocation): Path => location.element?.rel ?? [];
const scopeOf = (location: RefLocation, team: RefEntity): RefEntity | undefined =>
  location.type === 'StatusRef' || location.type === 'LabelRef' ? team : undefined;

function failure(error: SurfaceError): Extract<ElementResult, { readonly ok: false }> {
  const candidates = error.details.candidates;
  const path = error.details.issues?.[0]?.path ?? [];
  return {
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      path,
      ...(candidates ? { candidates } : {}),
    },
  };
}

function valueAt(input: unknown, path: readonly string[]): unknown {
  let current: unknown = input;
  for (const segment of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    // Own properties only: a field called 'constructor' must not find Object.prototype's.
    current = Object.hasOwn(current, segment)
      ? (current as Record<string, unknown>)[segment]
      : undefined;
  }
  return current;
}

// ---------------------------------------------------------------------------------------------
// Queries

const issueKey = (value: string): string => {
  const ref = parseIssueRef(value);
  if (ref?.by === 'id') return `id:${ref.id}`;
  if (ref?.by === 'identifier') return `ident:${ref.key}-${ref.number}`;
  return `none:${value}`;
};

/** Two queries: by id, by identifier. Hidden and out-of-key rows are filtered in SQL. */
async function findIssues(
  db: Queryable,
  actor: ResolveActor,
  values: readonly unknown[],
): Promise<Map<string, IssueRow>> {
  const ids = new Set<string>();
  const keys: string[] = [];
  const numbers: number[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || !usable(value)) continue;
    const ref = parseIssueRef(value);
    if (ref?.by === 'id') ids.add(ref.id);
    else if (ref?.by === 'identifier' && isIssueNumberInRange(ref.number)) {
      const k = `${ref.key}-${ref.number}`;
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(ref.key);
        numbers.push(ref.number);
      }
    }
  }
  const groups = groupsFilter(actor);
  const keyTeams = keyTeamLimit(actor);
  const select = `SELECT i.id, i.team_id AS "teamId", t.key AS "teamKey", i.number,
                         i.sync_groups AS "syncGroups"
                    FROM issues i JOIN teams t ON t.id = i.team_id`;
  const visible = `($2::text[] IS NULL OR i.sync_groups && $2::text[])
                   AND ($3::uuid[] IS NULL OR i.team_id = ANY($3::uuid[]))`;
  const map = new Map<string, IssueRow>();
  if (ids.size > 0) {
    const { rows } = await db.query<IssueRow>(
      `${select} WHERE i.id = ANY($1::uuid[]) AND ${visible}`,
      [[...ids], groups, keyTeams],
    );
    for (const row of rows) map.set(`id:${row.id}`, row);
  }
  if (keys.length > 0) {
    const { rows } = await db.query<IssueRow>(
      `${select}, unnest($1::text[], $4::int[]) AS v(key, number)
        WHERE t.key = v.key AND i.number = v.number AND ${visible}`,
      [keys, groups, keyTeams, numbers],
    );
    for (const row of rows) map.set(`ident:${row.teamKey}-${row.number}`, row);
  }
  return map;
}

interface Requests {
  readonly userIds: Map<string, number>;
  readonly userEmails: Map<string, number>;
  readonly userNames: Map<string, number>;
  readonly statusIds: Map<string, number>;
  readonly statusNames: Map<string, number>;
  readonly labelIds: Map<string, number>;
  readonly labelNames: Map<string, number>;
}

function add(map: Map<string, number>, key: string): void {
  if (!map.has(key)) map.set(key, map.size + 1);
}

function register(
  requests: Requests,
  type: RefType,
  value: string,
  teamId: string,
  userId: string | undefined,
): void {
  if (type === 'UserRef') {
    const ref = parseUserRef(value);
    if (ref?.by === 'id') add(requests.userIds, ref.id);
    else if (ref?.by === 'me' && userId !== undefined) add(requests.userIds, userId);
    else if (ref?.by === 'email') add(requests.userEmails, ref.email);
    else if (ref?.by === 'name') add(requests.userNames, ref.name);
  } else if (type === 'StatusRef') {
    const ref = parseNamedRef(value);
    if (ref?.by === 'id') add(requests.statusIds, `${ref.id}\0${teamId}`);
    else if (ref?.by === 'name') add(requests.statusNames, `${ref.name}\0${teamId}`);
  } else if (type === 'LabelRef') {
    const ref = parseLabelRef(value);
    if (ref?.by === 'id') add(requests.labelIds, ref.id);
    else if (ref?.by === 'name') add(requests.labelNames, `${ref.name}\0${teamId}\0`);
    else if (ref?.by === 'groupLabel')
      add(requests.labelNames, `${ref.name}\0${teamId}\0${ref.group}`);
  }
}

interface Found {
  readonly users: {
    id: Map<string, UserRow[]>;
    email: Map<string, UserRow[]>;
    name: Map<number, UserRow[]>;
  };
  readonly statuses: { id: Map<string, StatusRow[]>; name: Map<number, StatusRow[]> };
  readonly labels: { id: Map<string, LabelRow[]>; name: Map<number, LabelRow[]> };
  readonly requests: Requests;
}

/**
 * Groups rows by the position of the request that matched them. The `pos` column is removed from
 * each row first: a single lookup's row has no such field, and `ctx.elementRefs` must hold the
 * same rows (PLAN-022 S4, M6's review).
 */
const byPos = <R extends RefEntity>(
  rows: readonly (R & { pos: string | number })[],
): Map<number, R[]> => {
  const out = new Map<number, R[]>();
  for (const { pos, ...rest } of rows) {
    const key = Number(pos);
    // `rest` is `R` without `pos`; TypeScript cannot show that for a generic spread.
    out.set(key, [...(out.get(key) ?? []), rest as unknown as R]);
  }
  return out;
};

/** At most 7 queries (3 users, 2 statuses, 2 labels), however many values there are. */
async function runGroups(db: Queryable, actor: ResolveActor, requests: Requests): Promise<Found> {
  const groups = groupsFilter(actor);
  const keyTeams = keyTeamLimit(actor);
  const userCols = `u.id, u.email, u.name, u.display_name AS "displayName", u.role, u.active, u.sync_groups AS "syncGroups"`;
  const userVisible = `($2::text[] IS NULL OR u.sync_groups && $2::text[])`;
  const users = {
    id: new Map<string, UserRow[]>(),
    email: new Map<string, UserRow[]>(),
    name: new Map<number, UserRow[]>(),
  };
  if (requests.userIds.size > 0) {
    const { rows } = await db.query<UserRow>(
      `SELECT ${userCols} FROM users u WHERE u.id = ANY($1::uuid[]) AND ${userVisible}`,
      [[...requests.userIds.keys()], groups],
    );
    for (const row of rows) users.id.set(row.id, [row]);
  }
  if (requests.userEmails.size > 0) {
    const { rows } = await db.query<UserRow>(
      `SELECT ${userCols} FROM users u WHERE u.email = ANY($1::text[]) AND ${userVisible}`,
      [[...requests.userEmails.keys()], groups],
    );
    for (const row of rows) users.email.set(String(row['email']), [row]);
  }
  if (requests.userNames.size > 0) {
    const { rows } = await db.query<UserRow & { pos: string }>(
      `SELECT v.pos, ${userCols}
         FROM unnest($1::text[]) WITH ORDINALITY AS v(val, pos)
         JOIN users u ON lower(u.display_name) = lower(v.val)
        WHERE ${userVisible}
        ORDER BY v.pos, u.display_name COLLATE "C", u.id`,
      [[...requests.userNames.keys()], groups],
    );
    users.name = byPos(rows);
  }

  const statusCols = `s.id, s.team_id AS "teamId", s.name, s.category, s.sync_groups AS "syncGroups"`;
  const statusVisible = `($3::text[] IS NULL OR s.sync_groups && $3::text[])`;
  const statuses = { id: new Map<string, StatusRow[]>(), name: new Map<number, StatusRow[]>() };
  if (requests.statusIds.size > 0) {
    const pairs = [...requests.statusIds.keys()].map((k) => k.split('\0'));
    const { rows } = await db.query<StatusRow>(
      `SELECT ${statusCols}
         FROM unnest($1::uuid[], $2::uuid[]) AS v(id, team)
         JOIN workflow_statuses s ON s.id = v.id AND s.team_id = v.team
        WHERE ${statusVisible}`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1]), groups],
    );
    for (const row of rows) statuses.id.set(`${row.id}\0${row.teamId}`, [row]);
  }
  if (requests.statusNames.size > 0) {
    const pairs = [...requests.statusNames.keys()].map((k) => k.split('\0'));
    const { rows } = await db.query<StatusRow & { pos: string }>(
      `SELECT v.pos, ${statusCols}
         FROM unnest($1::text[], $2::uuid[]) WITH ORDINALITY AS v(val, team, pos)
         JOIN workflow_statuses s ON lower(s.name) = lower(v.val) AND s.team_id = v.team
        WHERE ${statusVisible}
        ORDER BY v.pos, s.name COLLATE "C", s.id`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1]), groups],
    );
    statuses.name = byPos(rows);
  }

  const labelCols = `l.id, l.team_id AS "teamId", l.parent_id AS "parentId", p.name AS "groupName",
              l.name, l.is_group AS "isGroup", l.sync_groups AS "syncGroups"`;
  const labels = { id: new Map<string, LabelRow[]>(), name: new Map<number, LabelRow[]>() };
  if (requests.labelIds.size > 0) {
    const { rows } = await db.query<LabelRow>(
      `SELECT ${labelCols}
         FROM labels l LEFT JOIN labels p ON p.id = l.parent_id
        WHERE l.id = ANY($1::uuid[]) AND ($2::text[] IS NULL OR l.sync_groups && $2::text[])
          AND ($3::uuid[] IS NULL OR l.team_id IS NULL OR l.team_id = ANY($3::uuid[]))`,
      [[...requests.labelIds.keys()], groups, keyTeams],
    );
    for (const row of rows) labels.id.set(row.id, [row]);
  }
  if (requests.labelNames.size > 0) {
    const parts = [...requests.labelNames.keys()].map((k) => k.split('\0'));
    const { rows } = await db.query<LabelRow & { pos: string }>(
      `SELECT v.pos, ${labelCols}
         FROM unnest($1::text[], $2::uuid[], $3::text[]) WITH ORDINALITY AS v(val, team, grp, pos)
         JOIN labels l ON lower(l.name) = lower(v.val) AND (l.team_id IS NULL OR l.team_id = v.team)
         LEFT JOIN labels p ON p.id = l.parent_id
        WHERE (v.grp = '' OR lower(p.name) = lower(v.grp))
          AND ($4::text[] IS NULL OR l.sync_groups && $4::text[])
          AND ($5::uuid[] IS NULL OR l.team_id IS NULL OR l.team_id = ANY($5::uuid[]))
        ORDER BY v.pos, p.name COLLATE "C" NULLS FIRST, l.name COLLATE "C", l.id`,
      [
        parts.map((p) => p[0]),
        parts.map((p) => p[1]),
        parts.map((p) => p[2] ?? ''),
        groups,
        keyTeams,
      ],
    );
    labels.name = byPos(rows);
  }
  return { users, statuses, labels, requests };
}

/** Types with no grouped query: looked up once per distinct value (and team, for a cycle). */
const SINGLE_LOOKUP: ReadonlySet<RefType> = new Set(['CycleRef', 'ProjectRef', 'MilestoneRef']);

/** A lookup's row, or the element failure it threw, which every element naming that value takes. */
type Single = { readonly row: RefEntity } | { readonly error: SurfaceError };

const singleKey = (item: Pending, team: RefEntity): string =>
  [item.location.type, item.value, item.location.type === 'CycleRef' ? team.id : ''].join('\0');

async function lookupSingles(
  db: Queryable,
  actor: ResolveActor,
  live: readonly { element: Element; team: RefEntity }[],
  todo: ReadonlyMap<Element, readonly Pending[]>,
): Promise<ReadonlyMap<string, Single>> {
  const out = new Map<string, Single>();
  for (const { element, team } of live) {
    for (const item of todo.get(element) ?? []) {
      const { type, allowInactive } = item.location;
      if (!SINGLE_LOOKUP.has(type) || !usable(item.value)) continue;
      const key = singleKey(item, team);
      if (out.has(key)) continue;
      try {
        const scope = type === 'CycleRef' ? { scopeTeam: team } : {};
        const path = item.location.element?.rel ?? [];
        out.set(key, {
          row: await lookup(type, item.value, { db, actor, path, allowInactive, ...scope }),
        });
      } catch (error) {
        // Anything but an element failure (a database error, a bug) fails the whole call.
        if (!isElementFailure(error)) throw error;
        out.set(key, { error });
      }
    }
  }
  return out;
}

function takeSingle(
  singles: ReadonlyMap<string, Single>,
  item: Pending,
  team: RefEntity,
  path: Path,
): RefEntity {
  const single = singles.get(singleKey(item, team));
  if (single === undefined) throw refNotFound(item.location.type, item.value, path);
  if ('error' in single) throw single.error;
  return single.row;
}

function pickIssue(issues: ReadonlyMap<string, IssueRow>, value: string, path: Path): RefEntity {
  const row = issues.get(issueKey(value));
  if (row === undefined) throw refNotFound('IssueRef', value, path);
  return row;
}

/** The row a reference names, chosen like a single lookup; throws the marked element failure. */
function pick(
  found: Found,
  item: Pending,
  team: RefEntity,
  path: Path,
  actor: ResolveActor,
): RefEntity {
  const { value } = item;
  const ctx = { path, allowInactive: item.location.allowInactive };
  const { requests } = found;
  switch (item.location.type) {
    case 'UserRef': {
      const ref = parseUserRef(value);
      if (ref?.by === 'me' && actor.userId === undefined) throw meRequiresUser(ctx);
      const id = ref?.by === 'id' ? ref.id : ref?.by === 'me' ? actor.userId : undefined;
      const rows =
        id !== undefined
          ? (found.users.id.get(id) ?? [])
          : ref?.by === 'email'
            ? (found.users.email.get(ref.email) ?? [])
            : ref?.by === 'name'
              ? (found.users.name.get(requests.userNames.get(ref.name) ?? -1) ?? [])
              : [];
      return pickUser(rows, value, ctx);
    }
    case 'StatusRef': {
      const ref = parseNamedRef(value);
      const rows =
        ref?.by === 'id'
          ? (found.statuses.id.get(`${ref.id}\0${team.id}`) ?? [])
          : ref?.by === 'name'
            ? (found.statuses.name.get(requests.statusNames.get(`${ref.name}\0${team.id}`) ?? -1) ??
              [])
            : [];
      return pickStatus(rows, value, team, ctx);
    }
    case 'LabelRef': {
      const ref = parseLabelRef(value);
      const rows =
        ref?.by === 'id'
          ? (found.labels.id.get(ref.id) ?? [])
          : ref?.by === 'name'
            ? (found.labels.name.get(requests.labelNames.get(`${ref.name}\0${team.id}\0`) ?? -1) ??
              [])
            : ref?.by === 'groupLabel'
              ? (found.labels.name.get(
                  requests.labelNames.get(`${ref.name}\0${team.id}\0${ref.group}`) ?? -1,
                ) ?? [])
              : [];
      return pickLabel(rows, ref, value, team, ctx);
    }
    case 'TeamRef':
    case 'IssueRef':
    case 'FileRef':
    case 'InviteRef':
    case 'SessionRef':
    case 'CommentRef':
    case 'AttachmentRef':
    case 'ViewRef':
    case 'CycleRef':
    case 'ProjectRef':
    case 'InitiativeRef':
    case 'DocumentRef':
    case 'ResourceLinkRef':
    case 'ApiKeyRef':
    case 'MilestoneRef':
    case 'FavoriteRef':
    case 'RecentRef':
    case 'TemplateRef':
      // The plan refuses these inside an element (`ELEMENT_REF_TYPES`), so this is a bug.
      throw new Error(`${item.location.type} is not resolved per element`);
  }
}

/** `ctx.elementRefs(group)`: the group's results, or an error when the operation has no such group. */
export function elementGroup(refs: ElementRefs, group: string): readonly ElementResult[] {
  const list = Object.hasOwn(refs, group) ? refs[group] : undefined;
  if (list === undefined) {
    throw new Error(
      `This operation has no element references named "${group}". Ask for one of: ${Object.keys(refs).join(', ') || 'none'}.`,
    );
  }
  return list;
}
