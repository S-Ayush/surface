/**
 * Item 1 of the scope check on a preference's `display` (SPEC-021 §4.4 items 1 and 5): every id and
 * name in `hiddenColumns` and in a label-group grouping must resolve for the actor, cut by an API
 * key's teams. `viewPreference.set` runs it on every call and never runs item 2 (only the owner
 * reads the row), so the scope is `personal`. It reads and locks nothing of its own, so it runs
 * before the owner's lock: a label deleted after it ran leaves a stale id that matches nothing,
 * which §4.4 item 4 already allows.
 *
 * **NOT BUILT: the loader.** `ViewScopeLookups` needs the rows PLAN-021 S7a's preload note lists
 * (ids lower-cased, names matched exactly, limited by what the actor sees and by
 * `keyTeamLimit(actor)`: a team; a status or label and its team; a user, deactivated too; a status
 * name with its category, or a label name, every visible match with its team, `null` for a
 * workspace label). S7a builds that loader in `handlers/views/scope-lookups.ts`. Until it exists
 * this branch must not save anything, so `loadScopeLookups` throws a plain `Error` (`INTERNAL`):
 * `viewPreference.set` fails here, before it locks or writes anything. To finish: replace the body of
 * `loadScopeLookups` with a call to S7a's loader, passing `ctx` and `viewScopeReferences(null,
 * display)` (the references this file lists). Nothing else in this slice changes.
 */
import {
  viewScopeProblems,
  viewScopeReferences,
  type ViewScopeLookups,
  type ViewScopeProblem,
  type ViewState,
} from '@surface/domain';
import { SurfaceError } from '../../executor/errors.js';

/** Loads what the references need, for the actor (`HandlerContext` carries both). */
export type ScopeLookupsLoader = (display: ViewState) => Promise<ViewScopeLookups>;

/**
 * The loader of this slice: there is none yet (see the file's note). It fails on purpose, so a
 * display that was never checked can't be stored. Never replace it with lookups that answer "found".
 */
export const loadScopeLookups: ScopeLookupsLoader = () =>
  Promise.reject(
    new Error(
      'viewPreference.set needs the scope check lookups from PLAN-021 S7a (handlers/views/scope-lookups.ts), which are not built yet.',
    ),
  );

/** `display.hiddenColumns.status[3]` as the error's path: `['display', 'hiddenColumns', 'status', 3]`. */
export function pathParts(path: string): (string | number)[] {
  return [...path.matchAll(/\[(\d+)\]|([^.[\]]+)/g)].map((m) =>
    m[1] !== undefined ? Number(m[1]) : (m[2] ?? ''),
  );
}

/** The error of the first problem: its code, the one message, and the path (never a value). */
export function problemError(problem: ViewScopeProblem): SurfaceError {
  return new SurfaceError(problem.code, problem.message, {
    issues: [{ path: pathParts(problem.path), message: problem.message }],
  });
}

/**
 * Runs item 1 on `display`; throws the first problem. The error never holds a value of the
 * display, and a display is never logged.
 */
export async function checkDisplay(load: ScopeLookupsLoader, display: ViewState): Promise<void> {
  const lookups = await load(display);
  const [first] = viewScopeProblems(null, display, { kind: 'personal' }, lookups);
  if (first !== undefined) throw problemError(first);
}

/** The references the check will look up, for the loader's author and the tests. */
export const displayReferences = (display: ViewState) => viewScopeReferences(null, display);
