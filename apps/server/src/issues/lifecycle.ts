/**
 * `lockIssueForWrite` (SPEC-011 §4.8, SPEC-015 §4.4): the one way an issue write, or a write to
 * one of its children, starts. It locks the issue row, reads its lifecycle state, and applies the
 * mode's rule. Each handler takes its mode from the lifecycle rule table (`issueLockModeOf`,
 * `packages/domain/src/issue-lifecycle.ts`), and `issue-lifecycle-table.test.ts` checks it does.
 *
 * Lock order (SPEC-011 §4.8): workspace row → team row → status and label rows → issue rows in
 * ascending id → thread root comment. The caller takes anything before the issue first. This
 * helper reads no team row while it holds the lock, except to word a refusal, which rolls the
 * transaction back anyway.
 */
import {
  issueIdentifier,
  type IssueChangeSet,
  lifecycleOf,
  lifecycleRefusal,
  lockRefusal,
  type Actor,
  type IssueLifecycle,
  type IssueLockMode,
} from '@surface/domain';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { attachments, issues, teams } from '../db/schema/index.js';
import type { HandlerContext } from '../executor/context.js';
import { refNotFound } from '../executor/refs/resolve.js';
import { SurfaceError } from '../executor/errors.js';
import { visibleTo } from '../executor/list.js';
import type { ModelName, ModelRow } from '../sync/models.js';
import { historyWriteContext, writeLifecycleEntry, writeUpdatedHistory } from './history.js';

/**
 * - `edit`: a direct edit by a user, API or MCP actor. Archived or deleted is `CONFLICT`
 *   (SPEC-015 §4.3), even for an edit that would change nothing (SPEC-011 E12).
 * - `lifecycle`: delete, restore, purge. Returns the state; the handler applies SPEC-015 §4.2.
 * - `cascade`: settings cascades and system jobs. No lifecycle check.
 */
export type { IssueLockMode };

/** The locked issue row and its lifecycle state, so the handler re-reads nothing it holds. */
export type LockedIssue = ModelRow<'Issue'> & { readonly state: IssueLifecycle };

/**
 * Locks `ids` in one statement (`SELECT … WHERE id IN (…) ORDER BY id FOR UPDATE`) as `ctx.actor`
 * sees them: the same `visibleTo` filter as `lockIssueForWrite`, so the actor's sync groups and an
 * API key's `teamIds` both apply (SPEC-022 §5, PLAN-022 S9a). It **never throws**: an id with no
 * row and an id the actor can't see are both simply absent, so a caller words them the same way
 * (`refNotFound('IssueRef', …)`). Rows come back in ascending id with their lifecycle state, and
 * no mode is applied: use `refusalOf` for that. A bulk call skips a refused element instead of
 * rolling back, so it needs the rows and not a throw.
 */
export async function lockIssuesForWrite(
  tx: NodePgDatabase,
  ids: readonly string[],
  ctx: { readonly actor: Actor },
): Promise<LockedIssue[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(issues)
    .where(
      and(inArray(issues.id, [...ids]), visibleTo(ctx.actor, issues.syncGroups, issues.teamId)),
    )
    .orderBy(asc(issues.id))
    .for('update');
  return rows.map((row) => ({ ...row, state: lifecycleOf(row) }));
}

/**
 * What `mode` refuses a locked issue for, or undefined: the pure rule `lockIssueForWrite` applies
 * (SPEC-015 §4.3). The caller words a refusal with `lifecycleRefusal(identifier, refusal)`.
 */
export function refusalOf(mode: IssueLockMode, locked: Pick<LockedIssue, 'state'>) {
  return lockRefusal(mode, locked.state);
}

/**
 * `ENG-42` for each row, in ONE plain `SELECT` after the issue locks (a plain read takes no row
 * lock, SPEC-011 §4.8): the team keys a bulk call needs to word its refusals. It is the only read
 * of a team row under the issue locks.
 */
export async function identifiersOf(
  tx: NodePgDatabase,
  rows: readonly { readonly id: string; readonly teamId: string; readonly number: number | null }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (rows.length === 0) return out;
  const teamIds = [...new Set(rows.map((r) => r.teamId))];
  const found = await tx
    .select({ id: teams.id, key: teams.key })
    .from(teams)
    .where(inArray(teams.id, teamIds));
  const keys = new Map(found.map((t) => [t.id, t.key]));
  for (const row of rows) {
    const key = keys.get(row.teamId);
    // `number` is never null on the server (issues_number_check); the fallback only types it.
    out.set(
      row.id,
      key !== undefined && row.number !== null ? issueIdentifier(key, row.number) : 'This issue',
    );
  }
  return out;
}

/**
 * Locks issue `issueId` (`SELECT … FOR UPDATE`) as `ctx.actor` sees it: filtered by its sync
 * groups and its API key's teams, so a missing or invisible issue is `NOT_FOUND`, worded like an
 * `IssueRef` that matches nothing (SPEC-011 E13), at `ctx.path` (default `['issue']`, the
 * input field most operations name it by). Then applies `mode`. It is `lockIssuesForWrite` with
 * one id, plus the throwing.
 */
export async function lockIssueForWrite(
  tx: NodePgDatabase,
  issueId: string,
  ctx: { readonly actor: Actor; readonly path?: readonly (string | number)[] },
  mode: IssueLockMode,
): Promise<LockedIssue> {
  const [issue] = await lockIssuesForWrite(tx, [issueId], ctx);
  if (!issue) throw refNotFound('IssueRef', issueId, ctx.path ?? ['issue']);
  const refused = refusalOf(mode, issue);
  if (refused !== undefined) {
    throw new SurfaceError('CONFLICT', lifecycleRefusal(await identifierOf(tx, issue), refused));
  }
  return issue;
}

/**
 * `ENG-42`, for a refusal message. A plain read (no lock), after the issue lock: only a refusal
 * reads it, and the refusal rolls the transaction back anyway (SPEC-011 §4.8).
 */
export async function identifierOf(
  tx: NodePgDatabase,
  issue: { readonly teamId: string; readonly number: number | null },
): Promise<string> {
  const [team] = await tx.select({ key: teams.key }).from(teams).where(eq(teams.id, issue.teamId));
  // `number` is never null on the server (issues_number_check); the fallback only types it.
  return team && issue.number !== null ? issueIdentifier(team.key, issue.number) : 'This issue';
}

// ---------------------------------------------------------------------------------------------
// Restore re-logs the issue's eager children (SPEC-015 §5.1, AC-21)

/** At most this many rows of one model per issue are logged again (SPEC-014 D20: 100 attachments). */
export const RESTORE_RELOG_LIMIT = 100;

/**
 * An eager child model of issues that the client drops with its issue (SPEC-011 §5.7), so a
 * restore must log its rows again: one `U` each, through `repo.updateWhere` with an empty patch
 * and `touchUpdatedAt: false`, after the Issue's `V` or `U` and in the same transaction.
 */
export interface RestoreRelogStep {
  readonly model: ModelName;
  /** The ids of the issue's rows of `model`, ascending, at most `limit`. */
  ids(tx: NodePgDatabase, issueId: string, limit: number): Promise<string[]>;
}

/** A step for a model whose table has an `issue_id` column (Attachment, PLAN-014 S4a). */
export function relogByIssueId(
  model: ModelName,
  table: { readonly id: AnyPgColumn; readonly issueId: AnyPgColumn } & PgTable,
): RestoreRelogStep {
  return {
    model,
    async ids(tx, issueId, limit) {
      const rows = await tx
        .select({ id: table.id })
        .from(table)
        .where(eq(table.issueId, issueId))
        .orderBy(asc(table.id))
        .limit(limit);
      return rows.flatMap((row) => (typeof row.id === 'string' ? [row.id] : []));
    },
  };
}

/**
 * The registered steps (append-only, like the purge steps): the issue's Attachment rows
 * (SPEC-014 §4.1, PLAN-014 S4a), at most `RESTORE_RELOG_LIMIT` (SPEC-014 D20).
 */
export const RESTORE_RELOG_STEPS: readonly RestoreRelogStep[] = [
  relogByIssueId('Attachment', attachments),
];

// ---------------------------------------------------------------------------------------------
// History of lifecycle transitions (SPEC-015 §4.8)

/**
 * The history kinds of a lifecycle transition (SPEC-015 §4.8); never folded, `changes` empty.
 * `archived` is the auto-archive job's (actor `system`, PLAN-015 S3).
 */
export type LifecycleHistoryKind = 'deleted' | 'restored' | 'archived';

/**
 * Writes the history entry of `issue`'s transition, in `ctx`'s transaction, as `ctx.actor` (its
 * kind and key): one IssueHistory insert through `ctx.repo` with empty `changes`, never folded
 * (`writeLifecycleEntry`, `issues/history.ts`). The handlers call it once per transition, never
 * for a no-op.
 */
export async function writeLifecycleHistory(
  ctx: HandlerContext,
  kind: LifecycleHistoryKind,
  issue: ModelRow<'Issue'>,
): Promise<void> {
  await writeLifecycleEntry(historyWriteContext(ctx), kind, issue);
}

/**
 * Writes the `updated` history entry of an auto-close (SPEC-015 §4.8): the status change with the
 * statuses' names snapshotted, actor = system (`ctx.actor`), shown as "Issue was automatically
 * closed". Never folded: the system actor created no issue, and the change isn't description-only
 * (`historyWrite`, SPEC-011 §4.4). `changes` is the change set the `issue.updated` event carries
 * (`statusId`, and no other field). Called after the issue lock, as the writer requires.
 */
export async function writeAutoCloseHistory(
  ctx: HandlerContext,
  issue: ModelRow<'Issue'>,
  changes: IssueChangeSet,
): Promise<void> {
  await writeUpdatedHistory(historyWriteContext(ctx), issue, changes);
}
