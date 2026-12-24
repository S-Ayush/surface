// The filter menu's list (SPEC-021 §3.2 items 1 to 4): the filterable properties of M2 and the
// quick filters that typing finds ("high" offers "Priority is High"). Pure. The values come from
// `FilterLookups` (the replica), so nothing the user can't see is offered.
import type { Chip } from '@surface/domain';
import {
  FILTER_PROPERTIES,
  PROPERTY_NAMES,
  choicesFor,
  chipFromChoices,
  type Choice,
  type FilterLookups,
  type FilterProperty,
} from './filter-values.js';

/** What the menu lists besides its properties and quick filters (S15 adds "Advanced filter"). */
export interface ExtraMenuItem {
  readonly id: string;
  readonly label: string;
  readonly keywords?: string;
  readonly onSelect: () => void;
}

export type MenuItem =
  | {
      readonly kind: 'property';
      readonly id: string;
      readonly label: string;
      readonly property: FilterProperty;
    }
  | { readonly kind: 'quick'; readonly id: string; readonly label: string; readonly chip: Chip }
  | {
      readonly kind: 'extra';
      readonly id: string;
      readonly label: string;
      readonly extra: ExtraMenuItem;
    };

export interface MenuContext {
  readonly lookups: FilterLookups;
  /** The teams the view may name: one on a team list. */
  readonly teamIds: readonly string[];
  readonly extras?: readonly ExtraMenuItem[];
}

/**
 * §3.2 item 4's properties. Team only when the view can hold several teams. Estimate follows the
 * scales, and Project, Cycle and Milestone (M3, SPEC-030 to 033) are offered once the replica holds
 * something to pick (`offersPlanning`). Parent, Sub-issues, Relations (M3) and Subscriber (M4) are
 * not offered.
 */
export function filterProperties(
  multiTeam: boolean,
  estimates = true,
  planning: ReadonlySet<FilterProperty> = new Set(),
): FilterProperty[] {
  return FILTER_PROPERTIES.filter(
    (property) =>
      (multiTeam || property !== 'team') &&
      (estimates || property !== 'estimate') &&
      (!PLANNING_PROPERTIES.includes(property) || planning.has(property)),
  );
}

const PLANNING_PROPERTIES: readonly FilterProperty[] = [
  'project',
  'cycle',
  'milestone',
  'parent',
  'blocked',
];

/**
 * The planning properties that have anything to pick for these teams. Parent issue and Blocked
 * have one fixed choice each, so they are offered wherever the caller supplies planning data (a
 * page with the replica); a caller with none keeps the M2 list.
 */
export function offersPlanning(ctx: MenuContext): ReadonlySet<FilterProperty> {
  const offered = new Set<FilterProperty>();
  for (const property of PLANNING_PROPERTIES) {
    if (choicesFor(property, ctx.lookups, ctx.teamIds).length === 0) continue;
    if ((property === 'parent' || property === 'blocked') && ctx.lookups.projects === undefined) {
      continue;
    }
    offered.add(property);
  }
  return offered;
}

/**
 * Estimate is offered when at least one of the page's teams has estimates on: SPEC-010 §3 hides
 * them everywhere for a team whose scale is off. A chip that already names one (a saved view or a
 * link) is still shown, still applies and can be removed; only the menu stops offering it.
 */
export function offersEstimate(ctx: MenuContext): boolean {
  return ctx.lookups.teams.some(
    (team) => ctx.teamIds.includes(team.id) && team.estimate.scale !== 'off',
  );
}

/** Properties that offer quick filters, in the order they are listed. */
const QUICK_PROPERTIES = [
  'priority',
  'assignee',
  'creator',
  'status',
  'labels',
  'project',
  'cycle',
  'team',
] as const;

/** "Priority is High", "Created by Ada", "Labels include Bug", "Team is DES". */
export function quickLabel(property: FilterProperty, choice: Choice): string {
  if (property === 'labels') return `Labels include ${choice.label}`;
  if (property === 'creator') return `Created by ${choice.label}`;
  return `${PROPERTY_NAMES[property]} is ${choice.label}`;
}

const matches = (text: string, query: string) => text.toLowerCase().includes(query);

/** Quick filters for a query: one per matching choice, with the chip it builds. */
export function quickFilters(query: string, ctx: MenuContext, limit = 12): MenuItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  const multiTeam = ctx.teamIds.length > 1;
  const items: MenuItem[] = [];
  // Two quick filters with one name: the same chip is listed once; different chips (two labels
  // called "Bug" in two groups) say how they differ, so the names never repeat.
  const named = new Map<string, string>();
  for (const property of QUICK_PROPERTIES) {
    if (property === 'team' && !multiTeam) continue;
    const choices = choicesFor(property, ctx.lookups, ctx.teamIds);
    for (const choice of choices) {
      if (!matches(choice.label, needle) && !matches(choice.keywords ?? '', needle)) continue;
      const chip = chipFromChoices(property, [choice], choices);
      if (chip === undefined) continue;
      const base = quickLabel(property, choice);
      const chipKey = JSON.stringify(chip);
      const earlier = named.get(base);
      if (earlier === chipKey) continue;
      let label = base;
      if (earlier !== undefined) {
        label = `${base} (${choice.group ?? String(items.length + 1)})`;
      }
      named.set(label, chipKey);
      items.push({ kind: 'quick', id: `quick:${choice.id}:${property}`, label, chip });
      if (items.length >= limit) return items;
    }
  }
  return items;
}

/**
 * The menu's rows for a query: the properties whose name matches (all of them for an empty query),
 * then quick filters, then the extras (S15's "Advanced filter", last).
 */
export function menuItems(query: string, ctx: MenuContext): MenuItem[] {
  const needle = query.trim().toLowerCase();
  const properties: MenuItem[] = filterProperties(
    ctx.teamIds.length > 1,
    offersEstimate(ctx),
    offersPlanning(ctx),
  )
    .filter((property) => needle === '' || matches(PROPERTY_NAMES[property], needle))
    .map((property) => ({
      kind: 'property',
      id: `property:${property}`,
      label: PROPERTY_NAMES[property],
      property,
    }));
  const extras: MenuItem[] = (ctx.extras ?? [])
    .filter((extra) => needle === '' || matches(`${extra.label} ${extra.keywords ?? ''}`, needle))
    .map((extra) => ({ kind: 'extra', id: `extra:${extra.id}`, label: extra.label, extra }));
  return [...properties, ...quickFilters(query, ctx), ...extras];
}
