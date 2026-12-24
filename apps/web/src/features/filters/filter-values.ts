// What a filter chip offers and how it reads (SPEC-021 §3.2 items 4, 5 and 7). Pure. Everything is
// built from `FilterLookups`, which the host reads from the replica only: the replica holds what
// the user may see, so a private team they aren't in has no row here and never reaches a choice, a
// count or a message. A chip keeps ids (D13); a name is looked up each time it is shown, so an id
// that can't be found reads "Unknown …", never an older name (§3.3 item 3).
import {
  CYCLE_REF_WORDS,
  estimateValues,
  isCycleWord,
  formatEstimate,
  PRIORITIES,
  STATUS_CATEGORIES,
  type Chip,
  type ChipValue,
  type ColorHue,
  type CycleRefWord,
  type CycleState,
  type EstimateConfig,
  type Filter,
  type StatusCategory,
} from '@surface/domain';

export interface FilterLookups {
  /** The viewer's id: "Me" is stored as `me`. */
  readonly me: string | null;
  readonly teams: readonly {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly estimate: EstimateConfig;
  }[];
  readonly statuses: readonly {
    readonly id: string;
    readonly teamId: string;
    readonly name: string;
    readonly category: StatusCategory;
    readonly position: string;
    readonly color: ColorHue;
  }[];
  readonly labels: readonly {
    readonly id: string;
    readonly teamId: string | null;
    readonly name: string;
    readonly color: ColorHue;
    readonly parentId: string | null;
    readonly isGroup: boolean;
    readonly archived: boolean;
  }[];
  readonly users: readonly {
    readonly id: string;
    readonly name: string;
    readonly active: boolean;
  }[];
  /** M3 (SPEC-033, SPEC-032). Optional: a caller that holds none offers none. Live projects only. */
  readonly projects?: readonly { readonly id: string; readonly name: string }[];
  readonly cycles?: readonly {
    readonly id: string;
    readonly teamId: string;
    readonly number: number;
    /** `cycleDisplayName`. */
    readonly name: string;
    readonly state: CycleState;
  }[];
  readonly milestones?: readonly {
    readonly id: string;
    readonly projectId: string;
    readonly name: string;
    readonly sortOrder: string;
  }[];
}

/** The filterable properties of M2 (§3.2 item 4), in the menu's order. */
export const FILTER_PROPERTIES = [
  'status',
  'priority',
  'assignee',
  'creator',
  'labels',
  'project',
  'cycle',
  'milestone',
  'parent',
  'blocked',
  'estimate',
  'dueDate',
  'createdAt',
  'updatedAt',
  'startedAt',
  'completedAt',
  'canceledAt',
  'team',
  'title',
] as const;
export type FilterProperty = (typeof FILTER_PROPERTIES)[number];

/** Linear's names for the properties. */
export const PROPERTY_NAMES: Readonly<Record<FilterProperty, string>> = {
  status: 'Status',
  priority: 'Priority',
  assignee: 'Assignee',
  creator: 'Created by',
  labels: 'Labels',
  project: 'Project',
  cycle: 'Cycle',
  milestone: 'Milestone',
  parent: 'Parent issue',
  blocked: 'Blocked',
  estimate: 'Estimate',
  dueDate: 'Due date',
  createdAt: 'Created date',
  updatedAt: 'Updated date',
  startedAt: 'Started date',
  completedAt: 'Completed date',
  canceledAt: 'Canceled date',
  team: 'Team',
  title: 'Title',
};

/** One thing a picker offers: the values it stores, and its place in the list. */
export interface Choice {
  /** Unique within one picker. */
  readonly id: string;
  readonly label: string;
  /** What choosing it stores. A status or label name stores the ids of every same-named one. */
  readonly values: readonly ChipValue[];
  /** "No assignee" and friends: the `exists` choice. Stores no value. */
  readonly noValue?: true;
  readonly group?: string;
  readonly keywords?: string;
}

const allTeamIds = (lookups: FilterLookups): string[] => lookups.teams.map((team) => team.id);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Teams a view may name. A team list passes its own team; a multi-team view its candidates. */
function teamsIn(lookups: FilterLookups, teamIds: readonly string[]) {
  return lookups.teams.filter((team) => teamIds.includes(team.id));
}

/** Statuses of the teams by name (§3.2 item 7): one choice per name, holding every id. */
export function statusChoices(lookups: FilterLookups, teamIds: readonly string[]): Choice[] {
  const wanted = lookups.statuses
    .filter((s) => teamIds.includes(s.teamId))
    .sort(
      (a, b) =>
        STATUS_CATEGORIES.indexOf(a.category) - STATUS_CATEGORIES.indexOf(b.category) ||
        byText(a.position, b.position) ||
        byText(a.id, b.id),
    );
  const byName = new Map<string, string[]>();
  for (const status of wanted)
    byName.set(status.name, [...(byName.get(status.name) ?? []), status.id]);
  return [...byName].map(([name, ids]) => ({ id: `status:${name}`, label: name, values: ids }));
}

export function priorityChoices(): Choice[] {
  return PRIORITIES.map((p) => ({
    id: `priority:${String(p.value)}`,
    label: p.label,
    values: [p.value],
  }));
}

/** "No assignee", Me, then active users by name. */
export function assigneeChoices(lookups: FilterLookups): Choice[] {
  return [
    { id: 'assignee:none', label: 'No assignee', values: [], noValue: true },
    ...meAndUsers(lookups, (u) => u.active),
  ];
}

/** Me, then users, deactivated ones included (§3.2 item 4: they created issues). */
export function creatorChoices(lookups: FilterLookups): Choice[] {
  return meAndUsers(lookups, () => true);
}

function meAndUsers(
  lookups: FilterLookups,
  keep: (user: FilterLookups['users'][number]) => boolean,
): Choice[] {
  const me = lookups.me === null ? undefined : lookups.users.find((u) => u.id === lookups.me);
  const others = lookups.users
    .filter((u) => u.id !== lookups.me && keep(u))
    .sort((a, b) => a.name.localeCompare(b.name) || byText(a.id, b.id));
  return [
    ...(me === undefined
      ? []
      : [{ id: 'user:me', label: 'Me', values: ['me'], keywords: me.name }]),
    ...others.map((u) => ({ id: `user:${u.id}`, label: u.name, values: [u.id] })),
  ];
}

/**
 * "No labels", each label by name (teams' same-named labels are one choice), and each label group
 * as a whole under "Label groups" (§3.2 items 4 and 7).
 */
export function labelChoices(lookups: FilterLookups, teamIds: readonly string[]): Choice[] {
  const visible = lookups.labels.filter(
    (l) => !l.archived && (l.teamId === null || teamIds.includes(l.teamId)),
  );
  const groups = new Map(visible.filter((l) => l.isGroup).map((l) => [l.id, l]));
  const byName = new Map<string, { ids: string[]; group: string | undefined }>();
  for (const label of visible.filter((l) => !l.isGroup)) {
    const group = label.parentId === null ? undefined : groups.get(label.parentId)?.name;
    const key = `${group ?? ''}\u0000${label.name}`;
    const entry = byName.get(key) ?? { ids: [], group };
    entry.ids.push(label.id);
    byName.set(key, entry);
  }
  const named = [...byName]
    .map(([key, entry]) => ({ name: key.slice(key.indexOf('\u0000') + 1), ...entry }))
    .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || a.name.localeCompare(b.name));
  // A group of the same name in several teams is one choice holding all its labels' ids.
  const groupIds = new Map<string, string[]>();
  for (const group of groups.values()) {
    const members = visible.filter((l) => l.parentId === group.id && !l.isGroup).map((l) => l.id);
    if (members.length > 0)
      groupIds.set(group.name, [...(groupIds.get(group.name) ?? []), ...members]);
  }
  return [
    { id: 'labels:none', label: 'No labels', values: [], noValue: true },
    ...named.map((entry) => ({
      // Percent-encoded, so ":" in a group or a label name can't make two ids alike (group "a:b"
      // with "c" against group "a" with "b:c"). Ids are DOM ids and `aria-activedescendant`
      // values (a NUL, as the grouping key uses, isn't safe there) and are never split.
      id: `label:${encodeURIComponent(entry.group ?? '')}:${encodeURIComponent(entry.name)}`,
      label: entry.name,
      values: entry.ids,
      ...(entry.group === undefined ? {} : { group: entry.group }),
    })),
    ...[...groupIds].map(([name, ids]) => ({
      id: `label-group:${encodeURIComponent(name)}`,
      label: `${name} (all labels)`,
      values: ids,
      group: 'Label groups',
    })),
  ];
}

/**
 * What a number is called across the teams in scope. SPEC-021 §3.2 item 4 says only "the view's
 * scale values", so when two teams' scales name one number differently (2 is "S" on a T-shirt
 * scale and "2" on Fibonacci) the choice and the chip use the plain number: it is true for every
 * team (PLAN-021 S13 choice). One name when every scale that has the number agrees.
 */
export function estimateName(
  lookups: FilterLookups,
  teamIds: readonly string[],
  value: number,
): string {
  const names = new Set(
    teamsIn(lookups, teamIds)
      .filter((team) => estimateValues(team.estimate).includes(value))
      .map((team) => formatEstimate(team.estimate, value)),
  );
  const [only] = names;
  return names.size === 1 && only !== undefined ? only : String(value);
}

/** "No estimate" and the scale values of the teams, once each. */
export function estimateChoices(lookups: FilterLookups, teamIds: readonly string[]): Choice[] {
  const seen = new Set<number>();
  const choices: Choice[] = [];
  for (const team of teamsIn(lookups, teamIds)) {
    for (const value of estimateValues(team.estimate)) {
      if (seen.has(value)) continue;
      seen.add(value);
      choices.push({
        id: `estimate:${String(value)}`,
        label: estimateName(lookups, teamIds, value),
        values: [value],
      });
    }
  }
  if (choices.length === 0) return [];
  return [{ id: 'estimate:none', label: 'No estimate', values: [], noValue: true }, ...choices];
}

export function teamChoices(lookups: FilterLookups, teamIds: readonly string[]): Choice[] {
  return teamsIn(lookups, teamIds)
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((t) => ({ id: `team:${t.id}`, label: t.key, values: [t.id], keywords: t.name }));
}

// ---- Projects, cycles and milestones (M3) ------------------------------------------------

const CYCLE_WORD_NAMES: Readonly<Record<CycleRefWord, string>> = {
  current: 'Current cycle',
  next: 'Next cycle',
  previous: 'Previous cycle',
};

/** Projects by name, after "No project". Any live project the replica holds may be filtered on. */
export function projectChoices(lookups: FilterLookups): Choice[] {
  const projects = [...(lookups.projects ?? [])].sort(
    (a, b) => a.name.localeCompare(b.name) || byText(a.id, b.id),
  );
  if (projects.length === 0) return [];
  return [
    { id: 'project:none', label: 'No project', values: [], noValue: true },
    ...projects.map((p) => ({ id: `project:${p.id}`, label: p.name, values: [p.id] })),
  ];
}

/** The cycles of the page's teams: a team key goes first when the page holds several teams. */
function cyclesIn(lookups: FilterLookups, teamIds: readonly string[]) {
  return (lookups.cycles ?? []).filter((cycle) => teamIds.includes(cycle.teamId));
}

function cycleLabel(
  cycle: NonNullable<FilterLookups['cycles']>[number],
  lookups: FilterLookups,
  teamIds: readonly string[],
): string {
  if (teamIds.length < 2) return cycle.name;
  const key = lookups.teams.find((t) => t.id === cycle.teamId)?.key;
  return key === undefined ? cycle.name : `${key} ${cycle.name}`;
}

/** Current first, then upcoming (soonest first), then past (latest first): the grouping's order. */
const CYCLE_STATE_RANK: Readonly<Record<CycleState, number>> = {
  active: 0,
  closing: 0,
  upcoming: 1,
  completed: 2,
};

/**
 * "No cycle", the three moving cycles (`current`, `next`, `previous`, which follow the teams'
 * cycles as they roll, SPEC-032 §6), then each cycle of the page's teams.
 */
export function cycleChoices(lookups: FilterLookups, teamIds: readonly string[]): Choice[] {
  const cycles = cyclesIn(lookups, teamIds).sort(
    (a, b) =>
      CYCLE_STATE_RANK[a.state] - CYCLE_STATE_RANK[b.state] ||
      (a.state === 'completed' ? b.number - a.number : a.number - b.number) ||
      byText(a.id, b.id),
  );
  if (cycles.length === 0) return [];
  return [
    { id: 'cycle:none', label: 'No cycle', values: [], noValue: true },
    ...CYCLE_REF_WORDS.map((word) => ({
      id: `cycle:${word}`,
      label: CYCLE_WORD_NAMES[word],
      values: [word],
    })),
    ...cycles.map((cycle) => ({
      id: `cycle:${cycle.id}`,
      label: cycleLabel(cycle, lookups, teamIds),
      values: [cycle.id],
    })),
  ];
}

/** Milestones under their project's name, in the project's order. */
export function milestoneChoices(lookups: FilterLookups): Choice[] {
  const projects = new Map((lookups.projects ?? []).map((p) => [p.id, p.name]));
  const milestones = (lookups.milestones ?? [])
    .filter((m) => projects.has(m.projectId))
    .sort(
      (a, b) =>
        (projects.get(a.projectId) ?? '').localeCompare(projects.get(b.projectId) ?? '') ||
        byText(a.sortOrder, b.sortOrder) ||
        byText(a.id, b.id),
    );
  if (milestones.length === 0) return [];
  return [
    { id: 'milestone:none', label: 'No milestone', values: [], noValue: true },
    ...milestones.map((m) => ({
      id: `milestone:${m.id}`,
      label: m.name,
      values: [m.id],
      group: projects.get(m.projectId) ?? '',
      keywords: projects.get(m.projectId) ?? '',
    })),
  ];
}

export function dueDateChoices(): Choice[] {
  return [{ id: 'dueDate:none', label: 'No due date', values: [], noValue: true }];
}

/** The choices of a values property. */
export function choicesFor(
  property: FilterProperty,
  lookups: FilterLookups,
  teamIds: readonly string[],
): Choice[] {
  switch (property) {
    case 'status':
      return statusChoices(lookups, teamIds);
    case 'priority':
      return priorityChoices();
    case 'assignee':
      return assigneeChoices(lookups);
    case 'creator':
      return creatorChoices(lookups);
    case 'labels':
      return labelChoices(lookups, teamIds);
    case 'estimate':
      return estimateChoices(lookups, teamIds);
    case 'team':
      return teamChoices(lookups, teamIds);
    case 'dueDate':
      return dueDateChoices();
    case 'project':
      return projectChoices(lookups);
    case 'cycle':
      return cycleChoices(lookups, teamIds);
    case 'milestone':
      return milestoneChoices(lookups);
    case 'parent':
      return [{ id: 'parent:none', label: 'No parent issue', values: [], noValue: true }];
    case 'blocked':
      return [{ id: 'blocked:yes', label: 'Yes', values: [], noValue: true }];
    case 'createdAt':
    case 'updatedAt':
    case 'startedAt':
    case 'completedAt':
    case 'canceledAt':
    case 'title':
      return [];
  }
}

/** A choice is selected when the chip holds any of its ids (or its "no value" flag). */
export function isSelected(chip: Chip | undefined, choice: Choice): boolean {
  if (chip === undefined || (chip.kind !== 'values' && chip.kind !== 'all')) return false;
  if (choice.noValue === true) return chip.kind === 'values' && chip.noValue;
  return choice.values.some((v) => chip.values.some((held) => held === v));
}

/**
 * The ids a chip holds that no choice covers now: a label archived, a status deleted, a team the
 * user left. Applying a picker keeps them, so editing never drops what the user didn't touch
 * (they read "Unknown …" in the chip until the user removes them).
 */
export function keptValues(chip: Chip | undefined, choices: readonly Choice[]): ChipValue[] {
  if (chip === undefined || (chip.kind !== 'values' && chip.kind !== 'all')) return [];
  const covered = new Set(choices.flatMap((c) => c.values));
  return chip.values.filter((v) => !covered.has(v));
}

/**
 * The chip for the picked choices. `previous` is the chip being edited: it keeps its operator and
 * the values no choice covers. Returns `undefined` when nothing is picked, so no unfinished chip
 * is ever built (see `settleChips`).
 */
export function chipFromChoices(
  property: FilterProperty,
  picked: readonly Choice[],
  choices: readonly Choice[],
  previous?: Chip,
): Chip | undefined {
  const values: ChipValue[] = [];
  for (const choice of picked) {
    for (const value of choice.values) if (!values.includes(value)) values.push(value);
  }
  for (const value of keptValues(previous, choices))
    if (!values.includes(value)) values.push(value);
  const noValue = picked.some((c) => c.noValue === true);
  if (values.length === 0 && !noValue) return undefined;
  if (previous?.kind === 'all' && property === 'labels' && !noValue) {
    return { kind: 'all', field: 'labels', values: values.map(String) };
  }
  if (!isValueProperty(property)) return undefined;
  return {
    kind: 'values',
    field: property,
    negate: previous?.kind === 'values' ? previous.negate : false,
    noValue,
    values,
  };
}

function isValueProperty(
  property: FilterProperty,
): property is Extract<
  FilterProperty,
  | 'status'
  | 'priority'
  | 'assignee'
  | 'creator'
  | 'labels'
  | 'estimate'
  | 'team'
  | 'dueDate'
  | 'project'
  | 'cycle'
  | 'milestone'
  | 'parent'
  | 'blocked'
> {
  return !['title', 'createdAt', 'updatedAt', 'startedAt', 'completedAt', 'canceledAt'].includes(
    property,
  );
}

// ---- Dates ---------------------------------------------------------------------------------

/** A relative date choice: the operator and the duration it stores, and its name. */
export interface DateChoice {
  readonly id: string;
  /** Sentence case; made by `relativeDateName` from the operator and the value, so the chip says the same. */
  readonly label: string;
  /** A SPEC-003 §7.4 duration from today (due date) or now (instants); negative is past. */
  readonly value: string;
  readonly op: 'before' | 'after';
}

const DURATION = /^([+-]?)P(\d+)([DW])$/;

/** A duration like `P1W` or `-P3D` (not a calendar day or an instant). */
export const isRelativeDate = (value: string): boolean => /^[+-]?P/.test(value);

const amountText = (count: number, unit: 'D' | 'W'): string => {
  const word = unit === 'W' ? 'week' : 'day';
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
};

/**
 * The name of a relative date filter, worked out from its operator and value alone, so the menu,
 * the chip, a reload, a link and a saved view all say the same. It is exact about the days: the
 * boundary day is never included (`lt` is before it, `gt` is after it). Lowercase, in SPEC-021
 * §3.2 item 4's words (the user's choice for now, 2026-12-01; Linear not checked):
 * `lt P0D` overdue, `lt P1D` today or earlier, `gt P0D` after today, `gt P1D` after tomorrow,
 * `lt P1W` before 1 week from now, `gt -P1W` after 1 week ago. Names for every other pair are
 * made the same way (plan choice): "before yesterday", "after 3 days ago", "before 2 weeks from
 * now". A value this cannot read is shown as it is: "after P1M".
 */
export function relativeDateName(
  field: 'dueDate' | 'createdAt' | 'updatedAt' | 'startedAt' | 'completedAt' | 'canceledAt',
  op: 'before' | 'after',
  value: string,
): string {
  const match = DURATION.exec(value);
  if (match === null) return `${op} ${value}`;
  const [, sign, digits, unit] = match;
  const count = Number(digits);
  const dayUnit = unit === 'W' ? 'W' : 'D';
  const days = dayUnit === 'W' ? count * 7 : count;
  const past = sign === '-';
  if (field === 'dueDate') {
    // A day field has no "now": 0 is today and 1 is tomorrow, and the two special names are the
    // pairs the menu offers ("today or earlier" is "before tomorrow", which includes overdue).
    if (days === 0) return op === 'before' ? 'overdue' : 'after today';
    if (!past && dayUnit === 'D' && count === 1) {
      return op === 'before' ? 'today or earlier' : 'after tomorrow';
    }
    if (past && dayUnit === 'D' && count === 1) return `${op} yesterday`;
  }
  if (days === 0) return `${op} now`;
  return `${op} ${amountText(count, dayUnit)} ${past ? 'ago' : 'from now'}`;
}

const sentenceCase = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const choice = (
  id: string,
  field: 'dueDate' | 'createdAt',
  op: 'before' | 'after',
  value: string,
): DateChoice => ({ id, op, value, label: sentenceCase(relativeDateName(field, op, value)) });

/**
 * §3.2 item 4: due date's choices, named by what they match (the user's choice for now,
 * 2026-12-01). A chip has only "before" and "after" (S1's grammar), so each choice stores its own
 * operator and day, and the names say whether the boundary day is in: "Today or earlier" includes
 * overdue issues, "After today" starts tomorrow. Choosing one in an existing chip uses its operator.
 */
export const DUE_DATE_CHOICES: readonly DateChoice[] = [
  choice('overdue', 'dueDate', 'before', 'P0D'),
  choice('today-or-earlier', 'dueDate', 'before', 'P1D'),
  choice('after-today', 'dueDate', 'after', 'P0D'),
  choice('before-1-week-from-now', 'dueDate', 'before', 'P1W'),
  choice('after-1-week-ago', 'dueDate', 'after', '-P1W'),
];

/** Created, updated, started, completed and canceled dates: durations back from now, "after". */
export const INSTANT_DATE_CHOICES: readonly DateChoice[] = [
  choice('after-1-day-ago', 'createdAt', 'after', '-P1D'),
  choice('after-3-days-ago', 'createdAt', 'after', '-P3D'),
  choice('after-1-week-ago', 'createdAt', 'after', '-P1W'),
  choice('after-2-weeks-ago', 'createdAt', 'after', '-P2W'),
  // "1 month ago" in SPEC-021 is 30 days, and so on: the names say the days they match.
  choice('after-30-days-ago', 'createdAt', 'after', '-P30D'),
  choice('after-90-days-ago', 'createdAt', 'after', '-P90D'),
  choice('after-182-days-ago', 'createdAt', 'after', '-P182D'),
  choice('after-365-days-ago', 'createdAt', 'after', '-P365D'),
];

export const isDateProperty = (
  property: FilterProperty,
): property is 'dueDate' | 'createdAt' | 'updatedAt' | 'startedAt' | 'completedAt' | 'canceledAt' =>
  ['dueDate', 'createdAt', 'updatedAt', 'startedAt', 'completedAt', 'canceledAt'].includes(
    property,
  );

export function dateChoices(property: FilterProperty): readonly DateChoice[] {
  return property === 'dueDate' ? DUE_DATE_CHOICES : INSTANT_DATE_CHOICES;
}

/** The id of the choice a date chip is, by operator **and** value, or `null` (a custom date). */
export function selectedDateChoice(
  property: FilterProperty,
  chip: Chip | undefined,
): string | null {
  if (chip?.kind !== 'date' || chip.field !== property) return null;
  return dateChoices(property).find((c) => c.op === chip.op && c.value === chip.value)?.id ?? null;
}

/** A calendar day the user typed (`YYYY-MM-DD`) as the value a date chip stores. */
export function customDateValue(property: FilterProperty, day: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split('-').map(Number);
  if (year === undefined || month === undefined || date === undefined) return undefined;
  // `new Date(y, m, d)` reads years 0 to 99 as 1900 to 1999 (so "0050-01-01" became 1950), and
  // rolls "2026-02-31" over to March. `setFullYear` keeps the year, and the round trip refuses a
  // day that does not exist.
  const instant = new Date(0);
  instant.setHours(0, 0, 0, 0);
  instant.setFullYear(year, month - 1, date);
  const real =
    instant.getFullYear() === year &&
    instant.getMonth() === month - 1 &&
    instant.getDate() === date;
  if (!real || year < 1) return undefined;
  if (property === 'dueDate') return day;
  // Local midnight of the viewer's day, as the UTC instant the filter compares.
  return instant.toISOString();
}

// ---- Reading a chip ---------------------------------------------------------------------

export interface ChipText {
  readonly property: string;
  readonly operator: string;
  readonly values: string;
  /** "Assignee is Ada": the chip's name for assistive technology and announcements. */
  readonly name: string;
  /** Some id has no row: the text says "Unknown …". */
  readonly unknown: boolean;
}

const UNKNOWN: Readonly<Record<FilterProperty, string>> = {
  status: 'Unknown status',
  priority: 'Unknown priority',
  assignee: 'Unknown user',
  creator: 'Unknown user',
  labels: 'Unknown label',
  project: 'Unknown project',
  cycle: 'Unknown cycle',
  milestone: 'Unknown milestone',
  parent: 'Unknown issue',
  blocked: 'Unknown',
  estimate: 'Unknown estimate',
  dueDate: 'Unknown date',
  createdAt: 'Unknown date',
  updatedAt: 'Unknown date',
  startedAt: 'Unknown date',
  completedAt: 'Unknown date',
  canceledAt: 'Unknown date',
  team: 'Unknown team',
  title: 'Unknown',
};

function nameOfValue(
  property: FilterProperty,
  value: ChipValue,
  lookups: FilterLookups,
  teamIds: readonly string[],
): string | undefined {
  switch (property) {
    case 'status':
      return lookups.statuses.find((s) => s.id === value)?.name;
    case 'priority':
      return PRIORITIES.find((p) => p.value === value)?.label;
    case 'assignee':
    case 'creator':
      if (value === 'me') return 'Me';
      return lookups.users.find((u) => u.id === value)?.name;
    case 'labels':
      return lookups.labels.find((l) => l.id === value)?.name;
    case 'estimate': {
      if (typeof value !== 'number') return undefined;
      return estimateName(lookups, teamIds, value);
    }
    case 'team':
      return lookups.teams.find((t) => t.id === value)?.key;
    case 'project':
      return lookups.projects?.find((p) => p.id === value)?.name;
    case 'cycle': {
      if (typeof value === 'string' && isCycleWord(value)) return CYCLE_WORD_NAMES[value];
      const cycle = lookups.cycles?.find((c) => c.id === value);
      return cycle === undefined ? undefined : cycleLabel(cycle, lookups, teamIds);
    }
    case 'milestone':
      return lookups.milestones?.find((m) => m.id === value)?.name;
    case 'parent':
    case 'blocked':
      return undefined;
    case 'dueDate':
    case 'createdAt':
    case 'updatedAt':
    case 'startedAt':
    case 'completedAt':
    case 'canceledAt':
    case 'title':
    default:
      return undefined;
  }
}

/** The pieces of a chip's text, in Linear's words (§3.2 item 5). */
export function chipText(
  chip: Chip,
  lookups: FilterLookups,
  teamIds: readonly string[] = allTeamIds(lookups),
): ChipText {
  const done = (
    property: string,
    operator: string,
    values: string,
    unknown: boolean,
  ): ChipText => ({
    property,
    operator,
    values,
    name: `${property} ${operator} ${values}`,
    unknown,
  });
  switch (chip.kind) {
    case 'title':
      return done('Title', 'contains', chip.value, false);
    case 'date': {
      const property = PROPERTY_NAMES[chip.field];
      // A relative date reads as one phrase ("Due date is overdue", "Created date is after 1 week
      // ago"): the operator part is "is" and the value part carries the comparison, so nothing reads
      // "before before 1 week from now". Clicking the operator still swaps before and after. A
      // calendar day keeps "before" and "after" in the operator part (plan choice).
      if (isRelativeDate(chip.value)) {
        return done(property, 'is', relativeDateName(chip.field, chip.op, chip.value), false);
      }
      return done(property, chip.op, displayDay(chip.value), false);
    }
    case 'advanced':
      return done('Advanced filter', '', 'filter', false);
    case 'all': {
      const { text, unknown } = namesOf('labels', chip.values, lookups, teamIds);
      return done('Labels', 'includes all of', text, unknown);
    }
    case 'values': {
      // Blocked is yes or no: "Blocked is Yes", "Blocked is not Yes" (not blocked).
      if (chip.field === 'blocked') {
        return done('Blocked', chip.negate ? 'is not' : 'is', 'Yes', false);
      }
      const { text, unknown } = namesOf(chip.field, chip.values, lookups, teamIds, chip.noValue);
      const count = chip.values.length + (chip.noValue ? 1 : 0);
      return done(
        PROPERTY_NAMES[chip.field],
        valuesOperator(chip.field, chip.negate, count),
        text,
        unknown,
      );
    }
  }
}

function namesOf(
  property: FilterProperty,
  values: readonly ChipValue[],
  lookups: FilterLookups,
  teamIds: readonly string[],
  noValue = false,
): { text: string; unknown: boolean } {
  const names: string[] = [];
  let unknown = false;
  if (noValue) names.push(`No ${NO_VALUE[property] ?? 'value'}`);
  for (const value of values) {
    const found = nameOfValue(property, value, lookups, teamIds);
    const name = found ?? UNKNOWN[property];
    if (found === undefined) unknown = true;
    if (!names.includes(name)) names.push(name);
  }
  return { text: names.join(', '), unknown };
}

const NO_VALUE: Partial<Record<FilterProperty, string>> = {
  assignee: 'assignee',
  labels: 'labels',
  project: 'project',
  cycle: 'cycle',
  milestone: 'milestone',
  parent: 'parent issue',
  estimate: 'estimate',
  dueDate: 'due date',
};

/** "is", "is either of", "is not", … (labels: "includes", "includes any of", "includes neither of"). */
export function valuesOperator(field: string, negate: boolean, count: number): string {
  if (field === 'labels') {
    if (count <= 1) return negate ? 'does not include' : 'includes';
    return negate ? 'includes neither of' : 'includes any of';
  }
  if (count <= 1) return negate ? 'is not' : 'is';
  return negate ? 'is not either of' : 'is either of';
}

/** A calendar day as `YYYY-MM-DD`: an instant (a custom date of an instant property) in the viewer's day. */
function displayDay(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = String(instant.getFullYear()).padStart(4, '0');
  return `${year}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`;
}

/**
 * Clicking the operator (§3.2 item 5): is ↔ is not, before ↔ after. "Includes all of" becomes
 * "includes neither of" (the same list, negated). Title and Advanced filter chips don't toggle.
 */
export function toggleOperator(chip: Chip): Chip {
  switch (chip.kind) {
    case 'values':
      return { ...chip, negate: !chip.negate };
    case 'date':
      return { ...chip, op: chip.op === 'before' ? 'after' : 'before' };
    case 'all':
      return { kind: 'values', field: 'labels', negate: true, noValue: false, values: chip.values };
    case 'title':
    case 'advanced':
      return chip;
  }
}

/** Whether the operator button does anything for this chip. */
export const canToggleOperator = (chip: Chip): boolean =>
  chip.kind === 'values' || chip.kind === 'date' || chip.kind === 'all';

/** The property a chip filters, for its picker. */
export function propertyOf(chip: Chip): FilterProperty | undefined {
  switch (chip.kind) {
    case 'values':
    case 'date':
    case 'all':
      return chip.field;
    case 'title':
      return 'title';
    case 'advanced':
      return undefined;
  }
}

/** "Any of 3 conditions" for an Advanced filter chip (§3.11 item 5, §7.4). */
export function advancedSummary(filter: Filter): string {
  const group =
    'and' in filter
      ? { word: 'All of', n: filter.and.length }
      : 'or' in filter
        ? { word: 'Any of', n: filter.or.length }
        : undefined;
  if (group === undefined) return '1 condition';
  return `${group.word} ${String(group.n)} ${group.n === 1 ? 'condition' : 'conditions'}`;
}
