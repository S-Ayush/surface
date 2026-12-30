// One replica row as the index reads it (SPEC-023 §4.1). `undefined`: it doesn't belong in the
// index (gone, archived where that hides it, or missing the team it is shown with).
import { issueIdentifier } from '@surface/domain';
import {
  CustomView,
  Issue,
  Label,
  Project,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import type { SearchDoc, SearchKind } from './types.js';

/** The models the index is built from, smallest first, so people and teams work at once (E16). */
export const INDEXED_MODELS: readonly { readonly model: string; readonly kind: SearchKind }[] = [
  { model: 'Team', kind: 'team' },
  { model: 'User', kind: 'user' },
  { model: 'Label', kind: 'label' },
  { model: 'CustomView', kind: 'view' },
  { model: 'Project', kind: 'project' },
  { model: 'Issue', kind: 'issue' },
];

export function docOf(pool: ReadonlyPool, kind: SearchKind, id: string): SearchDoc | undefined {
  switch (kind) {
    case 'issue': {
      const issue = pool.get(Issue, id);
      if (issue === undefined || issue.deletedAt !== null) return undefined;
      const team = pool.get(Team, issue.teamId);
      if (team === undefined || team.$archived) return undefined;
      return {
        kind,
        id,
        identifier: issue.number === null ? '' : issueIdentifier(team.key, issue.number),
        title: issue.title,
        statusCategory: pool.get(WorkflowStatus, issue.statusId)?.category ?? 'backlog',
        archived: issue.$archived,
        updatedAt: Date.parse(String(issue.updatedAt)),
        createdAt: Date.parse(String(issue.createdAt)),
      };
    }
    case 'project': {
      const project = pool.get(Project, id);
      if (project === undefined || project.deletedAt !== null || project.$archived) {
        return undefined;
      }
      return { kind, id, name: project.name, extra: project.summary };
    }
    case 'user': {
      const user = pool.get(User, id);
      if (user === undefined || !user.active) return undefined;
      return { kind, id, name: user.name, extra: `${user.displayName} ${user.email}` };
    }
    case 'team': {
      const team = pool.get(Team, id);
      if (team === undefined || team.$archived) return undefined;
      return { kind, id, name: team.name, extra: team.key };
    }
    case 'label': {
      const label = pool.get(Label, id);
      if (label === undefined || label.$archived) return undefined;
      const group = label.parentId === null ? undefined : pool.get(Label, label.parentId);
      return {
        kind,
        id,
        name: label.name,
        extra: group === undefined ? '' : `${group.name}/${label.name}`,
      };
    }
    case 'view': {
      const view = pool.get(CustomView, id);
      if (view === undefined) return undefined;
      return { kind, id, name: view.name, extra: view.description };
    }
  }
}
