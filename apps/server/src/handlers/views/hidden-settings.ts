/**
 * Hiding a view's settings from an API key limited to some teams (SPEC-021 §5.2, changed
 * 2026-12-01; PLAN-021 S7a). The key still gets the view and its name. If its `filters` or
 * `display` mention anything the key can't see, other than a workspace label, **both** are
 * replaced by the same marker (`HIDDEN_SETTINGS`) and nothing is removed from either: cutting part
 * of a filter would change what it matches.
 *
 * One rule, here, for every answer that returns a view (`viewOutputs`). It runs on what is
 * **stored**, never on the output: an unreadable filter is shown as `{or: []}` to everyone else
 * (`readableFilter`), and a key must not be told more, or less, than "hidden" about it.
 *
 * What "outside the key's teams" means, by kind of value (the tests name each one):
 * - team, status and label ids, label groups, and status and label names: resolved with the
 *   lookups of what the **key** sees (`loadScopeLookups`). A row that is hidden, deleted or never
 *   existed gives the same "absent" answer, so the markers are identical.
 * - A name resolves when any team the key sees (or a workspace label) has it, so a name that
 *   another, hidden team also holds shows nothing about that team.
 * - **Naming a person doesn't hide them** (SPEC-021 D33, the user's decision of 2026-12-01): these
 *   keys already read users. An id that is no user still hides, so another team's id put in a user
 *   field isn't shown.
 * - Anything the scope check can't read (a key that names nothing, a value that is no id, a field
 *   the model doesn't have, a uuid in a field that holds no ids) is "unknown" and hides them.
 * - Priorities, numbers, dates, text and categories name nothing: shown.
 */
import {
  ISSUE_FILTER_FIELDS,
  FilterSchema,
  isUuid,
  readViewState,
  viewScopeProblems,
  viewScopeReferences,
  type Filter,
  type ViewScopeLookups,
  type ViewScopeRef,
  type ViewState,
} from '@surface/domain';

/** The one answer for hidden `filters` and for hidden `display`. Fixed text, no value in it. */
export const HIDDEN_SETTINGS = {
  hidden: true,
  reason:
    "This view mentions teams, statuses or labels that this API key can't see. Use a key for all teams to read it.",
} as const;

/** A field name the issue filter model has (a type guard, so nothing is cast). */
function isIssueFilterField(field: string): field is keyof typeof ISSUE_FILTER_FIELDS {
  return Object.hasOwn(ISSUE_FILTER_FIELDS, field);
}

/** What one stored view needs checked, before any lookup. */
export interface StoredSettings {
  /** Decided without a lookup: the settings are hidden whatever the lookups say. */
  readonly blocked: boolean;
  readonly filter: Filter | null;
  readonly display: ViewState;
  /** The refs the lookups must answer, users included (an id that is no user hides). */
  readonly refs: readonly ViewScopeRef[];
}

/**
 * Reads the stored settings of one row. `blocked` is true for a filter that doesn't parse, a
 * condition on a field the issue model doesn't have, and a uuid-shaped value in a field that holds
 * no ids (and isn't text). The display is read as
 * `readViewState` reads it, which is what every answer shows.
 */
export function readStoredSettings(stored: {
  readonly filters: unknown;
  readonly display: unknown;
}): StoredSettings {
  const display = readViewState(stored.display);
  const parsed = FilterSchema.safeParse(stored.filters);
  if (!parsed.success) return { blocked: true, filter: null, display, refs: [] };
  const filter = parsed.data;
  const blocked = hasUnexpectedCondition(filter);
  return { blocked, filter, display, refs: viewScopeReferences(filter, display) };
}

const UNSCOPED_REFS: ReadonlySet<string> = new Set(['cycle', 'project', 'milestone', 'parent']);

/** Walks every condition, iteratively, looking for what the scope check would skip. */
function hasUnexpectedCondition(filter: Filter): boolean {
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
    if (!isIssueFilterField(node.field)) return true;
    // The scope check has no lookup for these ids, so a key with fewer teams doesn't see them.
    if (UNSCOPED_REFS.has(node.field)) return true;
    const type = ISSUE_FILTER_FIELDS[node.field].type;
    if (type === 'ref' || type === 'refs' || type === 'text') continue;
    const values = Array.isArray(node.value) ? node.value : [node.value];
    if (values.some((v) => typeof v === 'string' && isUuid(v))) return true;
  }
  return false;
}

/**
 * Whether the settings are hidden from the key whose view the lookups give. Personal scope runs
 * step 1 only: "does the key see every id and name", which is the whole question.
 */
export function settingsHidden(settings: StoredSettings, lookups: ViewScopeLookups): boolean {
  if (settings.blocked) return true;
  return (
    viewScopeProblems(settings.filter, settings.display, { kind: 'personal' }, lookups).length > 0
  );
}
