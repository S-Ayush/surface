/**
 * The relation handlers (SPEC-030 §4.2, §5.1). A write locks both issue rows in ascending id,
 * then touches the relation rows.
 */
import {
  finalCanonicalId,
  issueChangeSet,
  issueIdentifier,
  normalizeRelation,
  relationHistorySides,
  defineFilterFields,
  relationSyncGroups,
  RELATION_MESSAGES,
  statusSideEffects,
  canTriage,
  TRIAGE_MESSAGES,
  triageSideEffects,
  isSourceOpen,
  isStatusCategory,
  type RelationType,
} from '@surface/domain';
import * as ops from '@surface/operations';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { issueRelations, issues, teams, workflowStatuses } from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { defineFilterModel } from '../../executor/filter-sql.js';
import { defineListModel, visibleTo } from '../../executor/list.js';
import { historyWriteContext, writeUpdatedHistory } from '../../issues/history.js';
import { lockIssueForWrite, type LockedIssue } from '../../issues/lifecycle.js';
import { writePlanningHistory } from '../../issues/planning-history.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { resolved } from '../teams/shared.js';

type InputType = (typeof ops.RELATION_INPUT_TYPES)[number];

function invalid(message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: ['target'], message }] });
}

/** What the caller sees of an issue's relations: rows and other issues filtered by visibility. */
async function relationList(ctx: HandlerContext, issueId: string) {
  const rows = await ctx.tx
    .select()
    .from(issueRelations)
    .where(
      and(
        or(eq(issueRelations.sourceId, issueId), eq(issueRelations.targetId, issueId)),
        visibleTo(ctx.actor, issueRelations.syncGroups, issueRelations.sourceTeamId),
      ),
    )
    .orderBy(asc(issueRelations.createdAt), asc(issueRelations.id));
  return { relations: await relationOutputs(ctx, issueId, rows) };
}

/** The rows as the caller sees them; one whose other issue is hidden or deleted is left out. */
async function relationOutputs(
  ctx: HandlerContext,
  issueId: string,
  rows: readonly (typeof issueRelations.$inferSelect)[],
) {
  if (rows.length === 0) return [];
  const otherIds = [
    ...new Set(rows.map((r) => (r.sourceId === issueId ? r.targetId : r.sourceId))),
  ];
  const others = await ctx.tx
    .select({ id: issues.id, number: issues.number, title: issues.title, key: teams.key })
    .from(issues)
    .innerJoin(teams, eq(teams.id, issues.teamId))
    .where(
      and(
        inArray(issues.id, otherIds),
        isNull(issues.deletedAt),
        visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
      ),
    );
  const byId = new Map(others.map((o) => [o.id, o]));
  return rows.flatMap((row) => {
    const fromSource = row.sourceId === issueId;
    const other = byId.get(fromSource ? row.targetId : row.sourceId);
    if (other === undefined || other.number === null) return [];
    // A duplicate is listed on the duplicate itself; its canonical issue shows it as related.
    const type: InputType =
      row.type === 'blocks'
        ? fromSource
          ? 'blocks'
          : 'blocked_by'
        : row.type === 'duplicate' && fromSource
          ? 'duplicate'
          : 'related';
    return [
      {
        id: row.id,
        type,
        issue: {
          id: other.id,
          identifier: issueIdentifier(other.key, other.number),
          title: other.title,
        },
      },
    ];
  });
}

/** Both issue rows, locked in ascending id (§4.3). */
async function lockBoth(ctx: HandlerContext) {
  const issue = resolved(ctx.refs['issue'], 'issue');
  const target = resolved(ctx.refs['target'], 'target');
  if (issue.id === target.id) throw invalid(RELATION_MESSAGES.self);
  const locked = new Map<string, LockedIssue>();
  for (const id of [issue.id, target.id].sort()) {
    locked.set(
      id,
      await lockIssueForWrite(
        ctx.tx,
        id,
        { actor: ctx.actor, path: [id === issue.id ? 'issue' : 'target'] },
        // Both sides are edited: an archived or deleted issue takes no new or removed links.
        'edit',
      ),
    );
  }
  const a = locked.get(issue.id);
  const b = locked.get(target.id);
  if (a === undefined || b === undefined) throw new Error('A locked issue is missing');
  return { issue: a, target: b };
}

async function teamFacts(ctx: HandlerContext, ids: readonly string[]) {
  const rows = await ctx.tx
    .select({ id: teams.id, private: teams.private })
    .from(teams)
    .where(inArray(teams.id, [...ids]));
  return (id: string) => {
    const row = rows.find((t) => t.id === id);
    if (row === undefined) throw new Error(`Team ${id} is gone`);
    return row;
  };
}

async function recordHistory(
  ctx: HandlerContext,
  kind: 'relation_added' | 'relation_removed',
  type: RelationType,
  source: LockedIssue,
  target: LockedIssue,
) {
  const team = await teamFacts(ctx, [source.teamId, target.teamId]);
  const sides = relationHistorySides(team(source.teamId), team(target.teamId));
  if (sides.source)
    await writePlanningHistory(ctx, source, kind, {
      type,
      side: 'source',
      issue: { id: target.id },
    });
  if (sides.target)
    await writePlanningHistory(ctx, target, kind, {
      type,
      side: 'target',
      issue: { id: source.id },
    });
}

function orient<T extends { readonly id: string }>(input: InputType, issue: T, target: T) {
  const type: RelationType = input === 'blocked_by' ? 'blocks' : input;
  const [from, to] = input === 'blocked_by' ? [target, issue] : [issue, target];
  const ends = normalizeRelation(type, from.id, to.id);
  return ends.sourceId === from.id
    ? { type, source: from, target: to }
    : { type, source: to, target: from };
}

/**
 * `relation.list`, filtered on both sides in SQL (the row's groups and team, and the other
 * issue's), so a hidden relation takes no place in a page or a count (SPEC-030 §6).
 */
function relationListModel(actor: HandlerContext['actor'], issueId: string) {
  return defineListModel({
    table: issueRelations,
    filter: defineFilterModel({
      fields: defineFilterFields({ createdAt: { type: 'instant' } }),
      columns: () => ({ createdAt: sql`${issueRelations.createdAt}` }),
    }),
    order: { createdAt: 'instant' },
    defaultOrder: { field: 'createdAt', direction: 'asc' },
    teamColumn: 'sourceTeamId',
    scope: () => sql`(${issueRelations.sourceId} = ${issueId}::uuid
        OR ${issueRelations.targetId} = ${issueId}::uuid)
      AND EXISTS (SELECT 1 FROM ${issues}
        WHERE ${issues.id} = CASE WHEN ${issueRelations.sourceId} = ${issueId}::uuid
            THEN ${issueRelations.targetId} ELSE ${issueRelations.sourceId} END
          AND ${issues.deletedAt} IS NULL AND ${issues.number} IS NOT NULL
          AND ${visibleTo(actor, issues.syncGroups, issues.teamId) ?? sql`TRUE`})`,
  });
}

const list = handler(ops.relationList, async (ctx, input) => {
  const issueId = resolved(ctx.refs['issue'], 'issue').id;
  const page = await ctx.query.list(relationListModel(ctx.actor, issueId), input);
  return { ...page, nodes: await relationOutputs(ctx, issueId, page.nodes) };
});

const create = handler(ops.relationCreate, async (ctx, input) => {
  const locked = await lockBoth(ctx);
  const oriented = orient(input.type, locked.issue, locked.target);
  const { type, source } = oriented;
  let { target } = oriented;
  if (type === 'duplicate') {
    // A duplicate of a duplicate points at the final canonical issue.
    const canonical = new Map<string, string>();
    let cursor = target.id;
    while (!canonical.has(cursor)) {
      const [row] = await ctx.tx
        .select({ targetId: issueRelations.targetId })
        .from(issueRelations)
        .where(and(eq(issueRelations.sourceId, cursor), eq(issueRelations.type, 'duplicate')));
      if (row === undefined) break;
      canonical.set(cursor, row.targetId);
      cursor = row.targetId;
    }
    const finalId = finalCanonicalId(target.id, (id) => canonical.get(id));
    if (finalId === source.id) throw invalid(RELATION_MESSAGES.self);
    if (finalId !== target.id) {
      const [row] = await ctx.tx
        .select()
        .from(issues)
        .where(
          and(
            eq(issues.id, finalId),
            isNull(issues.deletedAt),
            visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
          ),
        );
      if (row === undefined)
        throw invalid("That issue is a duplicate of an issue you can't see. Pick another issue");
      target = { ...row, state: target.state };
    }
  }
  const team = await teamFacts(ctx, [source.teamId, target.teamId]);
  if (relationSyncGroups(team(source.teamId), team(target.teamId)) === undefined) {
    throw invalid(RELATION_MESSAGES.twoPrivateTeams);
  }
  const existing = await ctx.tx
    .select()
    .from(issueRelations)
    .where(and(eq(issueRelations.sourceId, source.id), eq(issueRelations.type, type)));
  const linked = existing.some((row) => row.targetId === target.id);
  const [status] = await ctx.tx
    .select({ category: workflowStatuses.category })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.id, source.statusId));
  if (status === undefined || !isStatusCategory(status.category))
    throw new Error(`Issue ${source.id} has no status`);
  // Put back into Triage by hand, a duplicate is marked again: the link stands, the status moves.
  const fromTriage = type === 'duplicate' && status.category === 'triage';
  if (linked && !fromTriage) return relationList(ctx, locked.issue.id);
  if (fromTriage && !canTriage(ctx.actor, source.teamId)) {
    const [own] = await ctx.tx
      .select({ key: teams.key })
      .from(teams)
      .where(eq(teams.id, source.teamId));
    throw new SurfaceError('FORBIDDEN', TRIAGE_MESSAGES.notReviewer(own?.key ?? 'this team'));
  }
  if (type === 'duplicate' && !linked && existing.length > 0) {
    // An issue is the source of at most one duplicate row.
    await ctx.repo.deleteWhere(
      'IssueRelation',
      'id',
      existing.map((row) => row.id),
    );
  }
  let category = status.category;
  let statusChange: { from: string; to: string } | undefined;
  if (type === 'duplicate') {
    const [duplicate] = await ctx.tx
      .select({ id: workflowStatuses.id })
      .from(workflowStatuses)
      .where(
        and(eq(workflowStatuses.teamId, source.teamId), eq(workflowStatuses.category, 'duplicate')),
      )
      .orderBy(asc(workflowStatuses.position))
      .limit(1);
    if (duplicate !== undefined && duplicate.id !== source.statusId) {
      await ctx.repo.update('Issue', source.id, {
        statusId: duplicate.id,
        ...statusSideEffects<Date>(category, 'duplicate', ctx.now(), source),
        ...(fromTriage && triageSideEffects<Date>(category, 'duplicate', ctx.now(), source)),
      });
      category = 'duplicate';
      statusChange = { from: source.statusId, to: duplicate.id };
    }
  }
  if (!linked)
    await ctx.repo.insert('IssueRelation', {
      id: input.id ?? uuidv7(),
      type,
      sourceId: source.id,
      targetId: target.id,
      sourceTeamId: source.teamId,
      targetTeamId: target.teamId,
      sourceOpen: isSourceOpen({
        category,
        archivedAt: source.archivedAt,
        deletedAt: source.deletedAt,
      }),
      creatorId: ctx.actor.userId ?? source.creatorId,
    });
  if (type === 'duplicate') await refreshSourceOpen(ctx, source.id);
  if (!linked) await recordHistory(ctx, 'relation_added', type, source, target);
  // Marked again, no relation is added: the status change is the history.
  else if (statusChange !== undefined) {
    const [own] = await ctx.tx
      .select({ defaultStatusId: teams.defaultStatusId })
      .from(teams)
      .where(eq(teams.id, source.teamId));
    if (own?.defaultStatusId) {
      await writeUpdatedHistory(
        historyWriteContext(ctx),
        source,
        issueChangeSet(source, { ...source, statusId: statusChange.to }),
        { defaultStatusId: own.defaultStatusId },
      );
    }
  }
  // SPEC-040 §6: marking a duplicate closes the source issue, which its subscribers hear about.
  // For a duplicate the source is the issue the caller named, so one event says both things.
  ctx.emit({
    type: 'issue.updated',
    subject: { type: 'issue', id: locked.issue.id },
    ...(statusChange === undefined ? {} : { changes: { statusId: statusChange } }),
    ...(fromTriage && statusChange !== undefined && { data: { triaged: true } }),
  });
  if (fromTriage && statusChange !== undefined) {
    ctx.emit({
      type: 'issue.triaged',
      subject: { type: 'issue', id: source.id },
      data: { outcome: 'duplicate' },
    });
  }
  return relationList(ctx, locked.issue.id);
});

/**
 * Removing the duplicate relation puts the issue in its team's default status (SPEC-030 AC-7),
 * unless its status was changed since the mark: a newer one stays. Call it under the issue lock.
 */
async function unmark(ctx: HandlerContext, issue: LockedIssue) {
  const [current] = await ctx.tx
    .select({ category: workflowStatuses.category })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.id, issue.statusId));
  if (current?.category !== 'duplicate') return undefined;
  const [fallback] = await ctx.tx
    .select({ statusId: teams.defaultStatusId, category: workflowStatuses.category })
    .from(teams)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, teams.defaultStatusId))
    .where(eq(teams.id, issue.teamId));
  if (fallback === undefined || !isStatusCategory(fallback.category))
    throw new Error(`Team ${issue.teamId} has no default status`);
  const { statusId } = fallback;
  const stamps = statusSideEffects<Date>('duplicate', fallback.category, ctx.now(), issue);
  await ctx.repo.update('Issue', issue.id, {
    statusId,
    ...(stamps.startedAt !== issue.startedAt && { startedAt: stamps.startedAt }),
    ...(stamps.completedAt !== issue.completedAt && { completedAt: stamps.completedAt }),
    ...(stamps.canceledAt !== issue.canceledAt && { canceledAt: stamps.canceledAt }),
  });
  await refreshSourceOpen(ctx, issue.id);
  const changes = issueChangeSet(issue, { ...issue, statusId });
  await writeUpdatedHistory(historyWriteContext(ctx), issue, changes, {
    defaultStatusId: statusId,
  });
  return changes;
}

const remove = handler(ops.relationDelete, async (ctx, input) => {
  const locked = await lockBoth(ctx);
  const { type, source, target } = orient(input.type, locked.issue, locked.target);
  const rows = await ctx.tx
    .select({ id: issueRelations.id })
    .from(issueRelations)
    .where(
      and(
        eq(issueRelations.type, type),
        eq(issueRelations.sourceId, source.id),
        eq(issueRelations.targetId, target.id),
      ),
    );
  if (rows.length > 0) {
    await ctx.repo.deleteWhere(
      'IssueRelation',
      'id',
      rows.map((row) => row.id),
    );
    const changes = type === 'duplicate' ? await unmark(ctx, source) : undefined;
    await recordHistory(ctx, 'relation_removed', type, source, target);
    ctx.emit({
      type: 'issue.updated',
      subject: { type: 'issue', id: locked.issue.id },
      ...(changes && { changes }),
    });
  }
  return relationList(ctx, locked.issue.id);
});

export const RELATION_HANDLERS = [list, create, remove] as const;
