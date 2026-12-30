/**
 * `GET /sync/content` (SPEC-011 §5.2, SPEC-045 §5.1, sync-protocol §4.2): the content rows of up
 * to 50 parents (issues, projects, documents, mixed). Everything is read in one `REPEATABLE READ READ ONLY` snapshot that includes
 * `lastSyncId` (`C`), so the answer is exactly the state at `C`: the client stores the rows at
 * version `C` and replays its buffered packets above it (§5.3).
 *
 * Parents are filtered with **every group the actor may see**, never with a socket's
 * subscriptions, so an unsubscribed public team's issue is still readable (§5.6). Unknown and
 * invisible parents are left out, never an error, so the answer can't tell them apart
 * (permissions.md §5). Content of an archived or deleted issue the actor can see is returned too
 * (its read-only page, SPEC-015 §3.4).
 *
 * The answer is read whole before the first frame goes out, so the snapshot's connection goes
 * back to the pool before the response is written, whatever the client's speed. It is bounded by
 * a **byte budget** (`CONTENT_ANSWER_BUDGET_BYTES`, SPEC-011 §5.2, D16): the size of each visible
 * parent's rows is measured in SQL first, and parents are taken whole, in request order, while they
 * fit; the first visible parent requested always comes, whatever its size, because a parent is
 * hydrated only by all of its rows. A parent left out is absent from `meta.parents`, like one not found: the client
 * marks it not hydrated and asks again (§5.3 step 3). A request for one parent is never cut.
 */
import { visibleGroups, type Actor } from '@surface/domain';
import {
  CONTENT_PARENT_MODELS,
  contentParent,
  splitParent,
  syncGroupSchema,
  type ContentFrame,
  type ContentParent,
  type ContentParentKind,
} from '@surface/sync-protocol';
import {
  GROUPS_ALIAS,
  quote,
  selectRows,
  type BootstrapClient,
  type BootstrapPool,
} from './bootstrap.js';
import { clientRow, type SyncModel, type SyncRegistry } from './registry.js';

/**
 * At most this many bytes of content rows per answer (SPEC-011 §5.2, D16), measured in SQL as the
 * rows' text, beyond the first parent's (which always comes whole). 4 MiB holds 20 issues with a
 * full 200 KB description, or one issue with about 80 comments of the 50 KB maximum.
 */
export const CONTENT_ANSWER_BUDGET_BYTES = 4 * 1024 * 1024;

export interface ContentOptions {
  readonly pool: BootstrapPool;
  /** Defaults to `CONTENT_ANSWER_BUDGET_BYTES`; tests pass a small one. */
  readonly budgetBytes?: number;
  readonly registry: SyncRegistry;
  /** A signed-in user (the route refuses API keys before this runs). */
  readonly actor: Actor;
  /** Distinct, lower-cased (`decodeContentQuery`). */
  readonly parents: readonly ContentParent[];
}

/**
 * Every group `actor` may see (SPEC-011 §5.6): `visibleGroups`, so every public team's
 * `team:<id>` (the actor's `publicTeams`, read with the session) and never a socket's
 * subscriptions. The one place `/sync/content` decides visibility.
 */
export function contentGroups(actor: Actor): readonly string[] {
  return visibleGroups(actor);
}

/**
 * The frames of one content answer: `meta`, a `row` per content row of the visible parents, `end`.
 * Holds a pool client only while reading, and always ends the transaction before releasing it.
 */
export async function contentFrames({
  pool,
  registry,
  actor,
  parents,
  budgetBytes = CONTENT_ANSWER_BUDGET_BYTES,
}: ContentOptions): Promise<ContentFrame[]> {
  // Per requested kind, in the order first asked: its parent model and content models. A kind
  // whose model isn't registered has none, so its parents answer as unknown (SPEC-045 §5.1).
  const requested = parents.map(splitParent);
  const kinds = [...new Set(requested.map((parent) => parent.kind))].flatMap((kind) => {
    const name = CONTENT_PARENT_MODELS[kind];
    const parentModel = registry.models.find((m) => m.name === name);
    if (parentModel === undefined) return [];
    const models = registry.content.filter((m) => m.def.parent?.model === name);
    const ids = requested.filter((parent) => parent.kind === kind).map((parent) => parent.id);
    return [{ kind, parentModel, models, ids }];
  });
  const client = await pool.connect();
  let healthy = false;
  try {
    // The snapshot is taken at the first statement; everything below reads that one snapshot.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // `sync_state` moves with `sync_log` in every writing transaction (bootstrap.ts).
    const head = await client.query<{ last: string }>(
      'SELECT last_sync_id AS last FROM sync_state WHERE id = 1',
    );
    const lastSyncId = Number(head.rows[0]?.last ?? 0);
    // Only well-formed groups reach SQL (and `clientRow`), like bootstrap's `meta.groups`.
    const groups = syncGroupSchema.array().parse(contentGroups(actor));
    const visibleKeys = new Set<ContentParent>();
    for (const { kind, parentModel, ids } of kinds) {
      const found = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ${quote(parentModel.table)}
        WHERE id = ANY($1::uuid[]) AND sync_groups && $2::text[]
        ORDER BY array_position($1::uuid[], id)`,
        [ids, groups],
      );
      for (const row of found.rows) visibleKeys.add(contentParent(kind, row.id));
    }
    const taken = await withinBudget(
      client,
      kinds,
      groups,
      parents.filter((parent) => visibleKeys.has(parent)),
      budgetBytes,
    );
    const visible = new Set<string>(groups);
    const rows: ContentFrame[] = [];
    for (const { kind, models } of kinds) {
      const ids = idsOf(taken, kind);
      if (ids.length === 0) continue;
      for (const model of models) {
        const selected = await client.query<Record<string, unknown>>(
          `${selectRows(model)} AND ${quote(parentColumn(model))} = ANY($2::uuid[]) ORDER BY id`,
          [groups, ids],
        );
        for (const row of selected.rows) {
          rows.push({
            t: 'row',
            m: model.name,
            d: clientRow(model, row, row[GROUPS_ALIAS], visible),
          });
        }
      }
    }
    await client.query('COMMIT');
    healthy = true;
    return [
      {
        t: 'meta',
        lastSyncId,
        parents: [...taken],
        rows: rows.length,
      },
      ...rows,
      { t: 'end', rows: rows.length },
    ];
  } finally {
    if (!healthy) {
      healthy = await client.query('ROLLBACK').then(
        () => true,
        () => false,
      );
    }
    client.release(!healthy);
  }
}

/** The row ids of one kind among `parents`. */
function idsOf(parents: readonly ContentParent[], kind: ContentParentKind): string[] {
  return parents.map(splitParent).flatMap((parent) => (parent.kind === kind ? [parent.id] : []));
}

/**
 * The parents (in request order) whose rows fit `budget` together, taken whole, in that order,
 * while they fit (D16), across kinds; the first always fits. Sizes are each parent's rows as
 * text, summed per model in the snapshot, with the same group filter as the rows read after.
 */
async function withinBudget(
  client: BootstrapClient,
  kinds: readonly { kind: ContentParentKind; models: readonly SyncModel[] }[],
  groups: readonly string[],
  parents: readonly ContentParent[],
  budget: number,
): Promise<readonly ContentParent[]> {
  if (parents.length <= 1) return parents;
  const sizes = new Map<ContentParent, number>();
  for (const { kind, models } of kinds) {
    const ids = idsOf(parents, kind);
    if (ids.length === 0) continue;
    for (const model of models) {
      const column = quote(parentColumn(model));
      const measured = await client.query<{ parent: string; bytes: string }>(
        `SELECT t.${column}::text AS parent, sum(octet_length(t::text))::bigint AS bytes
         FROM ${quote(model.table)} t
        WHERE t.sync_groups && $1::text[] AND t.${column} = ANY($2::uuid[])
        GROUP BY t.${column}`,
        [groups, ids],
      );
      for (const row of measured.rows) {
        const key = contentParent(kind, row.parent);
        sizes.set(key, (sizes.get(key) ?? 0) + Number(row.bytes));
      }
    }
  }
  const taken: ContentParent[] = [];
  let total = 0;
  for (const parent of parents) {
    const size = sizes.get(parent) ?? 0;
    if (taken.length > 0 && total + size > budget) break;
    taken.push(parent);
    total += size;
  }
  return taken;
}

/** The SQL column of a content model's parent field (the registry checked it exists). */
function parentColumn(model: SyncModel): string {
  const field = model.def.parent?.field;
  const column = field === undefined ? undefined : model.columns.get(field);
  if (column === undefined) throw new Error(`${model.name} has no parent column`);
  return column;
}
