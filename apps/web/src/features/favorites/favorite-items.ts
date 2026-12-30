// What each of the user's favorites is called and where it opens (SPEC-021 §3.7), in their order:
// the sidebar draws these and "Open favorite…" lists them. A target not in the replica is left out.
import { cycleDisplayName, issuePath, issueIdentifier } from '@surface/domain';
import {
  CustomView,
  Cycle,
  Favorite,
  Issue,
  Label,
  Project,
  Team,
  User,
} from '@surface/domain/model';
import type { SyncStore } from '@surface/sync-client';
import type { IssueSummaries } from './favorite-source.js';
import { profilePath } from '../directory/profile-path.js';
import { labelPath } from '../labels/label-page-model.js';
import { teamTabPath, viewPath } from '../views/team-tab-paths.js';

export interface FavoriteItem {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly kind: 'issue' | 'view' | 'team' | 'label' | 'user' | 'project' | 'cycle';
  readonly icon: string | null;
  readonly color: string | null;
}

const TAB_NAMES = { all: 'All issues', active: 'Active', backlog: 'Backlog' } as const;

export function favoriteItems(
  pool: SyncStore['pool'],
  me: string,
  /** Answers for issues the replica doesn't hold (`favorite-source.ts`). */
  summaries: IssueSummaries = null,
): FavoriteItem[] {
  const rows = pool
    .all(Favorite)
    .filter((favorite) => favorite.userId === me)
    .sort((a, b) => (a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : 0));
  const items: FavoriteItem[] = [];
  for (const row of rows) {
    const team = row.teamId === null ? undefined : pool.get(Team, row.teamId);
    const plain = { id: row.id, icon: null, color: null };
    if (row.target === 'team' && team !== undefined) {
      items.push({
        ...plain,
        kind: 'team',
        name: team.name,
        href: teamTabPath(team.key, 'all'),
      });
    } else if (row.target === 'teamView' && team !== undefined && row.tab !== null) {
      items.push({
        ...plain,
        kind: 'view',
        name: `${team.key} ${TAB_NAMES[row.tab]}`,
        href: teamTabPath(team.key, row.tab),
      });
    } else if (row.target === 'view' && row.viewId !== null) {
      const view = pool.get(CustomView, row.viewId);
      if (view !== undefined) {
        items.push({
          id: row.id,
          kind: 'view',
          name: view.name,
          href: view.model === 'project' ? `/projects/view/${view.id}` : viewPath(view.id),
          icon: view.icon,
          color: view.color,
        });
      }
    } else if (row.target === 'label' && row.labelId !== null) {
      const label = pool.get(Label, row.labelId);
      const owner =
        label === undefined || label.teamId === null ? undefined : pool.get(Team, label.teamId);
      // A team label whose team left the replica is hidden with it.
      if (label !== undefined && (label.teamId === null || owner !== undefined)) {
        const group = label.parentId === null ? undefined : pool.get(Label, label.parentId);
        items.push({
          ...plain,
          kind: 'label',
          name: group === undefined ? label.name : `${group.name}/${label.name}`,
          href: labelPath(label.id, owner?.key ?? null),
          color: label.color,
        });
      }
    } else if (row.target === 'user' && row.targetUserId !== null) {
      const user = pool.get(User, row.targetUserId);
      if (user !== undefined) {
        items.push({
          ...plain,
          kind: 'user',
          name: user.name,
          href: profilePath(user.displayName),
        });
      }
    } else if (row.target === 'project' && row.projectId !== null) {
      const project = pool.get(Project, row.projectId);
      if (project !== undefined && project.deletedAt === null) {
        items.push({
          id: row.id,
          kind: 'project',
          name: project.name,
          href: `/project/${project.id}`,
          icon: project.icon,
          color: project.color,
        });
      }
    } else if (row.target === 'cycle' && row.cycleId !== null) {
      const cycle = pool.get(Cycle, row.cycleId);
      const owner = cycle === undefined ? undefined : pool.get(Team, cycle.teamId);
      if (cycle !== undefined && owner !== undefined) {
        items.push({
          ...plain,
          kind: 'cycle',
          name: `${owner.key} ${cycleDisplayName(cycle)}`,
          href: `/team/${owner.key}/cycles/${String(cycle.number)}`,
        });
      }
    } else if (row.target === 'issue' && row.issueId !== null) {
      const issue = pool.get(Issue, row.issueId);
      if (issue === undefined) {
        const summary = summaries?.get(row.id);
        // A title goes as soon as its team does (the viewer left a private team), without waiting
        // for the next answer.
        const key = summary?.identifier.slice(0, summary.identifier.lastIndexOf('-'));
        if (summary !== undefined && pool.all(Team).some((t) => t.key === key)) {
          items.push({
            ...plain,
            kind: 'issue',
            name: `${summary.identifier} ${summary.title}`,
            href: issuePath(summary.identifier, summary.title),
          });
        } else if (summaries === null && navigator.onLine === false) {
          items.push({ ...plain, kind: 'issue', name: 'Issue not loaded', href: '' });
        }
        continue;
      }
      if (issue.archivedAt !== null || issue.deletedAt !== null) continue;
      const owner = pool.get(Team, issue.teamId);
      if (owner === undefined || issue.number === null) continue;
      const identifier = issueIdentifier(owner.key, issue.number);
      items.push({
        ...plain,
        kind: 'issue',
        name: `${identifier} ${issue.title}`,
        href: issuePath(identifier, issue.title),
      });
    }
  }
  return items;
}
