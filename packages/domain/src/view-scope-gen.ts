/**
 * Generators for the scope check's property tests (PLAN-021 S2): a filter and a display whose ids
 * and names come from {public, private-only, both, unknown, containing `:`}, in lower and upper
 * case, covering every id kind, label groups in both groupings and every `hiddenColumns` grouping.
 * `build` makes the values from a spec, and `refStates` is the independent model: it reads the
 * spec, never the function under test. Test support only: nothing exports it.
 */
import fc from 'fast-check';
import type { Filter } from './filter/index.js';
import { DES, ENG, UNKNOWN, USERS, uid } from './view-scope-world.js';
import {
  DEFAULT_VIEW_STATE,
  sameGrouping,
  type ViewGrouping,
  type ViewState,
} from './view-state.js';
import { idKey, labelNameKey, namedStatusKey } from './view-state-keys.js';

export type Variant = 'public' | 'private' | 'unknown';
export type IdKind = 'team' | 'status' | 'label' | 'user';
export type NameVariant = Variant | 'both' | 'colon';

export interface IdSpec {
  readonly kind: IdKind;
  readonly variant: Variant;
  readonly upper: boolean;
}

const ID: Record<IdKind, Record<Variant, string>> = {
  team: { public: ENG.id, private: DES.id, unknown: UNKNOWN.team },
  status: { public: uid(10), private: uid(15), unknown: UNKNOWN.status },
  label: { public: uid(20), private: uid(22), unknown: UNKNOWN.label },
  // A user is never private: users are in `workspace`.
  user: { public: USERS[0] ?? '', private: UNKNOWN.user, unknown: UNKNOWN.user },
};

const HIDDEN_AS: Record<IdKind, string> = {
  team: uid(94),
  status: uid(95),
  label: uid(96),
  user: UNKNOWN.user,
};

const STATUS_NAME: Record<NameVariant, string> = {
  public: 'Doing',
  both: 'Review',
  colon: "Won't fix: later",
  private: 'Only DES',
  unknown: 'Nowhere',
};
const LABEL_NAME: Record<NameVariant, string> = {
  public: 'Bug',
  both: 'Shared',
  colon: 'Ticket: p2',
  private: 'Bug: p1',
  unknown: 'Gone',
};

const hideName = (variant: NameVariant, hide: boolean): NameVariant =>
  hide && variant === 'private' ? 'unknown' : variant;

/** The id text of a spec; `hide` turns what the actor can't see into an unknown id. */
export function idOf(spec: IdSpec, hide: boolean): string {
  // A different unknown id for each private one, so two keys never collapse into one and the
  // shape of the value (and so every path) stays the same.
  const id =
    hide && spec.variant === 'private' ? HIDDEN_AS[spec.kind] : ID[spec.kind][spec.variant];
  return spec.upper ? id.toUpperCase() : id;
}

const variant = fc.constantFrom<Variant>('public', 'private', 'unknown');
const nameVariant = fc.constantFrom<NameVariant>('public', 'both', 'colon', 'private', 'unknown');

export const idSpec = (kind: IdKind): fc.Arbitrary<IdSpec> =>
  fc
    .record({ kind: fc.constant(kind), variant, upper: fc.boolean() })
    .map((spec) =>
      kind === 'user' && spec.variant === 'private'
        ? { ...spec, variant: 'unknown' as const }
        : spec,
    );

const FILTER_FIELDS = [
  { field: 'team', kind: 'team' },
  { field: 'status', kind: 'status' },
  { field: 'labels', kind: 'label' },
  { field: 'assignee', kind: 'user' },
  { field: 'creator', kind: 'user' },
] as const;

export interface CondSpec {
  readonly field: string;
  readonly op: 'in' | 'nin' | 'eq' | 'neq';
  readonly refs: readonly IdSpec[];
}

const condSpec: fc.Arbitrary<CondSpec> = fc
  .constantFrom(...FILTER_FIELDS)
  .chain(({ field, kind }) =>
    fc.record({
      field: fc.constant<string>(field),
      op: fc.constantFrom<'in' | 'nin' | 'eq' | 'neq'>('in', 'nin', 'eq', 'neq'),
      refs: fc.array(idSpec(kind), { minLength: 1, maxLength: 3 }),
    }),
  );

type GroupName =
  'status' | 'assignee' | 'team' | 'label' | 'labelGroup' | 'priority' | 'statusType';
const GROUP_KIND: Record<GroupName, IdKind | null> = {
  status: 'status',
  assignee: 'user',
  team: 'team',
  label: 'label',
  labelGroup: 'label',
  priority: null,
  statusType: null,
};

export type KeySpec =
  | { readonly t: 'id'; readonly ref: IdSpec }
  | { readonly t: 'status' | 'label'; readonly name: NameVariant }
  | { readonly t: 'none' | 'value' | 'junk' };

export interface HiddenSpec {
  readonly group: GroupName;
  /** The label group of a `labelGroup:<id>` key. */
  readonly labelGroup: IdSpec;
  readonly keys: readonly KeySpec[];
}

const keySpec = (group: GroupName): fc.Arbitrary<KeySpec> => {
  const kind = GROUP_KIND[group];
  const plain: fc.Arbitrary<KeySpec>[] = [
    fc.constantFrom<KeySpec>({ t: 'none' }, { t: 'value' }, { t: 'junk' }),
    nameVariant.map((name): KeySpec => ({ t: 'status', name })),
    nameVariant.map((name): KeySpec => ({ t: 'label', name })),
  ];
  return kind === null
    ? fc.oneof(...plain)
    : fc.oneof(
        ...plain,
        idSpec(kind).map((ref): KeySpec => ({ t: 'id', ref })),
      );
};

const hiddenSpec: fc.Arbitrary<HiddenSpec> = fc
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
      labelGroup: idSpec('label'),
      keys: fc.array(keySpec(group), { maxLength: 4 }),
    }),
  );

type PlainGrouping = 'none' | 'status' | 'statusType' | 'assignee' | 'priority' | 'label' | 'team';

export type GroupingSpec = { readonly plain: PlainGrouping } | { readonly labelGroup: IdSpec };

const groupingSpec: fc.Arbitrary<GroupingSpec> = fc.oneof(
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
  idSpec('label').map((labelGroup): GroupingSpec => ({ labelGroup })),
);

export interface ViewSpec {
  readonly conds: readonly CondSpec[];
  /** How many `or`/`and` wrappers surround the conditions (nested trees). */
  readonly depth: number;
  readonly grouping: GroupingSpec;
  readonly subGrouping: GroupingSpec;
  readonly hidden: readonly HiddenSpec[];
}

export const viewSpec: fc.Arbitrary<ViewSpec> = fc.record({
  conds: fc.array(condSpec, { maxLength: 4 }),
  depth: fc.integer({ min: 0, max: 3 }),
  grouping: groupingSpec,
  subGrouping: groupingSpec,
  hidden: fc.array(hiddenSpec, { maxLength: 4 }),
});

const groupingOf = (spec: GroupingSpec, hide: boolean): ViewGrouping =>
  'plain' in spec ? spec.plain : { labelGroup: idOf(spec.labelGroup, hide) };

function filterOf(spec: ViewSpec, hide: boolean): Filter {
  let node: Filter = {
    and: spec.conds.map((c): Filter => ({
      field: c.field,
      op: c.op,
      value:
        c.op === 'eq' || c.op === 'neq'
          ? idOf(c.refs[0] as IdSpec, hide)
          : c.refs.map((r) => idOf(r, hide)),
    })),
  };
  for (let i = 0; i < spec.depth; i++) node = i % 2 === 0 ? { or: [node] } : { and: [node] };
  return node;
}

function keyText(key: KeySpec, hide: boolean): string {
  switch (key.t) {
    case 'id':
      return idKey(idOf(key.ref, hide));
    case 'status':
      return namedStatusKey('started', STATUS_NAME[hideName(key.name, hide)]);
    case 'label':
      return labelNameKey(LABEL_NAME[hideName(key.name, hide)]);
    case 'none':
      return 'none';
    case 'value':
      return 'value:3';
    case 'junk':
      return 'junk';
  }
}

/** The values of a spec; `hide`: what the actor can't see (private-only) becomes unknown. */
export function build(spec: ViewSpec, hide: boolean): { filter: Filter; display: ViewState } {
  const grouping = groupingOf(spec.grouping, hide);
  let subGrouping = groupingOf(spec.subGrouping, hide);
  if (subGrouping !== 'none' && sameGrouping(subGrouping, grouping)) subGrouping = 'none';
  const hidden = new Map<string, string[]>();
  for (const entry of spec.hidden) {
    const group =
      entry.group === 'labelGroup' ? `labelGroup:${idOf(entry.labelGroup, hide)}` : entry.group;
    hidden.set(group, [
      ...(hidden.get(group) ?? []),
      ...entry.keys.map((key) => keyText(key, hide)),
    ]);
  }
  const display: ViewState = {
    ...DEFAULT_VIEW_STATE,
    grouping,
    subGrouping,
    hiddenColumns: Object.fromEntries(hidden),
  };
  return { filter: filterOf(spec, hide), display };
}

/** What the actor's view of each value is, read from the spec alone. */
export type RefState = 'ok' | 'private' | 'unknown';

const ofVariant = (v: Variant): RefState => (v === 'public' ? 'ok' : v);
const ofName = (v: NameVariant): RefState =>
  v === 'private' ? 'private' : v === 'unknown' ? 'unknown' : 'ok';

/**
 * The simple model: the state of every id and name the spec writes. After `build`, the sub-
 * grouping equal to the grouping is replaced by none, so that one is left out here too.
 */
export function refStates(spec: ViewSpec): RefState[] {
  const states: RefState[] = [];
  for (const c of spec.conds) {
    const refs = c.op === 'eq' || c.op === 'neq' ? c.refs.slice(0, 1) : c.refs;
    for (const r of refs) states.push(ofVariant(r.variant));
  }
  const grouping = build(spec, false).display;
  if (typeof grouping.grouping !== 'string' && 'labelGroup' in spec.grouping) {
    states.push(ofVariant(spec.grouping.labelGroup.variant));
  }
  if (typeof grouping.subGrouping !== 'string' && 'labelGroup' in spec.subGrouping) {
    states.push(ofVariant(spec.subGrouping.labelGroup.variant));
  }
  for (const entry of spec.hidden) {
    if (entry.group === 'labelGroup') states.push(ofVariant(entry.labelGroup.variant));
    for (const key of entry.keys) {
      if (key.t === 'id') {
        states.push(ofVariant(key.ref.variant));
      } else if (key.t === 'status' || key.t === 'label') {
        states.push(ofName(key.name));
      } else if (key.t === 'junk') {
        states.push('unknown');
      }
    }
  }
  return states;
}
