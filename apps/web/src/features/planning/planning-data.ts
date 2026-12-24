// What the planning screens read from the replica (SPEC-030 §7, SPEC-032 §7, SPEC-033 §7).
import {
  Cycle,
  Issue,
  IssueRelation,
  Project,
  ProjectMilestone,
  Team,
  WorkflowStatus,
} from '@surface/domain/model';
import { compareFractional, cycleDisplayName, issueIdentifier } from './planning-helpers.js';
import type { CycleWordFacts } from '@surface/domain';
import type { ReadonlyPool } from '@surface/sync-client';

export interface Option {
  readonly id: string;
  readonly label: string;
}

export interface IssueLink {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly status: string;
}

export function issueLink(pool: ReadonlyPool, id: string): IssueLink | undefined {
  const issue = pool.get(Issue, id);
  if (issue === undefined || issue.deletedAt !== null) return undefined;
  const team = pool.get(Team, issue.teamId);
  if (team === undefined) return undefined;
  return {
    id,
    identifier: issue.number === null ? team.key : issueIdentifier(team.key, issue.number),
    title: issue.title,
    status: pool.get(WorkflowStatus, issue.statusId)?.name ?? '',
  };
}

export function cycleOptions(pool: ReadonlyPool, teamId: string, keep: string | null): Option[] {
  return pool
    .all(Cycle)
    .filter(
      (c) =>
        c.teamId === teamId && (c.state === 'active' || c.state === 'upcoming' || c.id === keep),
    )
    .sort((a, b) => a.number - b.number)
    .map((c) => ({
      id: c.id,
      label: c.state === 'active' ? `${cycleDisplayName(c)} (current)` : cycleDisplayName(c),
    }));
}

export function projectOptions(pool: ReadonlyPool): Option[] {
  return pool
    .all(Project)
    .filter((p) => p.deletedAt === null && p.archivedAt === null)
    .map((p) => ({ id: p.id, label: p.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function milestoneOptions(pool: ReadonlyPool, projectId: string): Option[] {
  return pool
    .all(ProjectMilestone)
    .filter((m) => m.projectId === projectId)
    .sort((a, b) => compareFractional(a.sortOrder, b.sortOrder))
    .map((m) => ({ id: m.id, label: m.name }));
}

export function subIssues(pool: ReadonlyPool, parentId: string): IssueLink[] {
  return pool
    .all(Issue)
    .filter((i) => i.parentId === parentId && i.deletedAt === null)
    .sort((a, b) => compareFractional(a.subIssueSortOrder ?? '', b.subIssueSortOrder ?? ''))
    .flatMap((i) => issueLink(pool, i.id) ?? []);
}

/**
 * What the M3 filter fields read for a replica issue (SPEC-030 §6): a reference to a row this
 * replica doesn't hold, or to a deleted project or parent, is none, as in the server's SQL.
 */
export function planningFilterFacts(pool: ReadonlyPool) {
  const blocked = new Set<string>();
  for (const r of pool.all(IssueRelation)) {
    if (r.type === 'blocks' && r.sourceOpen) blocked.add(r.targetId);
  }
  return (issue: {
    readonly id: string;
    readonly cycleId: string | null;
    readonly projectId: string | null;
    readonly projectMilestoneId: string | null;
    readonly parentId: string | null;
  }) => {
    const project = issue.projectId === null ? undefined : pool.get(Project, issue.projectId);
    const milestone =
      issue.projectMilestoneId === null
        ? undefined
        : pool.get(ProjectMilestone, issue.projectMilestoneId);
    const owner = milestone === undefined ? undefined : pool.get(Project, milestone.projectId);
    const parent = issue.parentId === null ? undefined : pool.get(Issue, issue.parentId);
    return {
      cycleId: issue.cycleId !== null && pool.get(Cycle, issue.cycleId) ? issue.cycleId : null,
      projectId: project?.deletedAt === null ? project.id : null,
      projectMilestoneId: owner?.deletedAt === null ? (milestone?.id ?? null) : null,
      parentId: parent?.deletedAt === null ? parent.id : null,
      blocked: blocked.has(issue.id),
    };
  };
}

/** The cycles of the replica, as `expandCycleWords` reads them (`current`, `next`, `previous`). */
export function cycleWordFacts(pool: ReadonlyPool): CycleWordFacts[] {
  return pool.all(Cycle).map((cycle) => ({
    id: cycle.id,
    teamId: cycle.teamId,
    number: cycle.number,
    state: cycle.state,
    startsAt: Date.parse(cycle.startsAt),
    endsAt: Date.parse(cycle.endsAt),
  }));
}

export type RelationKind = 'blocks' | 'blocked_by' | 'related' | 'duplicate';

export interface RelationRow {
  readonly id: string;
  readonly kind: RelationKind;
  readonly other: IssueLink;
}

export function relationsOf(pool: ReadonlyPool, issueId: string): RelationRow[] {
  return pool.all(IssueRelation).flatMap((r) => {
    const fromSource = r.sourceId === issueId;
    if (!fromSource && r.targetId !== issueId) return [];
    const other = issueLink(pool, fromSource ? r.targetId : r.sourceId);
    if (other === undefined) return [];
    const kind: RelationKind =
      r.type === 'blocks'
        ? fromSource
          ? 'blocks'
          : 'blocked_by'
        : r.type === 'duplicate' && fromSource
          ? 'duplicate'
          : 'related';
    return [{ id: r.id, kind, other }];
  });
}

/** The id of the issue named like `ENG-42`, if the replica holds it. */
export function findIssueId(pool: ReadonlyPool, text: string): string | undefined {
  const match = /^([a-z]{2,5})-([1-9][0-9]*)$/i.exec(text.trim());
  if (match === null) return undefined;
  const key = match[1]?.toUpperCase();
  const team = pool.all(Team).find((t) => t.key === key);
  if (team === undefined) return undefined;
  const number = Number(match[2]);
  return pool.all(Issue).find((i) => i.teamId === team.id && i.number === number)?.id;
}
