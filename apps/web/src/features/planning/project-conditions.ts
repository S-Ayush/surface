// What the projects page's filter controls can say, and how it becomes the document a saved
// project view stores (SPEC-034 §4). `fromFilter` is the way back: a view made with these controls
// loads into them; a filter that says more (made through the API) doesn't.
import type { Filter } from '@surface/domain';

/** What the filter controls hold. */
export interface Conditions {
  readonly statuses: readonly string[];
  readonly lead: string;
  readonly team: string;
  readonly priority: string;
}
export const NO_CONDITIONS: Conditions = { statuses: [], lead: '', team: '', priority: '' };

/** "Everything": a view with no condition still stores a filter (`{and: []}` matches all). */
export const MATCH_ALL: Filter = { and: [] };

export function toFilter(c: Conditions): Filter | null {
  const parts: Filter[] = [];
  if (c.statuses.length > 0) parts.push({ field: 'status', op: 'in', value: [...c.statuses] });
  if (c.lead !== '') parts.push({ field: 'lead', op: 'eq', value: c.lead });
  if (c.team !== '') parts.push({ field: 'team', op: 'in', value: [c.team] });
  if (c.priority !== '') parts.push({ field: 'priority', op: 'eq', value: Number(c.priority) });
  return parts.length === 0 ? null : parts.length === 1 ? (parts[0] ?? null) : { and: parts };
}

type Condition = Extract<Filter, { field: string }>;
const isCondition = (node: Filter): node is Condition => 'field' in node;

/** The controls that say what `filter` says, or `undefined` when they can't say all of it. */
export function fromFilter(filter: Filter | null): Conditions | undefined {
  if (filter === null) return NO_CONDITIONS;
  const parts: Filter[] = isCondition(filter) ? [filter] : 'and' in filter ? filter.and : [];
  if (!isCondition(filter) && !('and' in filter)) return undefined;
  let next: Conditions = NO_CONDITIONS;
  const seen = new Set<string>();
  for (const part of parts) {
    if (!isCondition(part) || seen.has(part.field)) return undefined;
    seen.add(part.field);
    const { field, op, value } = part;
    if (field === 'status' && op === 'in' && Array.isArray(value)) {
      const statuses = value.filter((v): v is string => typeof v === 'string');
      if (statuses.length !== value.length) return undefined;
      next = { ...next, statuses };
    } else if (field === 'lead' && op === 'eq' && typeof value === 'string') {
      next = { ...next, lead: value };
    } else if (field === 'team' && op === 'in' && Array.isArray(value) && value.length === 1) {
      const [team] = value;
      if (typeof team !== 'string') return undefined;
      next = { ...next, team };
    } else if (field === 'priority' && op === 'eq' && typeof value === 'number') {
      next = { ...next, priority: String(value) };
    } else {
      return undefined;
    }
  }
  return next;
}

/** `a` and `b` together: the controls narrow a saved filter the controls can't express. */
export function both(a: Filter | null, b: Filter | null): Filter | null {
  if (a === null) return b;
  if (b === null) return a;
  return { and: [a, b] };
}
