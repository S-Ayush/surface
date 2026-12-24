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
  PROJECT_FILTER_FIELDS,
  FilterSchema,
  isUuid,
  projectViewScopeProblems,
  projectViewScopeReferences,
  readViewState,
  viewScopeProblems,
  viewScopeReferences,
  type Filter,
  type ViewScopeLookups,
  type ViewScopeRef,
  type ViewState,
} from '@surface/domain';
import type { ViewModel } from '@surface/domain/model';

/** The one answer for hidden `filters` and for hidden `display`. Fixed text, no value in it. */
export const HIDDEN_SETTINGS = {
  hidden: true,
  reason:
    "This view mentions teams, statuses or labels that this API key can't see. Use a key for all teams to read it.",
} as const;

/** The fields of a view's model, to check a stored condition against (SPEC-034 §5). */
const FIELDS_OF: Readonly<Record<ViewModel, Readonly<Record<string, { readonly type: string }>>>> =
  { issue: ISSUE_FILTER_FIELDS, project: PROJECT_FILTER_FIELDS };

/** A field the model has; `Object.hasOwn`, so `__proto__` and `toString` are not fields. */
const hasField = (model: ViewModel, field: string): boolean =>
  Object.hasOwn(FIELDS_OF[model], field);

/** What one stored view needs checked, before any lookup. */
export interface StoredSettings {
  /** Decided without a lookup: the settings are hidden whatever the lookups say. */
  readonly blocked: boolean;
  readonly model: ViewModel;
  readonly filter: Filter | null;
  /** The issue view's display; a project view's names no ids, so there is none to check. */
  readonly display: ViewState | null;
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
  /** A stored row always has one; the tests of issue views leave it out. */
  readonly model?: ViewModel;
  readonly filters: unknown;
  readonly display: unknown;
}): StoredSettings {
  const model = stored.model ?? 'issue';
  const display = model === 'issue' ? readViewState(stored.display) : null;
  const parsed = FilterSchema.safeParse(stored.filters);
  if (!parsed.success) return { blocked: true, model, filter: null, display, refs: [] };
  const filter = parsed.data;
  const blocked = hasUnexpectedCondition(filter, model);
  return {
    blocked,
    model,
    filter,
    display,
    refs:
      model === 'project'
        ? projectViewScopeReferences(filter)
        : viewScopeReferences(filter, display),
  };
}

// Every id field of an issue filter now has a scope lookup (`parent` through the issue's team).
const UNSCOPED_REFS: ReadonlySet<string> = new Set();

/** Walks every condition, iteratively, looking for what the scope check would skip. */
function hasUnexpectedCondition(filter: Filter, model: ViewModel): boolean {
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
    const field = FIELDS_OF[model][node.field];
    if (field === undefined || !hasField(model, node.field)) return true;
    // The scope check has no lookup for these ids, so a key with fewer teams doesn't see them.
    if (model === 'issue' && UNSCOPED_REFS.has(node.field)) return true;
    const type = field.type;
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
  const personal = { kind: 'personal' } as const;
  return settings.model === 'project'
    ? projectViewScopeProblems(settings.filter, personal, lookups).length > 0
    : viewScopeProblems(settings.filter, settings.display, personal, lookups).length > 0;
}
