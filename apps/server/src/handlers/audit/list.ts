// `audit.list` (SPEC-071 §5, §6; PLAN-071 S3): one statement over `audit_log`, newest first. The
// executor checked the Admin role on this request (and, for a key, its Admin permission over all
// teams). What a private team's content shows is decided here, at read time, in SQL, so a filter
// on a target can leave those entries out before any page is cut (L2).
import { auditList, type AuditEntryOutput } from '@surface/operations';
import { AUDIT_ACTOR_KINDS, AUDIT_TARGET_TYPES } from '@surface/domain';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { CONTENT_ACTIONS } from '../../audit/schemas.js';
import { normalizeIp } from '../../audit/store.js';
import { handler } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { postgresCode } from '../../executor/transaction.js';

const Row = z.object({
  id: z.string(),
  at_ms: z.string(),
  action: z.string(),
  actor_kind: z.enum(AUDIT_ACTOR_KINDS),
  actor_id: z.string().nullable(),
  actor_name: z.string().nullable(),
  api_key_id: z.string().nullable(),
  ip: z.string().nullable(),
  target_type: z.enum(AUDIT_TARGET_TYPES).nullable(),
  target_id: z.string().nullable(),
  target_label: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  hidden: z.boolean(),
});
export type AuditRow = z.input<typeof Row>;

interface Cursor {
  readonly ms: number;
  readonly id: string;
}

export function encodeCursor({ ms, id }: Cursor): string {
  return Buffer.from(`${ms}:${id}`).toString('base64url');
}

export function decodeCursor(cursor: string): Cursor {
  const [ms, id] = Buffer.from(cursor, 'base64url').toString().split(':');
  if (ms === undefined || !/^\d{1,15}$/.test(ms) || !z.uuid().safeParse(id).success) {
    const message = 'That cursor isn’t from this list. Start again without it.';
    throw new SurfaceError('INVALID_INPUT', message, { issues: [{ path: ['cursor'], message }] });
  }
  return { ms: Number(ms), id: String(id) };
}

export interface AuditFilters {
  readonly actions?: readonly string[] | undefined;
  readonly actorId?: string | undefined;
  readonly actorKind?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly ip?: string | undefined;
  readonly target?: { readonly type: string; readonly id: string } | undefined;
  readonly cursor?: string | undefined;
  readonly limit: number;
}

/** §6: longer than this and the list is refused, so it can't hold a connection for minutes. */
export const AUDIT_TIMEOUT_MS = 5_000;
export const AUDIT_TIMEOUT_MESSAGE =
  'The audit log took too long to read. Filter by date, person or event, then try again.';

/**
 * For the statement's transaction only: the time limit, and no JIT. A filter on a busy record
 * raises the estimated cost enough for Postgres to compile the statement, which took seconds
 * longer than running it.
 */
export const AUDIT_SETTINGS = sql`SELECT set_config('statement_timeout', ${sql.raw(`'${String(AUDIT_TIMEOUT_MS)}'`)}, true),
    set_config('jit', 'off', true)`;

/**
 * Postgres's `query_canceled` becomes that message; everything else stays generic. It answers as
 * `INVALID_INPUT`: the filters ask for too much, and a client shows a 4xx message as it is, while
 * a 5xx reads as the server being unreachable (SPEC-003 §9).
 */
export async function withAuditTimeout<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (postgresCode(error) === '57014')
      throw new SurfaceError('INVALID_INPUT', AUDIT_TIMEOUT_MESSAGE);
    throw error;
  }
}

/** The teams whose content the viewer may see: every public one and their own. Read once. */
const OPEN = sql`(SELECT ids FROM open_teams)`;

/** A purged record. */
const gone = (type: SQL, id: SQL): SQL => sql`CASE ${type}
    WHEN 'issue' THEN NOT EXISTS (SELECT 1 FROM issues WHERE id = ${id})
    WHEN 'project' THEN NOT EXISTS (SELECT 1 FROM projects WHERE id = ${id})
    WHEN 'document' THEN NOT EXISTS (SELECT 1 FROM documents WHERE id = ${id})
    ELSE false END`;

/** An entry on the record names a team that isn't open: it moved there before it was purged. */
const namesClosed = (type: SQL, id: SQL): SQL => sql`EXISTS (SELECT 1 FROM audit_log s
    WHERE s.target_type = ${type} AND s.target_id = ${id} AND NOT s.team_ids <@ ${OPEN})`;

/**
 * The statement. `memberOf` is the viewer's teams. A content entry is hidden when a team stored
 * on it, or the team its record is in now, is private and not one of them, or can't be found.
 * Once the record is gone, so is one with no stored team, and every entry of a record that has
 * one naming such a team. That last answer is worked out once per record, not once per row: a
 * record can have a hundred thousand entries.
 */
export function auditQuery(filters: AuditFilters, memberOf: readonly string[]): SQL {
  const content = sql.param([...CONTENT_ACTIONS]);
  const mine = sql.param([...memberOf]);
  const isContent = sql`a.action = ANY(${content}::text[])`;
  /** What the entry and its live record say, without looking at the record's other entries. */
  const own = sql`(${isContent} AND (
    NOT a.team_ids <@ ${OPEN}
    OR (a.target_type = 'issue' AND EXISTS (SELECT 1 FROM issues i
             WHERE i.id = a.target_id AND NOT ARRAY[i.team_id] <@ ${OPEN}))
    OR (a.target_type = 'project' AND EXISTS (SELECT 1 FROM projects p
             WHERE p.id = a.target_id AND p.lead_team_id IS NOT NULL
               AND NOT ARRAY[p.lead_team_id] <@ ${OPEN}))
    -- A document's team, or the lead team of its project; a workspace document has neither.
    OR (a.target_type = 'document' AND EXISTS (SELECT 1 FROM documents d
             LEFT JOIN projects dp ON dp.id = d.project_id
             WHERE d.id = a.target_id
               AND NOT array_remove(ARRAY[d.team_id, dp.lead_team_id], NULL) <@ ${OPEN}))
    -- No team stored and the record gone: nothing says it was public.
    OR (cardinality(a.team_ids) = 0 AND ${gone(sql`a.target_type`, sql`a.target_id`)})
  ))`;

  const where: SQL[] = [];
  const { actions, actorId, actorKind, from, to, ip, target, cursor } = filters;
  if (actions !== undefined) where.push(sql`a.action = ANY(${sql.param([...actions])}::text[])`);
  if (actorId !== undefined) where.push(sql`a.actor_id = ${actorId}::uuid`);
  if (actorKind !== undefined) where.push(sql`a.actor_kind = ${actorKind}`);
  if (from !== undefined) where.push(sql`a.occurred_at >= ${from}::timestamptz`);
  if (to !== undefined) where.push(sql`a.occurred_at < ${to}::timestamptz`);
  // As stored: without a zone, and IPv4 for a mapped address.
  if (ip !== undefined) where.push(sql`a.ip = ${normalizeIp(ip) ?? ip}::inet`);
  if (target !== undefined) {
    // A hidden entry never matches: the answer would say what it is about (§5). One record, so
    // what its other entries say is one question for the whole statement.
    // Filtered before the page is cut, so the page is still full when many are hidden.
    const type = sql`${target.type}::text`;
    const id = sql`${target.id}::uuid`;
    where.push(
      sql`a.target_type = ${target.type} AND a.target_id = ${target.id}::uuid AND NOT ${own}
        AND NOT (${isContent} AND (SELECT ${gone(type, id)} AND ${namesClosed(type, id)}))`,
    );
  }
  if (cursor !== undefined) {
    const { ms, id } = decodeCursor(cursor);
    where.push(
      sql`(a.occurred_at, a.id) < (${new Date(ms).toISOString()}::timestamptz, ${id}::uuid)`,
    );
  }

  return sql`WITH open_teams AS MATERIALIZED (
      SELECT coalesce(array_agg(t.id), '{}'::uuid[]) AS ids FROM teams t
       WHERE NOT t.private OR t.id = ANY(${mine}::uuid[])
    ),
    picked AS MATERIALIZED (
      -- The page's rows first, by the date index: what each one may show is then asked of
      -- these alone. NULLS LAST is how the indexes are declared; neither column has nulls.
      SELECT a.* FROM audit_log a
        ${where.length > 0 ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
       ORDER BY a.occurred_at DESC NULLS LAST, a.id DESC NULLS LAST
       LIMIT ${filters.limit + 1}
    ),
    page AS MATERIALIZED (SELECT a.*, ${own} AS own_hidden FROM picked a),
    shut AS MATERIALIZED (
      SELECT r.target_type, r.target_id
        FROM (SELECT DISTINCT a.target_type, a.target_id FROM page a
               WHERE a.target_type IN ('issue', 'project', 'document')
                 AND ${isContent} AND NOT a.own_hidden) r
       WHERE ${gone(sql`r.target_type`, sql`r.target_id`)}
         AND ${namesClosed(sql`r.target_type`, sql`r.target_id`)}
    )
    SELECT a.id::text AS id,
      (extract(epoch FROM a.occurred_at) * 1000)::bigint::text AS at_ms,
      a.action, a.actor_kind, u.id::text AS actor_id, u.name AS actor_name,
      a.api_key_id::text AS api_key_id, host(a.ip) AS ip,
      a.target_type, a.target_id::text AS target_id,
      CASE a.target_type
        WHEN 'user' THEN (SELECT name FROM users WHERE id = a.target_id)
        WHEN 'team' THEN (SELECT key FROM teams WHERE id = a.target_id)
        WHEN 'issue' THEN (SELECT t.key || '-' || i.number FROM issues i
                             JOIN teams t ON t.id = i.team_id WHERE i.id = a.target_id)
        WHEN 'project' THEN (SELECT name FROM projects WHERE id = a.target_id)
        WHEN 'document' THEN (SELECT nullif(title, '') FROM documents WHERE id = a.target_id)
        WHEN 'api_key' THEN (SELECT name FROM api_keys WHERE id = a.target_id)
        WHEN 'invite' THEN (SELECT email FROM invites WHERE id = a.target_id)
        WHEN 'workspace' THEN (SELECT name FROM workspace LIMIT 1)
      END AS target_label,
      a.data,
      (a.own_hidden OR (${isContent} AND EXISTS (SELECT 1 FROM shut x
         WHERE x.target_type = a.target_type AND x.target_id = a.target_id))) AS hidden
    FROM page a
    LEFT JOIN users u ON u.id = a.actor_id
    ORDER BY a.occurred_at DESC, a.id DESC`;
}

/** One row as the caller sees it: a hidden one keeps its time, person, source and event only. */
export function entryOfRow(input: unknown): AuditEntryOutput {
  const row = Row.parse(input);
  const shown = !row.hidden;
  return {
    id: row.id,
    occurredAt: new Date(Number(row.at_ms)).toISOString(),
    action: row.action,
    actorKind: row.actor_kind,
    actor: row.actor_id === null ? null : { id: row.actor_id, name: row.actor_name ?? '' },
    apiKeyId: shown ? row.api_key_id : null,
    ip: shown ? row.ip : null,
    target:
      shown && row.target_type !== null
        ? { type: row.target_type, id: row.target_id, label: row.target_label }
        : null,
    data: shown ? row.data : {},
    detailHidden: row.hidden,
  };
}

export default handler(auditList, async (ctx, input) => {
  const actor = ctx.refs['actor'];
  const actorId = actor !== undefined && 'id' in actor ? actor.id : undefined;
  const { actor: _ref, ...filters } = input;
  const { rows } = await withAuditTimeout(async () => {
    await ctx.tx.execute(AUDIT_SETTINGS);
    return ctx.tx.execute(auditQuery({ ...filters, actorId }, ctx.actor.memberOf));
  });
  const page = rows.slice(0, input.limit).map(entryOfRow);
  const last = page.at(-1);
  return {
    entries: page,
    nextCursor:
      rows.length > input.limit && last !== undefined
        ? encodeCursor({ ms: Date.parse(last.occurredAt), id: last.id })
        : null,
  };
});
