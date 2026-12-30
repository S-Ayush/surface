// The composer's view of the replica (`ComposerWorld`), read inside an observer so it updates when
// a delta lands (a status renamed, a label archived while the composer is open).
import {
  Cycle,
  Label,
  Project,
  ProjectMilestone,
  Team,
  TeamMembership,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import { cycleAcceptsIssues } from '@surface/domain';
import type { ReadonlyPool } from '@surface/sync-client';
import { readTemplates } from '../templates/model.js';
import type { ComposerWorld } from './composer-model.js';

const live = <T extends { readonly $archived?: boolean }>(rows: readonly T[]) =>
  rows.filter((row) => row.$archived !== true);

export function readComposerWorld(
  pool: ReadonlyPool,
  me: string,
  homeTeamId: string | null,
  memberTeamIds: readonly string[],
): ComposerWorld {
  // A plain record of arrays, so `useObserved` compares it structurally.
  const members: Record<string, string[]> = {};
  for (const m of live(pool.all(TeamMembership))) {
    (members[m.teamId] ??= []).push(m.userId);
  }
  for (const list of Object.values(members)) list.sort();
  return {
    me,
    homeTeamId,
    projects: pool
      .all(Project)
      .filter((p) => p.deletedAt === null && p.archivedAt === null)
      .map((p) => p.id),
    milestones: pool.all(ProjectMilestone).map((m) => ({ id: m.id, projectId: m.projectId })),
    cycles: pool
      .all(Cycle)
      .filter((c) => cycleAcceptsIssues(c.state))
      .map((c) => ({ id: c.id, teamId: c.teamId })),
    memberTeamIds,
    members,
    templates: readTemplates(pool),
    teams: live(pool.all(Team)).map((t) => ({
      id: t.id,
      key: t.key,
      name: t.name,
      private: t.private,
      triageEnabled: t.triageEnabled,
      defaultStatusId: t.defaultStatusId,
      estimate: {
        scale: t.estimateScale,
        extended: t.estimateExtended,
        allowZero: t.estimateAllowZero,
      },
    })),
    statuses: live(pool.all(WorkflowStatus)).map((s) => ({
      id: s.id,
      teamId: s.teamId,
      name: s.name,
      category: s.category,
      position: s.position,
      color: s.color,
    })),
    labels: pool.all(Label).map((l) => ({
      id: l.id,
      teamId: l.teamId,
      name: l.name,
      archived: l.archivedAt !== null || l.$archived === true,
      isGroup: l.isGroup,
      parentId: l.parentId,
      exclusive: l.exclusive,
      color: l.color,
    })),
    users: pool.all(User).map((u) => ({
      id: u.id,
      name: u.name,
      displayName: u.displayName,
      email: u.email,
      active: u.active,
    })),
  };
}
