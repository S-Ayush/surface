/**
 * Generators and a model for the scope check's property tests (PLAN-021 S2). A spec is a filter
 * tree and a display whose ids and names come from {public, private-only (DES or HR), held by two
 * private teams, both, unknown, containing `:`, in two categories}, in lower and upper case, plus
 * `me`, values that are no uuid, `exists`, nested groups several levels deep, label groups in both
 * groupings and every `hiddenColumns` grouping (`id:` keys under `priority` and `statusType`
 * too). `build` makes the values from a spec.
 *
 * The model (`modelProblems`, `modelRemoved`) reads the spec and an actor's teams and never calls
 * the code under test: it only repeats the rules of SPEC-021 §4.4. Test support only: nothing
 * exports it.
 */
import fc from 'fast-check';
import type { Filter } from './filter/index.js';
import { DES, ENG, HR, UNKNOWN, USERS, uid } from './view-scope-world.js';
import {
  DEFAULT_VIEW_STATE,
  sameGrouping,
  type ViewGrouping,
  type ViewState,
} from './view-state.js';
import { idKey, labelNameKey, namedStatusKey } from './view-state-keys.js';

export type IdKind = 'team' | 'status' | 'label' | 'user';
export type IdVariant = 'public' | 'private' | 'privateHr' | 'unknown' | 'junk' | 'me';
export type NameVariant =
  | 'public'
  | 'both'
  | 'colon'
  | 'private'
  | 'privateHr'
  | 'pair'
  | 'unknown'
  | 'otherCategory'
  | 'wrongCategory';

export interface IdSpec {
  readonly kind: IdKind;
  readonly variant: IdVariant;
  readonly upper: boolean;
}
export interface NameSpec {
  readonly of: 'status' | 'label';
  readonly name: NameVariant;
}

const ID: Record<IdKind, Partial<Record<IdVariant, string>>> = {
  team: { public: ENG.id, private: DES.id, privateHr: HR.id, unknown: UNKNOWN.team },
  status: { public: uid(10), private: uid(15), privateHr: uid(16), unknown: UNKNOWN.status },
  label: { public: uid(20), private: uid(22), privateHr: uid(24), unknown: UNKNOWN.label },
  // A user is never private: users are in `workspace`.
  user: { public: USERS[0] ?? '', unknown: UNKNOWN.user },
};

/** What an actor who can't see the private team gets: a different unknown id for each private id,
 * so two keys never collapse into one and the shape (and every path) stays the same. */
const HIDDEN_AS: Record<IdKind, Partial<Record<IdVariant, string>>> = {
  team: { private: uid(94), privateHr: uid(97) },
  status: { private: uid(95), privateHr: uid(98) },
  label: { private: uid(96), privateHr: uid(99) },
  user: {},
};

const STATUS_KEY: Record<NameVariant, { category: 'started' | 'completed'; name: string }> = {
  public: { category: 'started', name: 'Doing' },
  both: { category: 'started', name: 'Review' },
  colon: { category: 'started', name: "Won't fix: later" },
  private: { category: 'started', name: 'Only DES' },
  privateHr: { category: 'started', name: 'Only HR' },
  pair: { category: 'started', name: 'Pair' },
  unknown: { category: 'started', name: 'Nowhere' },
  // The same name in another category is another status: OPS has `Review` as completed.
  otherCategory: { category: 'completed', name: 'Review' },
  // `Only DES` exists only as started.
  wrongCategory: { category: 'completed', name: 'Only DES' },
};
const LABEL_NAME: Record<NameVariant, string> = {
  public: 'Bug',
  both: 'Shared',
  colon: 'Ticket: p2',
  private: 'Bug: p1',
  privateHr: 'Only HR',
  pair: 'Pair',
  unknown: 'Gone',
  otherCategory: 'Bug',
  wrongCategory: 'Gone',
};

/** `true`: the actor is in neither private team; an array: the private teams the actor can't see. */
export type Hide = boolean | readonly ('DES' | 'HR')[];
const TEAMS_OF: Record<string, readonly ('DES' | 'HR')[]> = {
  private: ['DES'],
  privateHr: ['HR'],
  pair: ['DES', 'HR'],
};
/** Whether a private variant is invisible to the actor: every team that holds it is hidden. */
function hides(hide: Hide, variant: string): boolean {
  const teams = TEAMS_OF[variant];
  if (teams === undefined || hide === false) return false;
  return hide === true || teams.every((team) => hide.includes(team));
}

/** The id text of a spec; `hide` turns what an outsider can't see into an unknown id. */
export function idOf(spec: IdSpec, hide: Hide): string {
  if (spec.variant === 'junk') return 'not-an-id';
  if (spec.variant === 'me') return 'me';
  const hidden = hides(hide, spec.variant) ? HIDDEN_AS[spec.kind][spec.variant] : undefined;
  const id = hidden ?? ID[spec.kind][spec.variant] ?? UNKNOWN[spec.kind];
  return spec.upper ? id.toUpperCase() : id;
}

function keyOfName(spec: NameSpec, hide: Hide): string {
  const variant = hides(hide, spec.name) ? 'unknown' : spec.name;
  return spec.of === 'status'
    ? namedStatusKey(STATUS_KEY[variant].category, STATUS_KEY[variant].name)
    : labelNameKey(LABEL_NAME[variant]);
}

// -- spec ---------------------------------------------------------------------------------------

export type KeySpec =
  | { readonly t: 'id'; readonly ref: IdSpec }
  | ({ readonly t: 'name' } & NameSpec)
  | { readonly t: 'none' | 'value' | 'junk' };

type GroupName =
  'status' | 'assignee' | 'team' | 'label' | 'labelGroup' | 'priority' | 'statusType';
export interface HiddenSpec {
  readonly group: GroupName;
  /** The label group of a `labelGroup:<id>` key. */
  readonly labelGroup: IdSpec;
  readonly keys: readonly KeySpec[];
}

export interface CondSpec {
  readonly t: 'cond';
  readonly field: string;
  readonly op: 'in' | 'nin' | 'eq' | 'neq' | 'exists';
  /** One for `eq` and `neq`, none for `exists`. */
  readonly refs: readonly IdSpec[];
}
export type NodeSpec = CondSpec | { readonly t: 'and' | 'or'; readonly kids: readonly NodeSpec[] };

type PlainGrouping = 'none' | 'status' | 'statusType' | 'assignee' | 'priority' | 'label' | 'team';
export type GroupingSpec = { readonly plain: PlainGrouping } | { readonly labelGroup: IdSpec };

export interface ViewSpec {
  readonly tree: NodeSpec;
  readonly grouping: GroupingSpec;
  readonly subGrouping: GroupingSpec;
  readonly hidden: readonly HiddenSpec[];
}

// -- arbitraries --------------------------------------------------------------------------------

export type SpecMode = 'any' | 'valid' | 'oneHidden';

const ANY_ID: readonly IdVariant[] = ['public', 'private', 'privateHr', 'unknown'];
const ANY_NAME: readonly NameVariant[] = [
  'public',
  'both',
  'colon',
  'private',
  'privateHr',
  'pair',
  'unknown',
  'otherCategory',
  'wrongCategory',
];
const OK_NAME: readonly NameVariant[] = ['public', 'both', 'colon', 'otherCategory'];

const normalise = (spec: IdSpec): IdSpec =>
  spec.kind === 'user' && (spec.variant === 'private' || spec.variant === 'privateHr')
    ? { ...spec, variant: 'unknown' }
    : spec;

/** `extra`: variants only some positions take (`junk` and `me` in filters, `junk` in `id:` keys). */
function idSpec(kind: IdKind, mode: SpecMode, extra: readonly IdVariant[]): fc.Arbitrary<IdSpec> {
  const okOnly = mode !== 'any';
  const okExtra = extra.filter((v) => v === 'me');
  const variants: IdVariant[] = okOnly ? ['public', ...okExtra] : [...ANY_ID, ...extra];
  return fc
    .record({
      kind: fc.constant(kind),
      variant: fc.constantFrom<IdVariant>(...variants.filter((v) => kind === 'user' || v !== 'me')),
      upper: fc.boolean(),
    })
    .map((spec) => normalise(spec.variant === 'me' ? { ...spec, upper: false } : spec));
}

const nameSpec = (mode: SpecMode): fc.Arbitrary<NameSpec> =>
  fc.record({
    of: fc.constantFrom<'status' | 'label'>('status', 'label'),
    name: fc.constantFrom<NameVariant>(...(mode === 'any' ? ANY_NAME : OK_NAME)),
  });

const FILTER_FIELDS = [
  { field: 'team', kind: 'team' },
  { field: 'status', kind: 'status' },
  { field: 'labels', kind: 'label' },
  { field: 'assignee', kind: 'user' },
  { field: 'creator', kind: 'user' },
] as const;

const condSpec = (mode: SpecMode): fc.Arbitrary<CondSpec> =>
  fc.constantFrom(...FILTER_FIELDS).chain(({ field, kind }) =>
    fc.constantFrom<CondSpec['op']>('in', 'nin', 'eq', 'neq', 'exists').chain((op) =>
      fc.record({
        t: fc.constant<'cond'>('cond'),
        field: fc.constant<string>(field),
        op: fc.constant(op),
        refs:
          op === 'exists'
            ? fc.constant<IdSpec[]>([])
            : fc.array(idSpec(kind, mode, ['junk', 'me']), {
                minLength: 1,
                maxLength: op === 'eq' || op === 'neq' ? 1 : 3,
              }),
      }),
    ),
  );

const treeSpec = (mode: SpecMode): fc.Arbitrary<NodeSpec> =>
  fc.letrec<{ node: NodeSpec }>((tie) => ({
    node: fc.oneof(
      { depthSize: 'small', maxDepth: 5 },
      condSpec(mode),
      fc
        .tuple(fc.constantFrom<'and' | 'or'>('and', 'or'), fc.array(tie('node'), { maxLength: 3 }))
        .map(([t, kids]): NodeSpec => ({ t, kids })),
    ),
  })).node;

const GROUP_KIND: Record<GroupName, IdKind | null> = {
  status: 'status',
  assignee: 'user',
  team: 'team',
  label: 'label',
  labelGroup: 'label',
  priority: null,
  statusType: null,
};

const keySpec = (group: GroupName, mode: SpecMode): fc.Arbitrary<KeySpec> => {
  const kind = GROUP_KIND[group];
  const plain: fc.Arbitrary<KeySpec>[] = [
    fc.constantFrom<KeySpec>({ t: 'none' }, { t: 'value' }),
    nameSpec(mode).map((n): KeySpec => ({ t: 'name', ...n })),
  ];
  if (mode === 'any') plain.push(fc.constant<KeySpec>({ t: 'junk' }));
  // `id:` under `priority` or `statusType` names nothing, whatever its id.
  const idKey = idSpec(kind ?? 'team', mode, mode === 'any' ? ['junk'] : []).map(
    (ref): KeySpec => ({ t: 'id', ref }),
  );
  return mode === 'any' || kind !== null ? fc.oneof(...plain, idKey) : fc.oneof(...plain);
};

const hiddenSpec = (mode: SpecMode): fc.Arbitrary<HiddenSpec> =>
  fc
    .constantFrom<GroupName>(
      'status',
      'assignee',
      'team',
      'label',
      'labelGroup',
      'priority',
      'statusType',
    )
    .chain((group) =>
      fc.record({
        group: fc.constant(group),
        labelGroup: idSpec('label', mode, []),
        keys: fc.array(keySpec(group, mode), { maxLength: 4 }),
      }),
    );

const groupingSpec = (mode: SpecMode): fc.Arbitrary<GroupingSpec> =>
  fc.oneof(
    fc
      .constantFrom<PlainGrouping>(
        'none',
        'status',
        'statusType',
        'assignee',
        'priority',
        'label',
        'team',
      )
      .map((plain): GroupingSpec => ({ plain })),
    idSpec('label', mode, []).map((labelGroup): GroupingSpec => ({ labelGroup })),
  );

const rawSpec = (mode: SpecMode): fc.Arbitrary<ViewSpec> =>
  fc.record({
    tree: treeSpec(mode),
    grouping: groupingSpec(mode),
    subGrouping: groupingSpec(mode),
    hidden: fc.array(hiddenSpec(mode), { maxLength: 4 }),
  });

/** Calls `fn` on every id and name slot in a fixed order; returns the spec with its results. */
function mapSlots(
  spec: ViewSpec,
  fn: (slot: IdSpec | NameSpec, index: number) => IdSpec | NameSpec,
): ViewSpec {
  let index = 0;
  const id = (s: IdSpec): IdSpec => fn(s, index++) as IdSpec;
  const name = (s: NameSpec): NameSpec => fn(s, index++) as NameSpec;
  const node = (n: NodeSpec): NodeSpec =>
    n.t === 'cond' ? { ...n, refs: n.refs.map(id) } : { ...n, kids: n.kids.map(node) };
  const grouping = (g: GroupingSpec): GroupingSpec =>
    'plain' in g ? g : { labelGroup: id(g.labelGroup) };
  return {
    tree: node(spec.tree),
    grouping: grouping(spec.grouping),
    subGrouping: grouping(spec.subGrouping),
    hidden: spec.hidden.map((h) => ({
      ...h,
      labelGroup: id(h.labelGroup),
      keys: h.keys.map((key): KeySpec => {
        if (key.t === 'id') return { t: 'id', ref: id(key.ref) };
        if (key.t === 'name') return { t: 'name', ...name({ of: key.of, name: key.name }) };
        return key;
      }),
    })),
  };
}

/**
 * Specs for a mode: `any` uses every variant; `valid` only values every actor sees and every scope
 * accepts; `oneHidden` is a valid spec with one value changed to DES's private one.
 */
export function specArb(mode: SpecMode): fc.Arbitrary<ViewSpec> {
  if (mode !== 'oneHidden') return rawSpec(mode);
  return fc.tuple(rawSpec('valid'), fc.nat(60)).map(([spec, pick]) => {
    let count = 0;
    mapSlots(spec, (slot, i) => {
      count = i + 1;
      return slot;
    });
    if (count === 0) return spec;
    const target = pick % count;
    return mapSlots(spec, (slot, i) => {
      if (i !== target) return slot;
      if ('variant' in slot) return slot.kind === 'user' ? slot : { ...slot, variant: 'private' };
      return { ...slot, name: 'private' };
    });
  });
}

// -- build --------------------------------------------------------------------------------------

const groupingOf = (spec: GroupingSpec, hide: Hide): ViewGrouping =>
  'plain' in spec ? spec.plain : { labelGroup: idOf(spec.labelGroup, hide) };

function filterOf(node: NodeSpec, hide: Hide): Filter {
  if (node.t === 'cond') {
    const values = node.refs.map((r) => idOf(r, hide));
    const value =
      node.op === 'exists'
        ? true
        : node.op === 'eq' || node.op === 'neq'
          ? (values[0] ?? '')
          : values;
    return { field: node.field, op: node.op, value };
  }
  const kids = node.kids.map((kid) => filterOf(kid, hide));
  return node.t === 'and' ? { and: kids } : { or: kids };
}

function keyText(key: KeySpec, hide: Hide): string {
  switch (key.t) {
    case 'id':
      return idKey(idOf(key.ref, hide));
    case 'name':
      return keyOfName(key, hide);
    case 'none':
      return 'none';
    case 'value':
      return 'value:3';
    case 'junk':
      return 'junk';
  }
}

export function groupKeyOf(entry: HiddenSpec, hide: Hide): string {
  return entry.group === 'labelGroup' ? `labelGroup:${idOf(entry.labelGroup, hide)}` : entry.group;
}

/** The values of a spec; `hide`: what an actor in neither private team can't see becomes unknown. */
export function build(spec: ViewSpec, hide: Hide): { filter: Filter; display: ViewState } {
  const grouping = groupingOf(spec.grouping, hide);
  let subGrouping = groupingOf(spec.subGrouping, hide);
  if (subGrouping !== 'none' && sameGrouping(subGrouping, grouping)) subGrouping = 'none';
  const hidden = new Map<string, string[]>();
  for (const entry of spec.hidden) {
    const key = groupKeyOf(entry, hide);
    hidden.set(key, [...(hidden.get(key) ?? []), ...entry.keys.map((k) => keyText(k, hide))]);
  }
  const display: ViewState = {
    ...DEFAULT_VIEW_STATE,
    grouping,
    subGrouping,
    hiddenColumns: Object.fromEntries(hidden),
  };
  return { filter: filterOf(spec.tree, hide), display };
}

// -- model --------------------------------------------------------------------------------------

export type PrivateTeam = 'DES' | 'HR';
export type ScopeName = 'workspace' | 'personal' | 'ENG' | 'DES' | 'HR';

/** What a value is for an actor, before the actor's teams are applied. */
type Val =
  | { readonly k: 'ok' }
  | { readonly k: 'unknown' }
  | { readonly k: 'private'; readonly teams: readonly PrivateTeam[] };

function idVal(spec: IdSpec): Val | undefined {
  switch (spec.variant) {
    case 'me':
      return undefined; // `me` names no row
    case 'public':
      return { k: 'ok' };
    case 'private':
      return { k: 'private', teams: ['DES'] };
    case 'privateHr':
      return { k: 'private', teams: ['HR'] };
    case 'unknown':
    case 'junk':
      return { k: 'unknown' };
  }
}

function nameVal(name: NameVariant): Val {
  switch (name) {
    case 'public':
    case 'both':
    case 'colon':
    case 'otherCategory':
      return { k: 'ok' };
    case 'private':
      return { k: 'private', teams: ['DES'] };
    case 'privateHr':
      return { k: 'private', teams: ['HR'] };
    case 'pair':
      return { k: 'private', teams: ['DES', 'HR'] };
    case 'unknown':
    case 'wrongCategory':
      return { k: 'unknown' };
  }
}

type RefRole = 'filterList' | 'filterScalar' | 'grouping' | 'groupKey' | 'key';

/** An id or name the check looks up, with the part of the value it sits in. */
interface Ref {
  readonly val: Val;
  readonly role: RefRole;
  /** The text of the `labelGroup:<id>` key a `groupKey` or `key` ref belongs to. */
  readonly groupKey: string | undefined;
}

function refsOf(spec: ViewSpec): Ref[] {
  const refs: Ref[] = [];
  const add = (val: Val | undefined, role: RefRole, groupKey?: string): void => {
    if (val !== undefined) refs.push({ val, role, groupKey });
  };
  const walk = (node: NodeSpec): void => {
    if (node.t !== 'cond') {
      node.kids.forEach(walk);
      return;
    }
    const role = node.op === 'in' || node.op === 'nin' ? 'filterList' : 'filterScalar';
    if (node.op !== 'exists') for (const r of node.refs) add(idVal(r), role);
  };
  walk(spec.tree);
  // A grouping equal to the other one is already none in the display, so it names nothing.
  const built = build(spec, false).display;
  if (typeof built.grouping !== 'string' && 'labelGroup' in spec.grouping) {
    add(idVal(spec.grouping.labelGroup), 'grouping');
  }
  if (typeof built.subGrouping !== 'string' && 'labelGroup' in spec.subGrouping) {
    add(idVal(spec.subGrouping.labelGroup), 'grouping');
  }
  // Entries with the same key text are one key of the display: its own ref counts once.
  const seen = new Set<string>();
  for (const entry of spec.hidden) {
    const groupKey = entry.group === 'labelGroup' ? groupKeyOf(entry, false) : undefined;
    if (groupKey !== undefined && !seen.has(groupKey)) {
      seen.add(groupKey);
      add(idVal(entry.labelGroup), 'groupKey', groupKey);
    }
    for (const key of entry.keys) {
      if (key.t === 'id') {
        // `id:` under `priority` or `statusType` names nothing, whatever its id.
        const loose = GROUP_KIND[entry.group] === null;
        add(loose ? { k: 'unknown' } : idVal(key.ref), 'key', groupKey);
      } else if (key.t === 'name') {
        add(nameVal(key.name), 'key', groupKey);
      } else if (key.t === 'junk') {
        add({ k: 'unknown' }, 'key', groupKey);
      }
    }
  }
  return refs;
}

const TEAM_ID: Record<PrivateTeam, string> = { DES: DES.id, HR: HR.id };

/** The private teams of `val` an actor in `member` sees; none means the actor sees nothing. */
const visibleTeams = (
  val: Extract<Val, { k: 'private' }>,
  member: readonly PrivateTeam[],
): PrivateTeam[] => val.teams.filter((team) => member.includes(team));

const unresolvable = (val: Val, member: readonly PrivateTeam[]): boolean =>
  val.k === 'unknown' || (val.k === 'private' && visibleTeams(val, member).length === 0);

export interface ModelProblem {
  readonly code: 'NOT_FOUND' | 'INVALID_INPUT';
  /** The private team the message names; `null` for NOT_FOUND. */
  readonly team: PrivateTeam | null;
}

/**
 * The answer §4.4 gives for a spec, an actor in `member` and a scope: step 1 (every id and name
 * resolves), then step 2 for a shared scope. Compare as a multiset: the order is the document's.
 */
export function modelProblems(
  spec: ViewSpec,
  member: readonly PrivateTeam[],
  scope: ScopeName,
): ModelProblem[] {
  const refs = refsOf(spec);
  const notFound = refs.filter((r) => unresolvable(r.val, member));
  if (notFound.length > 0) return notFound.map(() => ({ code: 'NOT_FOUND', team: null }));
  if (scope === 'personal') return [];
  const problems: ModelProblem[] = [];
  for (const { val } of refs) {
    if (val.k !== 'private') continue;
    const visible = visibleTeams(val, member);
    // A private team's own view may name it; no other scope may.
    if (scope !== 'workspace' && scope !== 'ENG' && visible.includes(scope)) continue;
    // The first by name: Design (DES) before People (HR).
    const named = (['DES', 'HR'] as const).find((team) => visible.includes(team) && team !== scope);
    problems.push({ code: 'INVALID_INPUT', team: named ?? null });
  }
  return problems;
}

/** The team id of a scope name, for the function under test. */
export const scopeTeamId = (scope: 'ENG' | PrivateTeam): string =>
  scope === 'ENG' ? ENG.id : TEAM_ID[scope];

/**
 * How many filter values and `hiddenColumns` keys a clean-up removes for an actor: each
 * unresolvable value of an `in` or `nin` condition, each unresolvable key, and each unresolvable
 * `labelGroup:<id>` key once (its own list goes with it and is not counted).
 */
export function modelRemoved(spec: ViewSpec, member: readonly PrivateTeam[]): number {
  const refs = refsOf(spec);
  const goneKeys = new Set(
    refs.filter((r) => r.role === 'groupKey' && unresolvable(r.val, member)).map((r) => r.groupKey),
  );
  let removed = 0;
  for (const ref of refs) {
    if (!unresolvable(ref.val, member)) continue;
    if (ref.role === 'filterList' || ref.role === 'groupKey') removed += 1;
    else if (ref.role === 'key' && !goneKeys.has(ref.groupKey)) removed += 1;
  }
  return removed;
}

/** Whether a grouping of the spec is a label group the actor can't resolve. */
export function modelGroupingGone(spec: GroupingSpec, member: readonly PrivateTeam[]): boolean {
  if ('plain' in spec) return false;
  const val = idVal(spec.labelGroup);
  return val !== undefined && unresolvable(val, member);
}
