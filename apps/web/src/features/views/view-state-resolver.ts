/**
 * The display state a view opens with (SPEC-021 §3.6, E8; SPEC-020 §4.1, E12; PLAN-021 S16): the
 * user's own display, else the view's default, else the built-in one, each read field by field.
 */
import {
  dropUnresolvable,
  resolveDisplay,
  type ViewScopeLookups,
  type ViewState,
} from '@surface/domain';

/** SPEC-020 E12. */
export const MISSING_LABEL_GROUP_NOTE =
  'This view was grouped by a label group that no longer exists.';

export interface ResolvedViewState {
  readonly state: ViewState;
  readonly notes: readonly string[];
}

/**
 * `lookups` is null while the replica is still loading: a label group that hasn't arrived yet
 * would look deleted, so nothing is reset until it has (`dropUnresolvable`). Nothing is written
 * back: the stored display keeps what it says.
 */
export function resolveViewState(
  preference: unknown,
  viewDefault: unknown,
  lookups: ViewScopeLookups | null,
): ResolvedViewState {
  const state = resolveDisplay(preference, viewDefault);
  if (lookups === null) return { state, notes: [] };
  const { display, resetGroupings } = dropUnresolvable(null, state, lookups);
  if (display === null || resetGroupings.length === 0) return { state, notes: [] };
  return {
    state: { ...state, grouping: display.grouping, subGrouping: display.subGrouping },
    notes: [MISSING_LABEL_GROUP_NOTE],
  };
}
