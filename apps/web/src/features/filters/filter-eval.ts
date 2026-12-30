// Evaluating the page's filters (SPEC-021 §3.2 items 8 and 9): the built-in filter and the bar's
// filter run as separate `filterIssues` passes and the completed-issues window runs after them, so
// no combined tree is built and none can pass `FILTER_LIMITS`. A filter that can't be read is an
// error, never "no filter": the caller shows the error state, not every issue.
import {
  expandCycleWords,
  FilterError,
  filterIssues,
  showsTriage,
  type CycleWordFacts,
  type Filter,
  type FilterContext,
  type IssueFilterRow,
  type StatusCategoryOf,
  type TriageStatusFacts,
} from '@surface/domain';

/** What the list filters with. `undefined` (no filter at all) leaves the M1 list untouched. */
export type FilterPasses =
  | {
      readonly kind: 'ok';
      /** The built-in filter first, then the bar's filter: one pass each. */
      readonly parts: readonly Filter[];
      /** The completed-issues window (SPEC-020 §3.9), after the parts. Absent on M2's lists. */
      readonly window?: Filter;
      readonly ctx: FilterContext;
    }
  | { readonly kind: 'error' };

export type FilterOutcome<Row> =
  { readonly ok: true; readonly rows: Row[] } | { readonly ok: false };

/** Runs the passes in order over `rows`; each pass sees only what the one before kept. */
export function applyFilterPasses<Row extends IssueFilterRow>(
  rows: readonly Row[],
  passes: FilterPasses,
  categoryOf: StatusCategoryOf,
  /** The replica's cycles: `current`, `next` and `previous` in a `cycle` filter become their ids. */
  cycles: readonly CycleWordFacts[] = [],
): FilterOutcome<Row> {
  if (passes.kind === 'error') return { ok: false };
  const stages = passes.window === undefined ? passes.parts : [...passes.parts, passes.window];
  let kept: Row[] = [...rows];
  try {
    for (const stage of stages)
      kept = filterIssues(kept, expandCycleWords(stage, cycles), passes.ctx, categoryOf);
  } catch (error) {
    if (error instanceof FilterError) return { ok: false };
    throw error;
  }
  return { ok: true, rows: kept };
}

/**
 * True when a filter of the page names Triage, so its issues are listed (SPEC-042 §4.6); else
 * undefined, leaving the list's own rule. The completed window isn't the user's filter.
 */
export function passesShowTriage(
  passes: FilterPasses | undefined,
  statuses: readonly TriageStatusFacts[],
): true | undefined {
  if (passes === undefined || passes.kind !== 'ok') return undefined;
  return passes.parts.some((part) => showsTriage(part, statuses)) ? true : undefined;
}
