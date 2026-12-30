/**
 * `issue.moveTeam` and its preview (SPEC-031 §4–§6). Both read the same facts and run the same
 * plan; the move reads them again under its locks and compares the digest the caller confirmed.
 */
import {
  canTriage,
  issueIdentifier,
  isStatusCategory,
  TRIAGE_MESSAGES,
  triageMoveEntry,
  triageOutcome,
  triageSideEffects,
  issueJoinsProject,
  issueLockModeOf,
  parentScopeAllows,
  planIssueMove,
  projectTeamId,
  statusSideEffects,
  type MoveLabel,
  type MoveStatus,
} from '@surface/domain';
import * as ops from '@surface/operations';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { LOCKS } from '../../db/locks.js';
import {
  issueHistory,
  issueIdentifierAliases,
  issueRelations,
  issues,
  labels,
  projects,
  projectTeams,
  teamMemberships,
  teams,
  workflowStatuses,
} from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { visibleTo } from '../../executor/list.js';
import { lockIssueForWrite } from '../../issues/lifecycle.js';
import { firstSortKey, nextIssueNumber } from '../../issues/numbering.js';
import { writePlanningHistory } from '../../issues/planning-history.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { resolved } from '../teams/shared.js';
import { lockIssueTree } from './planning.js';

function conflict(message: string): SurfaceError {
  return new SurfaceError('CONFLICT', message);
}

const CHANGED = 'This issue changed since you reviewed the move. Review it again.';

type IssueRow = typeof issues.$inferSelect;

async function gather(ctx: HandlerContext, issue: IssueRow, targetId: string) {
  const { tx } = ctx;
  if (issue.deletedAt !== null || issue.archivedAt !== null) {
    throw conflict('Restore this issue before moving it to another team.');
  }
  const teamRows = await tx
    .select()
    .from(teams)
    .where(inArray(teams.id, [issue.teamId, targetId]));
  const source = teamRows.find((t) => t.id === issue.teamId);
  const target = teamRows.find((t) => t.id === targetId);
  if (source === undefined || target === undefined) throw conflict(CHANGED);
  if (source.id === target.id) {
    const message = `The issue is already in ${target.key}. Pick another team.`;
    throw new SurfaceError('INVALID_INPUT', message, { issues: [{ path: ['team'], message }] });
  }

  const statusRows = await tx
    .select()
    .from(workflowStatuses)
    .where(inArray(workflowStatuses.teamId, [source.id, target.id]));
  const statuses = statusRows.flatMap((s) =>
    isStatusCategory(s.category) && s.category !== 'triage'
      ? [{ teamId: s.teamId, id: s.id, name: s.name, category: s.category, position: s.position }]
      : [],
  );
  const current = statusRows.find((s) => s.id === issue.statusId);
  if (current === undefined || !isStatusCategory(current.category)) throw conflict(CHANGED);
  const status: MoveStatus = {
    id: current.id,
    name: current.name,
    category: current.category,
    position: current.position,
  };

  const labelRows = await tx
    .select()
    .from(labels)
    .where(or(isNull(labels.teamId), inArray(labels.teamId, [source.id, target.id])));
  const groupName = new Map(labelRows.map((l) => [l.id, l.name]));
  const asLabel = (l: (typeof labelRows)[number]): MoveLabel => ({
    id: l.id,
    name: l.name,
    teamId: l.teamId,
    group: l.parentId === null ? null : (groupName.get(l.parentId) ?? null),
  });
  const planned = planIssueMove({
    status,
    labels: labelRows.filter((l) => issue.labelIds.includes(l.id)).map(asLabel),
    estimate: issue.estimate,
    target: {
      statuses: statuses.filter((s) => s.teamId === target.id),
      defaultStatusId: target.defaultStatusId,
      labels: labelRows
        .filter((l) => l.teamId === target.id && !l.isGroup && l.archivedAt === null)
        .map(asLabel),
      estimate: {
        scale: target.estimateScale,
        extended: target.estimateExtended,
        allowZero: target.estimateAllowZero,
      },
    },
  });
  if (planned === undefined) throw conflict(`${target.key} has no statuses. Add one first.`);

  // SPEC-042 §4.2, §5: where it lands with triage, and who may take it out of the source queue.
  const fromTriage = current.category === 'triage';
  if (fromTriage && !canTriage(ctx.actor, source.id)) {
    throw new SurfaceError('FORBIDDEN', TRIAGE_MESSAGES.notReviewer(source.key));
  }
  const entry = triageMoveEntry({
    targetTriage: target.triageEnabled,
    member: ctx.actor.memberOf.includes(target.id),
    fromTriage,
    duplicate: current.category === 'duplicate',
  });
  const landing = statusRows.find(
    (s) =>
      s.teamId === target.id &&
      (entry === 'triage'
        ? s.category === 'triage'
        : entry === 'default' && s.id === target.defaultStatusId),
  );
  const plan =
    landing !== undefined && isStatusCategory(landing.category)
      ? {
          ...planned,
          status: {
            id: landing.id,
            name: landing.name,
            category: landing.category,
            position: landing.position,
          },
        }
      : planned;

  let keepAssignee = issue.assigneeId !== null;
  if (issue.assigneeId !== null && target.private) {
    const [member] = await tx
      .select({ userId: teamMemberships.userId })
      .from(teamMemberships)
      .where(
        and(eq(teamMemberships.teamId, target.id), eq(teamMemberships.userId, issue.assigneeId)),
      );
    keepAssignee = member !== undefined;
  }

  let project = { keep: false, addTeam: false };
  if (issue.projectId !== null) {
    const [row] = await tx
      .select({ leadTeamId: projects.leadTeamId, deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, issue.projectId));
    if (row !== undefined && row.deletedAt === null) {
      const taking = await tx
        .select({ id: teams.id, private: teams.private })
        .from(projectTeams)
        .innerJoin(teams, eq(teams.id, projectTeams.teamId))
        .where(eq(projectTeams.projectId, issue.projectId));
      const decision = issueJoinsProject(
        { leadTeamId: row.leadTeamId, teams: taking },
        { id: target.id, private: target.private },
      );
      project = decision.ok ? { keep: true, addTeam: decision.addTeam } : project;
    }
  }

  let keepParent = issue.parentId !== null;
  if (issue.parentId !== null) {
    const [parent] = await tx
      .select({ id: teams.id, private: teams.private })
      .from(issues)
      .innerJoin(teams, eq(teams.id, issues.teamId))
      .where(eq(issues.id, issue.parentId));
    keepParent = parent !== undefined && parentScopeAllows(target.id, parent);
  }

  const children = await tx
    .select({
      id: issues.id,
      teamId: issues.teamId,
      visible: sql<boolean>`${visibleTo(ctx.actor, issues.syncGroups, issues.teamId) ?? sql`true`}`,
    })
    .from(issues)
    .where(eq(issues.parentId, issue.id))
    .orderBy(asc(issues.id));
  const detached = children.filter(
    (child) => !parentScopeAllows(child.teamId, { id: target.id, private: target.private }),
  );

  const relations = await tx
    .select({
      id: issueRelations.id,
      sourceId: issueRelations.sourceId,
      sourceTeamId: issueRelations.sourceTeamId,
      targetTeamId: issueRelations.targetTeamId,
      visible: sql<boolean>`${visibleTo(ctx.actor, issueRelations.syncGroups, issueRelations.sourceTeamId) ?? sql`true`}`,
    })
    .from(issueRelations)
    .where(or(eq(issueRelations.sourceId, issue.id), eq(issueRelations.targetId, issue.id)))
    .orderBy(asc(issueRelations.id));
  const otherTeamIds = [
    ...new Set(relations.map((r) => (r.sourceId === issue.id ? r.targetTeamId : r.sourceTeamId))),
  ];
  const privateTeams = new Set(
    otherTeamIds.length === 0
      ? []
      : (
          await tx
            .select({ id: teams.id })
            .from(teams)
            .where(and(inArray(teams.id, otherTeamIds), eq(teams.private, true)))
        ).map((t) => t.id),
  );
  const removed = relations.filter((r) => {
    const other = r.sourceId === issue.id ? r.targetTeamId : r.sourceTeamId;
    return target.private && privateTeams.has(other) && other !== target.id;
  });

  // Only what the actor can see is counted or digested: a hidden sub-issue or relation must not
  // show up as a number in the confirmation (ADR-0035).
  const preview = {
    status: plan.status.name,
    droppedLabels: [...plan.droppedLabels],
    clearsEstimate: issue.estimate !== null && plan.estimate === null,
    clearsCycle: issue.cycleId !== null,
    clearsAssignee: issue.assigneeId !== null && !keepAssignee,
    clearsProject: issue.projectId !== null && !project.keep,
    clearsParent: issue.parentId !== null && !keepParent,
    detachedSubIssues: detached.filter((c) => c.visible).length,
    removedRelations: removed.filter((r) => r.visible).length,
    becomesPublic: source.private && !target.private,
  };
  return {
    source,
    target,
    plan,
    fromCategory: status.category,
    keepAssignee,
    project,
    keepParent,
    detached,
    relations,
    removed,
    preview: { digest: JSON.stringify([target.id, preview]), ...preview },
  };
}

const preview = handler(ops.issueMoveTeamPreview, async (ctx) => {
  const id = resolved(ctx.refs['issue'], 'issue').id;
  const [issue] = await ctx.tx
    .select()
    .from(issues)
    .where(and(eq(issues.id, id), visibleTo(ctx.actor, issues.syncGroups, issues.teamId)));
  if (issue === undefined) throw new SurfaceError('NOT_FOUND', 'Issue not found.');
  return (await gather(ctx, issue, resolved(ctx.refs['team'], 'team').id)).preview;
});

/** History fields that name rows of the source team, dropped when the audience grows. */
const SOURCE_NAMED_FIELDS = new Set([
  'status',
  'labels',
  'cycle',
  'project',
  'milestone',
  'parent',
]);

async function scrubHistory(ctx: HandlerContext, issueId: string): Promise<void> {
  const rows = await ctx.tx
    .select({ id: issueHistory.id, changes: issueHistory.changes })
    .from(issueHistory)
    .where(eq(issueHistory.issueId, issueId))
    .orderBy(asc(issueHistory.id));
  for (const row of rows) {
    const changes = row.changes;
    if (typeof changes !== 'object' || changes === null) continue;
    const kept = Object.entries(changes).filter(([key]) => !SOURCE_NAMED_FIELDS.has(key));
    if (kept.length === Object.keys(changes).length) continue;
    await ctx.repo.update('IssueHistory', row.id, { changes: Object.fromEntries(kept) });
  }
}

const move = handler(ops.issueMoveTeam, async (ctx, input) => {
  const { tx } = ctx;
  const id = resolved(ctx.refs['issue'], 'issue').id;
  const targetId = resolved(ctx.refs['team'], 'team').id;

  // SPEC-031 §5: order lock, tree lock, team rows in ascending id, then the issue row.
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${LOCKS.issueOrder}::bigint)`);
  await lockIssueTree(ctx);
  const [seen] = await tx
    .select({ teamId: issues.teamId, projectId: issues.projectId })
    .from(issues)
    .where(eq(issues.id, id));
  if (seen === undefined) throw conflict(CHANGED);
  const related = await tx
    .select({ source: issueRelations.sourceTeamId, target: issueRelations.targetTeamId })
    .from(issueRelations)
    .where(or(eq(issueRelations.sourceId, id), eq(issueRelations.targetId, id)));
  const teamIds = [
    ...new Set([seen.teamId, targetId, ...related.flatMap((r) => [r.source, r.target])]),
  ].sort();
  for (const teamId of teamIds) {
    await tx
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.id, teamId))
      .for(teamId === targetId ? 'no key update' : 'share');
  }
  await tx
    .select({ id: workflowStatuses.id })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.teamId, targetId))
    .orderBy(asc(workflowStatuses.id))
    .for('key share');
  await tx
    .select({ id: labels.id })
    .from(labels)
    .where(eq(labels.teamId, targetId))
    .orderBy(asc(labels.id))
    .for('key share');
  if (seen.projectId !== null) {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, seen.projectId))
      .for('no key update');
  }
  const locked = await lockIssueForWrite(
    tx,
    id,
    { actor: ctx.actor },
    issueLockModeOf('issue.update'),
  );
  if (locked.teamId !== seen.teamId || locked.projectId !== seen.projectId) throw conflict(CHANGED);

  const facts = await gather(ctx, locked, targetId);
  if (input.expect !== undefined && input.expect !== facts.preview.digest) throw conflict(CHANGED);
  const { source, target, plan } = facts;

  if (source.private) await scrubHistory(ctx, id);

  const number = await nextIssueNumber(tx, target.id);
  const sortOrder = await firstSortKey(tx, target.id);
  if (locked.number !== null) {
    await tx
      .insert(issueIdentifierAliases)
      .values({
        identifier: issueIdentifier(source.key, locked.number),
        issueId: id,
        fromTeamId: source.id,
      })
      .onConflictDoNothing();
  }
  const stamps = statusSideEffects<Date>(
    facts.fromCategory,
    plan.status.category,
    ctx.now(),
    locked,
  );
  await ctx.repo.moveIssue(id, {
    teamId: target.id,
    number,
    sortOrder,
    statusId: plan.status.id,
    startedAt: stamps.startedAt,
    completedAt: stamps.completedAt,
    canceledAt: stamps.canceledAt,
    labelIds: [...plan.labelIds],
    estimate: plan.estimate,
    cycleId: null,
    // Entering the new team's Triage starts a new wait, even from the old team's (§4.2).
    ...(plan.status.category === 'triage'
      ? { triagedAt: null, snoozedUntil: null }
      : triageSideEffects<Date>(facts.fromCategory, plan.status.category, ctx.now(), locked)),
    ...(facts.keepAssignee ? {} : { assigneeId: null }),
    ...(facts.project.keep ? {} : { projectId: null, projectMilestoneId: null }),
    ...(facts.keepParent ? {} : { parentId: null, subIssueSortOrder: null }),
  });
  if (facts.project.keep && facts.project.addTeam && locked.projectId !== null) {
    await ctx.repo.insert('ProjectTeam', {
      id: projectTeamId(locked.projectId, target.id),
      projectId: locked.projectId,
      teamId: target.id,
    });
  }
  if (facts.detached.length > 0) {
    await ctx.repo.updateWhere(
      'Issue',
      facts.detached.map((child) => child.id),
      { parentId: null, subIssueSortOrder: null },
      { touchUpdatedAt: false },
    );
  }
  const removedIds = new Set(facts.removed.map((r) => r.id));
  if (removedIds.size > 0) await ctx.repo.deleteWhere('IssueRelation', 'id', [...removedIds]);
  for (const relation of facts.relations) {
    if (removedIds.has(relation.id)) continue;
    await ctx.repo.update(
      'IssueRelation',
      relation.id,
      relation.sourceId === id ? { sourceTeamId: target.id } : { targetTeamId: target.id },
    );
  }
  await refreshSourceOpen(ctx, id);
  const changes = { team: { from: { id: source.id }, to: { id: target.id } } };
  await writePlanningHistory(ctx, { id, teamId: target.id }, 'moved_team', changes);
  const entered = plan.status.category === 'triage';
  const left = facts.fromCategory === 'triage' && !entered;
  const subject = { type: 'issue', id } as const;
  ctx.emit({
    type: 'issue.updated',
    subject,
    changes,
    ...(entered && { data: { triage: true } }),
    ...(left && { data: { triaged: true } }),
  });
  if (left) {
    const data = { outcome: triageOutcome(plan.status.category) };
    ctx.emit({ type: 'issue.triaged', subject, data });
  }
  return { id, identifier: issueIdentifier(target.key, number) };
});

export const MOVE_HANDLERS = [preview, move] as const;
