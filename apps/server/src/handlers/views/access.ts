/**
 * What `view.get` and `view.list` read and return (PLAN-021 S4, SPEC-021 §5.2). One rule decides
 * which views an actor sees, in SQL, before any name is looked up, sorted, counted or limited
 * (`viewVisibleSql`): the sync groups, a personal view only for its owner, and for an API key
 * limited to some teams workspace views and those teams' views only, never a personal view.
 */
import {
  FilterSchema,
  keyTeamLimit,
  readViewState,
  viewUrl,
  visibleGroups,
  type ViewScopeRef,
} from '@surface/domain';
import type { Actor, Filter } from '@surface/domain';
import type { ViewSchema } from '@surface/operations';
import { and, arrayOverlaps, eq, inArray, ne, or, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { customViews, teams, users } from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import type { ModelRow } from '../../sync/models.js';
import { HIDDEN_SETTINGS, readStoredSettings, settingsHidden } from './hidden-settings.js';
import { loadScopeLookups } from './scope-lookups.js';

export type ViewRow = ModelRow<'CustomView'>;
type ViewOutput = z.input<typeof ViewSchema>;

/**
 * The conditions on top of the sync groups (SPEC-021 §5.2). The system actor has none.
 *
 * - A personal view is the actor's own: its group alone isn't trusted, so a row that somehow held
 *   another user's `user:` group still wouldn't show.
 * - A key limited to some teams (`keyTeamLimit`): no personal view, even its owner's; workspace
 *   views; and team views of its teams. An empty list reaches no team, so only workspace views
 *   (only `null` means every team, SPEC-060 §4.1). Never `teamIds.length`.
 */
export function viewConditions(actor: Actor): SQL | undefined {
  if (actor.kind === 'system') return undefined;
  const own =
    actor.userId === undefined
      ? ne(customViews.scope, 'personal')
      : or(ne(customViews.scope, 'personal'), eq(customViews.ownerId, actor.userId));
  const keyTeams = keyTeamLimit(actor);
  if (keyTeams === null) return own;
  return and(
    own,
    ne(customViews.scope, 'personal'),
    keyTeams.length === 0
      ? eq(customViews.scope, 'workspace')
      : or(eq(customViews.scope, 'workspace'), inArray(customViews.teamId, [...keyTeams])),
  );
}

/** `viewConditions` and the actor's sync groups: every view the actor can see. */
export function viewVisibleSql(actor: Actor): SQL | undefined {
  if (actor.kind === 'system') return undefined;
  return and(
    arrayOverlaps(customViews.syncGroups, [...visibleGroups(actor)]),
    viewConditions(actor),
  );
}

/**
 * A stored filter, or `{or: []}` when it can't be read. Writes validate filters, so only damaged
 * data gets here. The user chose, on 2026-12-01, a filter that matches **no issues** (SPEC-003:
 * an empty `or` is false), so a script that acts on a view's issues can't act on too many. A
 * caller can't tell it from a filter meant to match nothing, and saving it back replaces the
 * damaged one. Exported for tests.
 */
export function readableFilter(stored: unknown): Filter {
  const parsed = FilterSchema.safeParse(stored);
  return parsed.success ? parsed.data : { or: [] };
}

/**
 * References one lookup call may carry: a page of views with huge filters is read in chunks, so a
 * hundred views of 28,000 ids each (the body limit) never become one array of millions.
 */
const REFS_PER_LOOKUP = 20_000;

/**
 * Which of `rows` have settings the actor can't be shown (SPEC-021 §5.2, changed 2026-12-01).
 * Only an API key limited to some teams hides anything (`keyTeamLimit` not null; `[]` is limited
 * too); sessions, sync and full-access keys get an empty set without a query. The check reads
 * what is **stored**, with what the **key** sees (`loadScopeLookups` on the narrowed actor), and
 * loads a whole page at a time, so its cost and answer don't depend on the order of the rows.
 * Exported for tests.
 */
export async function hiddenSettingsOf(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  rows: readonly ViewRow[],
): Promise<Set<string>> {
  const hidden = new Set<string>();
  if (keyTeamLimit(ctx.actor) === null) return hidden;
  let chunk: { id: string; settings: ReturnType<typeof readStoredSettings> }[] = [];
  let refs: ViewScopeRef[] = [];
  const flush = async (): Promise<void> => {
    if (chunk.length === 0) return;
    const lookups = await loadScopeLookups(ctx.tx, ctx.actor, refs);
    for (const { id, settings } of chunk) if (settingsHidden(settings, lookups)) hidden.add(id);
    chunk = [];
    refs = [];
  };
  for (const row of rows) {
    const settings = readStoredSettings(row);
    if (refs.length > 0 && refs.length + settings.refs.length > REFS_PER_LOOKUP) await flush();
    chunk.push({ id: row.id, settings });
    refs.push(...settings.refs);
  }
  await flush();
  return hidden;
}

/**
 * `ViewOutput` of each row, in the rows' order, **the one place every view answer is built**
 * (`view.get`, `view.list`, `view.create`, `view.update`, and the later operations). The rows are
 * views the actor can see, so their teams are visible too. `filters` and `display` are what the
 * write checks (SPEC-021 §4.4) let a view store. A stored `filters` that doesn't read as a filter
 * is returned as `{or: []}`, which matches no issues (`readableFilter`); a stored `display` that
 * doesn't read gets the display `readViewState` gives. Neither is an error, so the view still
 * appears in lists, and neither is logged (a filter can hold names and ids). The stored data is
 * not changed.
 *
 * **Hidden settings** (an API key limited to some teams): the view and its name stay; `filters`
 * and `display` both become `HIDDEN_SETTINGS` when either mentions anything the key can't see
 * (`hidden-settings.ts`). `alwaysHide` does it for every row, with no lookup: the write
 * operations use it for a limited key, so a stored answer (an idempotency replay) can never hold
 * settings that were readable only at the time.
 */
export async function viewOutputs(
  ctx: Pick<HandlerContext, 'tx' | 'publicUrl' | 'actor'>,
  rows: readonly ViewRow[],
  options: { readonly alwaysHide?: boolean } = {},
): Promise<ViewOutput[]> {
  if (rows.length === 0) return [];
  const { tx, publicUrl } = ctx;
  if (publicUrl === undefined) throw new Error('View outputs need the executor’s publicUrl');
  const hidden =
    options.alwaysHide === true && keyTeamLimit(ctx.actor) !== null
      ? new Set(rows.map((r) => r.id))
      : await hiddenSettingsOf(ctx, rows);
  const teamIds = [...new Set(rows.flatMap((r) => (r.teamId === null ? [] : [r.teamId])))];
  const userIds = [...new Set(rows.map((r) => r.ownerId))];
  const teamRows =
    teamIds.length === 0
      ? []
      : await tx
          .select({ id: teams.id, key: teams.key, name: teams.name })
          .from(teams)
          .where(inArray(teams.id, teamIds));
  const userRows = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));
  const teamsById = new Map(teamRows.map((t) => [t.id, t]));
  const owners = new Map(userRows.map((u) => [u.id, u.name]));

  return rows.map((row) => {
    const team = row.teamId === null ? null : (teamsById.get(row.teamId) ?? null);
    const ownerName = owners.get(row.ownerId);
    if ((row.teamId !== null && team === null) || ownerName === undefined) {
      // Foreign keys guarantee both; a miss is a bug, never input.
      throw new Error(`View ${row.id} references a missing team or owner`);
    }
    const hide = hidden.has(row.id);
    return {
      id: row.id,
      model: row.model,
      name: row.name,
      description: row.description,
      icon: row.icon,
      color: row.color,
      scope: row.scope,
      team,
      owner: { id: row.ownerId, name: ownerName },
      filters: hide ? HIDDEN_SETTINGS : readableFilter(row.filters),
      display: hide ? HIDDEN_SETTINGS : readViewState(row.display),
      url: viewUrl(publicUrl, row.id, row.name),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}
