/**
 * The audit log's writer (SPEC-071 §4.3, §4.4): the only code that inserts into `audit_log`.
 *
 * - In an operation, the executor inserts through the operation's transaction, so an entry and
 *   its change commit or roll back together.
 * - In a route, `auditRecorder` logs the line and then inserts on its own connection. A failed
 *   insert is logged and never blocks the request.
 *
 * An entry holds ids and our own words only: never an email, password, token, key name, title or
 * any other text a person typed.
 */
import { isIP } from 'node:net';
import type { Actor, AuditActorKind, AuditTargetType } from '@surface/domain';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { audit, type AuditFields, type AuditLine } from '../auth/audit.js';
import type { Pool } from '../db/pool.js';
import { auditLog } from '../db/schema/audit.js';
import { uuidv7 } from '../db/uuidv7.js';
import { loggableError } from '../executor/log-error.js';
import type { RowChange } from '../sync/repo.js';
import { AUDIT_DATA } from './schemas.js';

export type AuditEntry = typeof auditLog.$inferInsert;

type ErrorLog = { error(object: object, message: string): void };

/** Who and from where, for every entry of one call. */
export interface AuditSource {
  readonly actorKind: AuditActorKind;
  readonly actorId?: string | undefined;
  readonly apiKeyId?: string | undefined;
  readonly ip?: string | undefined;
  readonly now: Date;
  readonly log: ErrorLog;
}

export function sourceOfActor(
  actor: Actor,
  rest: Pick<AuditSource, 'ip' | 'now' | 'log'>,
): AuditSource {
  return { actorKind: actor.kind, actorId: actor.userId, apiKeyId: actor.apiKey?.id, ...rest };
}

const uuid = z.uuid();
const idOrNull = (value: unknown): string | null =>
  typeof value === 'string' && uuid.safeParse(value).success ? value : null;

function targetOf({ event, fields }: AuditLine): {
  readonly type: AuditTargetType;
  readonly id: unknown;
} {
  switch (event) {
    case 'user.invited':
    case 'invite.revoked':
      return { type: 'invite', id: fields.inviteId };
    case 'team.privacy_changed':
    case 'team.member_added':
    case 'team.member_removed':
      return { type: 'team', id: fields.teamId };
    case 'workspace.updated':
    case 'workspace.signup_policy_changed':
    case 'api_settings.updated':
    case 'backup.restored':
      return { type: 'workspace', id: fields.workspaceId };
    case 'api_key.created':
    case 'api_key.revoked':
      return { type: 'api_key', id: fields.apiKeyId };
    case 'issue.purged':
      return { type: 'issue', id: fields.issueId };
    case 'project.purged':
      return { type: 'project', id: fields.projectId };
    case 'document.purged':
      return { type: 'document', id: fields.documentId };
    case 'issues.exported':
    case 'workspace.exported':
    case 'issues.imported':
      return fields.teamId === undefined
        ? { type: 'workspace', id: fields.workspaceId }
        : { type: 'team', id: fields.teamId };
    case 'auth.login':
    case 'auth.login_failed':
    case 'auth.password_changed':
    case 'auth.password_reset':
    case 'auth.password_reset_failed':
    case 'user.joined':
    case 'user.role_changed':
    case 'user.deactivated':
    case 'user.reactivated':
    // Never a line: the executor builds it itself (`executedEntry`).
    case 'operation.executed':
      return { type: 'user', id: fields.userId };
  }
}

/** `data` for one action, or `{}` when a value isn't one its schema allows (§4.3). */
function dataOf(
  action: keyof typeof AUDIT_DATA,
  fields: AuditFields | Readonly<Record<string, unknown>>,
  log: ErrorLog,
): Record<string, unknown> {
  const schema = AUDIT_DATA[action];
  const picked: Record<string, unknown> = {};
  for (const key of Object.keys(schema.shape)) {
    const value: unknown = Reflect.get(fields, key);
    if (value !== undefined) picked[key] = value;
  }
  const parsed = schema.safeParse(picked);
  // Names the action only: the rejected value must not reach the log either.
  if (!parsed.success) log.error({ action }, 'audit data did not match its schema');
  return parsed.success ? parsed.data : {};
}

function entry(
  source: AuditSource,
  rest: Pick<AuditEntry, 'action' | 'targetType' | 'targetId' | 'teamIds' | 'data'>,
): AuditEntry {
  return {
    id: uuidv7(),
    occurredAt: source.now,
    actorKind: source.actorKind,
    actorId: idOrNull(source.actorId),
    apiKeyId: idOrNull(source.apiKeyId),
    // `inet` refuses anything else, and a bad address must not fail the operation.
    ip: source.ip !== undefined && isIP(source.ip) !== 0 ? source.ip : null,
    ...rest,
  };
}

/**
 * The entry of one `audit()` line, or `undefined` for a line that is only logged: a refusal
 * during a lockout writes no row, so it can't flood the table (§4.4).
 */
export function entryOfLine(line: AuditLine, source: AuditSource): AuditEntry | undefined {
  const { event, fields } = line;
  if (fields.reason === 'locked') return undefined;
  const target = targetOf(line);
  const teamIds = [...(fields.teamIds ?? []), ...(fields.teamId ? [fields.teamId] : [])];
  return entry(source, {
    action: event,
    targetType: target.type,
    targetId: idOrNull(target.id),
    teamIds: [...new Set(teamIds)].filter((id) => idOrNull(id) !== null),
    data: dataOf(event, fields, source.log),
  });
}

/** The record types `operation.executed` can point at, most specific first. */
const RECORD_TYPES = ['issue', 'project', 'document', 'team', 'user', 'workspace'] as const;

const MODEL_TYPES: Readonly<Record<string, (typeof RECORD_TYPES)[number]>> = {
  Issue: 'issue',
  Project: 'project',
  Team: 'team',
  User: 'user',
  Workspace: 'workspace',
};

function field(change: RowChange, name: string): string | undefined {
  const value = change.row?.[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * `operation.executed` (§4.2): a committed API or MCP mutation with no event of its own. It names
 * the changed record when there is exactly one, and every team any change touches (E-3).
 */
function executedEntry(
  operation: string,
  changes: readonly RowChange[],
  source: AuditSource,
): AuditEntry {
  const teamIds = new Set<string>();
  const records = new Map<(typeof RECORD_TYPES)[number], Set<string>>();
  const note = (type: (typeof RECORD_TYPES)[number], id: string) =>
    records.set(type, (records.get(type) ?? new Set()).add(id));
  for (const change of changes) {
    for (const group of change.groups) {
      if (group.startsWith('team:')) teamIds.add(group.slice('team:'.length));
    }
    for (const name of ['teamId', 'leadTeamId']) {
      const id = field(change, name);
      if (id !== undefined) teamIds.add(id);
    }
    if (change.model === 'Team') teamIds.add(change.id);
    const own = MODEL_TYPES[change.model];
    const issueId = field(change, 'issueId');
    const projectId = field(change, 'projectId');
    if (own !== undefined) note(own, change.id);
    else if (issueId !== undefined) note('issue', issueId);
    else if (projectId !== undefined) note('project', projectId);
  }
  const type = RECORD_TYPES.find((candidate) => records.has(candidate));
  const ids = type === undefined ? [] : [...(records.get(type) ?? [])];
  const count = type === undefined ? new Set(changes.map((c) => c.id)).size : ids.length;
  const [only] = ids;
  const one = ids.length === 1 ? idOrNull(only) : null;
  return entry(source, {
    action: 'operation.executed',
    targetType: one === null ? null : (type ?? null),
    targetId: one,
    teamIds: [...teamIds].filter((id) => idOrNull(id) !== null),
    data: dataOf('operation.executed', { operation, count }, source.log),
  });
}

/**
 * The entries of one operation attempt. Empty, with no query to follow, unless the handler
 * recorded a line or an API or MCP mutation changed something.
 */
export function operationEntries(
  {
    operation,
    lines,
    changes,
  }: {
    readonly operation: string;
    readonly lines: readonly AuditLine[];
    readonly changes: () => readonly RowChange[];
  },
  source: AuditSource,
): AuditEntry[] {
  const own = lines.flatMap((line) => entryOfLine(line, source) ?? []);
  if (own.length > 0 || (source.actorKind !== 'api' && source.actorKind !== 'mcp')) return own;
  const changed = changes();
  return changed.length === 0 ? [] : [executedEntry(operation, changed, source)];
}

export async function insertAuditEntries(
  db: NodePgDatabase,
  entries: readonly AuditEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await db.insert(auditLog).values([...entries]);
}

/** Writes entries outside any operation, on a connection of the pool. */
export type AuditWriter = (entries: readonly AuditEntry[]) => Promise<void>;

export function poolAuditWriter(pool: Pool): AuditWriter {
  return (entries) => insertAuditEntries(drizzle({ client: pool, casing: 'snake_case' }), entries);
}

/** `audit()` for a route: logs the line, then stores it. It never rejects (AC-10). */
export type AuditRecorder = (
  log: Parameters<typeof audit>[0] & ErrorLog,
  ...line: Parameters<typeof audit> extends [unknown, ...infer Rest] ? Rest : never
) => Promise<void>;

export function auditRecorder(
  write: AuditWriter,
  clock: () => Date = () => new Date(),
): AuditRecorder {
  return async (log, event, fields, message) => {
    audit(log, event, fields, message);
    try {
      // A route has no actor: the line's user is who did it, or nobody is known.
      const made = entryOfLine(
        { event, fields, message },
        {
          actorKind: fields.userId === undefined ? 'anonymous' : 'user',
          actorId: fields.userId,
          ip: fields.ip,
          now: clock(),
          log,
        },
      );
      if (made !== undefined) await write([made]);
    } catch (error) {
      log.error({ err: loggableError(error), action: event }, 'could not store the audit entry');
    }
  };
}

/** Routes built without a store (tests) only log. */
export const logOnlyRecorder: AuditRecorder = (log, event, fields, message) => {
  audit(log, event, fields, message);
  return Promise.resolve();
};
