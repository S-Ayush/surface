// What the issue page's sidebar and sub-issue rows read from the replica. The replica holds only
// what the viewer can see, so nothing here can name a private team's issue (SPEC-030 AC-8).
import { cycleDisplayName } from '@surface/domain';
import {
  Cycle,
  Issue,
  IssueRelation,
  Label,
  Project,
  ProjectMilestone,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { issueLink, milestoneOptions, relationsOf, type Option } from './planning-data.js';

export interface IssueSummary {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly status: {
    readonly name: string;
    readonly category: Status['category'];
    readonly color: Status['color'];
  };
}
type Status = NonNullable<ReturnType<typeof statusOf>>;
const statusOf = (pool: ReadonlyPool, id: string) => pool.get(WorkflowStatus, id);

export function issueSummary(pool: ReadonlyPool, id: string): IssueSummary | undefined {
  const link = issueLink(pool, id);
  const issue = pool.get(Issue, id);
  if (link === undefined || issue === undefined) return undefined;
  const status = statusOf(pool, issue.statusId);
  if (status === undefined) return undefined;
  return {
    id,
    identifier: link.identifier,
    title: link.title,
    status: { name: status.name, category: status.category, color: status.color },
  };
}

export type RelationSection = 'blocked_by' | 'blocks' | 'related' | 'duplicate';

export interface SideRelation {
  readonly id: string;
  readonly other: IssueSummary;
  /** The `relation.delete` input that removes this row. */
  readonly remove: {
    readonly issue: string;
    readonly type: RelationSection;
    readonly target: string;
  };
}

export const RELATION_SECTIONS: readonly {
  readonly key: RelationSection;
  readonly title: string;
}[] = [
  { key: 'blocked_by', title: 'Blocked by' },
  { key: 'blocks', title: 'Blocking' },
  { key: 'related', title: 'Related' },
  { key: 'duplicate', title: 'Duplicate' },
];

export function relationSections(
  pool: ReadonlyPool,
  issueId: string,
): Record<RelationSection, SideRelation[]> {
  const out: Record<RelationSection, SideRelation[]> = {
    blocked_by: [],
    blocks: [],
    related: [],
    duplicate: [],
  };
  for (const row of relationsOf(pool, issueId)) {
    const other = issueSummary(pool, row.other.id);
    if (other === undefined) continue;
    const stored = pool.get(IssueRelation, row.id);
    // An issue that is a duplicate of this one: the row is removed from its side.
    if (stored?.type === 'duplicate' && stored.targetId === issueId) {
      out.duplicate.push({
        id: row.id,
        other,
        remove: { issue: other.id, type: 'duplicate', target: issueId },
      });
    } else {
      out[row.kind].push({
        id: row.id,
        other,
        remove: { issue: issueId, type: row.kind, target: other.id },
      });
    }
  }
  return out;
}

export interface PlanningFacts {
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly milestoneId: string | null;
  readonly milestoneName: string | null;
  readonly milestones: readonly Option[];
  readonly cycleName: string | null;
  /** The team runs cycles, or the issue is in one. */
  readonly cycleShown: boolean;
}

export function planningFacts(pool: ReadonlyPool, issueId: string): PlanningFacts | null {
  const issue = pool.get(Issue, issueId);
  if (issue === undefined) return null;
  const project = issue.projectId === null ? undefined : pool.get(Project, issue.projectId);
  const milestone =
    issue.projectMilestoneId === null
      ? undefined
      : pool.get(ProjectMilestone, issue.projectMilestoneId);
  const cycle = issue.cycleId === null ? undefined : pool.get(Cycle, issue.cycleId);
  return {
    projectId: project?.deletedAt === null ? project.id : null,
    projectName: project?.deletedAt === null ? project.name : null,
    milestoneId: milestone?.id ?? null,
    milestoneName: milestone?.name ?? null,
    milestones: project?.deletedAt === null ? milestoneOptions(pool, project.id) : [],
    cycleName: cycle === undefined ? null : cycleDisplayName(cycle),
    cycleShown: cycle !== undefined || pool.get(Team, issue.teamId)?.cyclesEnabled === true,
  };
}

export function usePlanningFacts(issueId: string): PlanningFacts | null {
  const app = useApp();
  return useObserved(
    useCallback(
      () => (app.readyStore === null ? null : planningFacts(app.readyStore.pool, issueId)),
      [app, issueId],
    ),
  );
}

/** A sub-issue row's extras. */
export interface SubIssueRow extends IssueSummary {
  readonly labels: readonly {
    readonly id: string;
    readonly name: string;
    readonly color: LabelColor;
  }[];
  readonly assignee: string | null;
  readonly blocked: boolean;
  readonly done: boolean;
}
type LabelColor = NonNullable<ReturnType<typeof labelOf>>['color'];
const labelOf = (pool: ReadonlyPool, id: string) => pool.get(Label, id);

export function subIssueRow(
  pool: ReadonlyPool,
  id: string,
  blocked: ReadonlySet<string>,
): SubIssueRow | undefined {
  const summary = issueSummary(pool, id);
  const issue = pool.get(Issue, id);
  if (summary === undefined || issue === undefined) return undefined;
  const user = issue.assigneeId === null ? undefined : pool.get(User, issue.assigneeId);
  return {
    ...summary,
    labels: issue.labelIds.flatMap((labelId) => {
      const label = labelOf(pool, labelId);
      return label === undefined ? [] : [{ id: label.id, name: label.name, color: label.color }];
    }),
    assignee: user?.name ?? null,
    blocked: blocked.has(id),
    done: summary.status.category === 'completed',
  };
}
