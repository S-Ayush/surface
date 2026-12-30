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

/**
 * The statement. `memberOf` is the viewer's teams: a content entry is hidden when a team it
 * touched, or the team its record is in now, is private and not one of them, or can't be found.
 */
export function auditQuery(filters: AuditFilters, memberOf: readonly string[]): SQL {
  const content = sql.param([...CONTENT_ACTIONS]);
  const mine = sql.param([...memberOf]);
  const closed = sql`t.private AND NOT (t.id = ANY(${mine}::uuid[]))`;
  const hidden = sql`(a.action = ANY(${content}::text[]) AND (
    EXISTS (SELECT 1 FROM unnest(a.team_ids) AS x(id) LEFT JOIN teams t ON t.id = x.id
             WHERE t.id IS NULL OR (${closed}))
    OR (a.target_type = 'issue' AND EXISTS (SELECT 1 FROM issues i JOIN teams t ON t.id = i.team_id
             WHERE i.id = a.target_id AND ${closed}))
    OR (a.target_type = 'project' AND EXISTS (SELECT 1 FROM projects p
             JOIN teams t ON t.id = p.lead_team_id WHERE p.id = a.target_id AND ${closed}))
    -- No team stored and the record gone: nothing says it was public. Documents have no table yet.
    OR (cardinality(a.team_ids) = 0 AND CASE a.target_type
          WHEN 'issue' THEN NOT EXISTS (SELECT 1 FROM issues WHERE id = a.target_id)
          WHEN 'project' THEN NOT EXISTS (SELECT 1 FROM projects WHERE id = a.target_id)
          WHEN 'document' THEN true
          ELSE false END)
    -- Another entry on the same record names a private team: it moved there before it was purged.
    OR (a.target_type IN ('issue', 'project', 'document') AND EXISTS (SELECT 1 FROM audit_log s
             CROSS JOIN LATERAL unnest(s.team_ids) AS y(id) JOIN teams t ON t.id = y.id
             WHERE s.target_type = a.target_type AND s.target_id = a.target_id AND ${closed}))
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
    // A hidden entry never matches: the answer would say what it is about (§5).
    where.push(
      sql`a.target_type = ${target.type} AND a.target_id = ${target.id}::uuid AND NOT ${hidden}`,
    );
  }
  if (cursor !== undefined) {
    const { ms, id } = decodeCursor(cursor);
    where.push(
      sql`(a.occurred_at, a.id) < (${new Date(ms).toISOString()}::timestamptz, ${id}::uuid)`,
    );
  }

  return sql`SELECT a.id::text AS id,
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
        WHEN 'api_key' THEN (SELECT name FROM api_keys WHERE id = a.target_id)
        WHEN 'invite' THEN (SELECT email FROM invites WHERE id = a.target_id)
        WHEN 'workspace' THEN (SELECT name FROM workspace LIMIT 1)
      END AS target_label,
      a.data, ${hidden} AS hidden
    FROM audit_log a
    LEFT JOIN users u ON u.id = a.actor_id
    ${where.length > 0 ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
    ORDER BY a.occurred_at DESC, a.id DESC
    LIMIT ${filters.limit + 1}`;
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
  const { rows } = await ctx.tx.execute(auditQuery({ ...filters, actorId }, ctx.actor.memberOf));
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
