// What the command menu and the Search page list besides commands (SPEC-023 §3.1): rows found in
// the index, and recents. Each is read from the replica by id, so a row the replica no longer
// holds is never shown, however late the index is (rule 4).
import { issueIdentifier, type StatusCategory } from '@surface/domain';
import {
  CustomView,
  Issue,
  Label,
  Project,
  Recent,
  Team,
  User,
  WorkflowStatus,
} from '@surface/domain/model';
import type { ReadonlyPool } from '@surface/sync-client';
import { profilePath } from '../features/directory/profile-path.js';
import { writeFilterQuery } from '../features/filters/filter-url.js';
import { canonicalIssuePath } from '../features/issues/issue-url.js';
import { projectPath } from '../features/planning/planning-nav.js';
import { teamTabPath, viewPath } from '../features/views/team-tab-paths.js';
import type { SearchKind, SearchMatch } from '../search/types.js';

export type EntityVisual =
  | {
      readonly type: 'issue';
      readonly identifier: string;
      readonly status: { readonly category: StatusCategory; readonly color: string };
      readonly priority: number;
      readonly assignee: { readonly name: string; readonly avatarFileId: string | null } | null;
      readonly archived: boolean;
      readonly updatedAt: string;
    }
  | { readonly type: 'user'; readonly name: string; readonly avatarFileId: string | null }
  | { readonly type: 'team'; readonly color: string }
  | { readonly type: 'label'; readonly color: string }
  | { readonly type: 'project'; readonly color: string }
  | { readonly type: 'view'; readonly icon: string | null; readonly color: string | null };

export interface Entity {
  readonly id: string;
  readonly kind: SearchKind;
  /** The matched text: `ranges` point into it. */
  readonly title: string;
  readonly ranges: SearchMatch['ranges'];
  /** Said after the title: an email, a team key, a view's scope. */
  readonly detail: string;
  readonly path: string;
  readonly visual: EntityVisual;
}

export interface EntityContext {
  readonly pool: ReadonlyPool;
  /** The team a workspace label's issues are listed in (SPEC-023 §3.1 item 6), if any. */
  readonly labelTeamKey: string | undefined;
}

const PLAIN: SearchMatch['ranges'] = [];

export function entityOf(
  ctx: EntityContext,
  kind: SearchKind,
  id: string,
  ranges: SearchMatch['ranges'] = PLAIN,
): Entity | undefined {
  const { pool } = ctx;
  switch (kind) {
    case 'issue': {
      const issue = pool.get(Issue, id);
      if (issue === undefined || issue.deletedAt !== null) return undefined;
      const team = pool.get(Team, issue.teamId);
      if (team === undefined || team.$archived) return undefined;
      const status = pool.get(WorkflowStatus, issue.statusId);
      const assignee = issue.assigneeId === null ? undefined : pool.get(User, issue.assigneeId);
      const identifier = issue.number === null ? '' : issueIdentifier(team.key, issue.number);
      return {
        id,
        kind,
        title: issue.title,
        ranges,
        detail: identifier,
        path: canonicalIssuePath(issue, team.key),
        visual: {
          type: 'issue',
          identifier,
          status: {
            category: status?.category ?? 'backlog',
            color: status?.color ?? 'gray',
          },
          priority: issue.priority,
          assignee:
            assignee === undefined
              ? null
              : {
                  name: assignee.displayName || assignee.name,
                  avatarFileId: assignee.avatarFileId,
                },
          archived: issue.$archived,
          updatedAt: String(issue.updatedAt),
        },
      };
    }
    case 'project': {
      const project = pool.get(Project, id);
      if (project === undefined || project.deletedAt !== null) return undefined;
      return {
        id,
        kind,
        title: project.name,
        ranges,
        detail: pool.get(Team, project.leadTeamId)?.key ?? '',
        path: projectPath(id),
        visual: { type: 'project', color: project.color },
      };
    }
    case 'user': {
      const user = pool.get(User, id);
      if (user === undefined) return undefined;
      return {
        id,
        kind,
        title: user.name,
        ranges,
        detail: user.email,
        path: profilePath(user.displayName),
        visual: { type: 'user', name: user.name, avatarFileId: user.avatarFileId },
      };
    }
    case 'team': {
      const team = pool.get(Team, id);
      if (team === undefined || team.$archived) return undefined;
      return {
        id,
        kind,
        title: team.name,
        ranges,
        detail: team.key,
        path: teamTabPath(team.key, 'all'),
        visual: { type: 'team', color: team.color },
      };
    }
    case 'label': {
      const label = pool.get(Label, id);
      if (label === undefined || label.$archived) return undefined;
      const own = label.teamId === null ? undefined : pool.get(Team, label.teamId);
      if (label.teamId !== null && own === undefined) return undefined;
      const values = label.isGroup
        ? pool.findBy(Label, 'parentId', id).map((child) => child.id)
        : [id];
      const filter = label.isGroup
        ? { and: [{ field: 'labels', op: 'in' as const, value: values }] }
        : { and: [{ field: 'labels', op: 'eq' as const, value: id }] };
      const key = own?.key ?? ctx.labelTeamKey;
      const base = key === undefined ? '/my-issues' : teamTabPath(key, 'all');
      return {
        id,
        kind,
        title: label.name,
        ranges,
        detail: own?.key ?? 'Workspace',
        // A group with no labels yet has nothing to filter by.
        path: values.length === 0 ? base : `${base}${writeFilterQuery('', filter).search}`,
        visual: { type: 'label', color: label.color },
      };
    }
    case 'view': {
      const view = pool.get(CustomView, id);
      if (view === undefined) return undefined;
      const team = view.teamId === null ? undefined : pool.get(Team, view.teamId);
      return {
        id,
        kind,
        title: view.name,
        ranges,
        detail: team?.key ?? (view.scope === 'personal' ? 'Personal' : 'Workspace'),
        path: viewPath(id),
        visual: { type: 'view', icon: view.icon, color: view.color },
      };
    }
  }
}

export const RECENT_SHOWN = { items: 10, commands: 5 } as const;

export interface Recents {
  /** Issues and people opened, newest first. */
  readonly items: readonly Entity[];
  /** Command ids run, newest first. */
  readonly commandIds: readonly string[];
}

/** What this user opened and ran, on any device (SPEC-023 §3.5). Rows not held are left out. */
export function recentsOf(ctx: EntityContext, userId: string): Recents {
  const rows = [...ctx.pool.findBy(Recent, 'userId', userId)].sort(
    (a, b) => Date.parse(String(b.openedAt)) - Date.parse(String(a.openedAt)),
  );
  const items: Entity[] = [];
  const commandIds: string[] = [];
  for (const row of rows) {
    if (row.target === 'command') {
      if (row.commandId !== null && commandIds.length < RECENT_SHOWN.commands) {
        commandIds.push(row.commandId);
      }
      continue;
    }
    if (items.length >= RECENT_SHOWN.items) continue;
    const id = row.target === 'issue' ? row.issueId : row.targetUserId;
    if (id === null) continue;
    const entity = entityOf(ctx, row.target === 'issue' ? 'issue' : 'user', id);
    if (entity !== undefined) items.push(entity);
  }
  return { items, commandIds };
}
