/**
 * The relative values of the `cycle` filter (SPEC-032 §6: `current`, `next`, `previous`). The
 * filter engine takes ids only, so a caller rewrites the words into the ids they mean right now
 * before it resolves the filter: the client from the replica, the server from the `cycles` table.
 * Both use this one function, so a list gives the same rows on either side (SPEC-032 AC-11).
 *
 * The words follow each team's own cycles (`currentCycle`, `nextCycle`, `previousCycle`), so a view
 * of several teams gets one cycle per team. A word no team has a cycle for matches nothing.
 */
import { CYCLE_REF_WORDS, currentCycle, nextCycle, previousCycle } from './cycle-rules.js';
import type { CycleFacts, CycleRefWord } from './cycle-rules.js';
import type { Filter } from './filter/index.js';

export type CycleWordFacts = CycleFacts & { readonly teamId: string };

/** An id no row has: a word that names no cycle still has to be a value the engine accepts. */
export const NO_CYCLE_ID = '00000000-0000-4000-8000-000000000000';

export const isCycleWord = (value: unknown): value is CycleRefWord =>
  typeof value === 'string' && CYCLE_REF_WORDS.some((word) => word === value);

/** The ids a word names across the teams of `cycles`, one cycle per team at most. */
export function cycleIdsOfWord(word: CycleRefWord, cycles: readonly CycleWordFacts[]): string[] {
  const byTeam = new Map<string, CycleWordFacts[]>();
  for (const cycle of cycles)
    byTeam.set(cycle.teamId, [...(byTeam.get(cycle.teamId) ?? []), cycle]);
  const ids: string[] = [];
  for (const own of byTeam.values()) {
    const found =
      word === 'current'
        ? currentCycle(own)
        : word === 'next'
          ? nextCycle(own)
          : previousCycle(own);
    if (found !== undefined) ids.push(found.id);
  }
  return ids;
}

/** Whether a filter has a `cycle` condition holding a word (so a caller can skip loading cycles). */
export function hasCycleWords(filter: Filter): boolean {
  const stack: Filter[] = [filter];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) break;
    if ('and' in node) {
      stack.push(...node.and);
      continue;
    }
    if ('or' in node) {
      stack.push(...node.or);
      continue;
    }
    if (node.field !== 'cycle' || node.op === 'exists') continue;
    const values = Array.isArray(node.value) ? node.value : [node.value];
    if (values.some(isCycleWord)) return true;
  }
  return false;
}

/**
 * The filter with every word of a `cycle` condition replaced by the ids it names. A list that ends
 * up empty holds `NO_CYCLE_ID`, so `in` matches nothing and `nin` everything, as for a word with
 * no cycle. Never mutates its input; a filter without words comes back as it is.
 */
export function expandCycleWords(filter: Filter, cycles: readonly CycleWordFacts[]): Filter {
  if ('and' in filter) return { and: filter.and.map((child) => expandCycleWords(child, cycles)) };
  if ('or' in filter) return { or: filter.or.map((child) => expandCycleWords(child, cycles)) };
  if (filter.field !== 'cycle' || filter.op === 'exists') return filter;
  const expand = (values: readonly (string | number | boolean)[]) => {
    const out: string[] = [];
    for (const value of values) {
      if (isCycleWord(value)) out.push(...cycleIdsOfWord(value, cycles));
      else if (typeof value === 'string') out.push(value);
    }
    return out;
  };
  if (Array.isArray(filter.value)) {
    if (!filter.value.some(isCycleWord)) return filter;
    const ids = [...new Set(expand(filter.value))];
    return { ...filter, value: ids.length > 0 ? ids : [NO_CYCLE_ID] };
  }
  if (!isCycleWord(filter.value)) return filter;
  // A single word: `eq` / `neq` take one value, so a team-less result is the placeholder and
  // several teams turn the condition into `in` / `nin`.
  const ids = [...new Set(expand([filter.value]))];
  if (ids.length === 1 && ids[0] !== undefined) return { ...filter, value: ids[0] };
  const negate = filter.op === 'neq';
  return { field: 'cycle', op: negate ? 'nin' : 'in', value: ids.length > 0 ? ids : [NO_CYCLE_ID] };
}
