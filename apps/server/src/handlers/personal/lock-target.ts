/**
 * The target guard (PLAN-021 S5; S6 reuses it for favorites, S7b's `view.delete` is the deleter it
 * waits for). A `ViewPreference` or `Favorite` has no foreign key to what it names, so a target
 * deleted while someone adds a row for it would leave the row behind, still counting towards the
 * 500 and 100 limits. This takes, in this order:
 *
 * 1. **the owner's `users` row `FOR NO KEY UPDATE`**: it serialises one user's adds, so two saves
 *    and the cap can't race (as `draft.save` does);
 * 2. **the one target row the deleter conflicts with, `FOR KEY SHARE`**: a view row (`view.delete`
 *    takes it `FOR UPDATE`, S7b) or a label row (`deleteLabel` takes it `FOR UPDATE`). `FOR KEY
 *    SHARE` conflicts only with `FOR UPDATE`, and `repo.update` also takes `FOR UPDATE`, so a
 *    `view.update` that writes the row makes the guard wait for it too;
 * 3. **the locked row, read again**: gone, or no longer visible to the actor (its sync groups, a
 *    personal view's owner, an API key's teams), gives `notFound()`, the same error as an unknown
 *    target, and nothing has been written.
 *
 * A project (purged) and a cycle (deleted with its team's cycles) are guarded like a view. A team, a My issues tab and (S6) a user are never deleted in M2, so they take no target lock.
 * Losing access is not guarded (SPEC-021 E30, E31): a user removed from a private team while
 * adding its target keeps a row only they can see.
 *
 * The caller then writes its own rows. A new target kind needs its own lock mode here, the
 * deleter's real lock sequence in `test/lock-target.test.ts`, and a visibility rule below.
 */
import { canSeeGroups, keyTeamLimit, type Actor } from '@surface/domain';
import { eq } from 'drizzle-orm';
import {
  customViews,
  cycles,
  issues,
  labels,
  projects,
  projectTeams,
  users,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';

/** A view row as the guard reads it, locked. */
export interface LockedView {
  readonly id: string;
  readonly scope: string;
  readonly teamId: string | null;
  readonly ownerId: string;
  readonly syncGroups: readonly string[];
}

/** A label row (a group included) as the guard reads it, locked. */
export interface LockedLabel {
  readonly id: string;
  readonly teamId: string | null;
  readonly syncGroups: readonly string[];
}

/** An issue row as the guard reads it, locked. */
export interface LockedIssue {
  readonly id: string;
  readonly teamId: string;
  readonly syncGroups: readonly string[];
}

/** A project row as the guard reads it, locked, with the teams that take part in it. */
export interface LockedProject {
  readonly id: string;
  readonly deletedAt: Date | null;
  readonly syncGroups: readonly string[];
  readonly teamIds: readonly string[];
}

/** A cycle row as the guard reads it, locked. */
export interface LockedCycle {
  readonly id: string;
  readonly teamId: string;
  readonly syncGroups: readonly string[];
}

/** The lock calls, over the operation's Postgres transaction (`targetLockAccess`). */
export interface TargetLockAccess {
  /** The owner's `users` row, `FOR NO KEY UPDATE`. */
  lockOwner(userId: string): Promise<void>;
  /** The view row `FOR KEY SHARE`, as it is now; undefined when it is gone. */
  lockView(viewId: string): Promise<LockedView | undefined>;
  /** The label row `FOR KEY SHARE`, as it is now; undefined when it is gone. */
  lockLabel(labelId: string): Promise<LockedLabel | undefined>;
  /** The issue row `FOR KEY SHARE` (a purge holds it `FOR UPDATE`); undefined when it is gone. */
  lockIssue(issueId: string): Promise<LockedIssue | undefined>;
  /** The project row `FOR KEY SHARE` (the purge holds it `FOR UPDATE`); undefined when gone. */
  lockProject(projectId: string): Promise<LockedProject | undefined>;
  /** The cycle row `FOR KEY SHARE` (a delete holds it `FOR UPDATE`); undefined when gone. */
  lockCycle(cycleId: string): Promise<LockedCycle | undefined>;
}

/** What the guard locks: a row that can be deleted, or one that never is in M2 (no lock). */
export type LockTarget =
  | { readonly kind: 'view'; readonly id: string }
  | { readonly kind: 'label'; readonly id: string }
  | { readonly kind: 'issue'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string }
  | { readonly kind: 'cycle'; readonly id: string }
  | { readonly kind: 'team'; readonly id: string }
  | { readonly kind: 'user' }
  | { readonly kind: 'myIssues' };

/**
 * Whether the actor can see a locked view, by the rule of `viewVisibleSql`
 * (`handlers/views/access.ts`), in code because it runs on the row just locked: the sync groups; a
 * personal view only for its owner; and for an API key limited to some teams (`keyTeamLimit`, never
 * `teamIds.length`: `[]` is a key for no team) only workspace views and its teams' views, never a
 * personal view, its owner's own included (SPEC-021 §5.2).
 */
export function viewVisibleTo(view: LockedView, actor: Actor): boolean {
  if (!canSeeGroups(actor, view.syncGroups)) return false;
  const limit = keyTeamLimit(actor);
  switch (view.scope) {
    case 'workspace':
      return true;
    case 'team':
      return limit === null || (view.teamId !== null && limit.includes(view.teamId));
    case 'personal':
      return limit === null && actor.userId !== undefined && view.ownerId === actor.userId;
    default:
      // A scope the code doesn't know is nobody's.
      return false;
  }
}

/** Whether the actor can see a locked label: its groups, and for a limited key its team or none. */
export function labelVisibleTo(label: LockedLabel, actor: Actor): boolean {
  if (!canSeeGroups(actor, label.syncGroups)) return false;
  const limit = keyTeamLimit(actor);
  return limit === null || label.teamId === null || limit.includes(label.teamId);
}

export interface TargetOwner {
  readonly actor: Actor;
  readonly userId: string;
}

/**
 * Locks the owner, then the target (above). `notFound` builds the error an unknown target gets,
 * so a gone or hidden target answers exactly like one that never existed. Resolves when the caller
 * may write.
 */
export async function lockOwnerAndTarget(
  access: TargetLockAccess,
  { actor, userId }: TargetOwner,
  target: LockTarget,
  notFound: () => Error,
): Promise<void> {
  await access.lockOwner(userId);
  switch (target.kind) {
    case 'view': {
      const view = await access.lockView(target.id);
      if (view === undefined || !viewVisibleTo(view, actor)) throw notFound();
      return;
    }
    case 'label': {
      const label = await access.lockLabel(target.id);
      if (label === undefined || !labelVisibleTo(label, actor)) throw notFound();
      return;
    }
    case 'issue': {
      const issue = await access.lockIssue(target.id);
      const limit = keyTeamLimit(actor);
      if (
        issue === undefined ||
        !canSeeGroups(actor, issue.syncGroups) ||
        (limit !== null && !limit.includes(issue.teamId))
      ) {
        throw notFound();
      }
      return;
    }
    case 'project': {
      const project = await access.lockProject(target.id);
      const limit = keyTeamLimit(actor);
      // A deleted project is in the trash: it counts as gone. A limited key reaches a project
      // through one of its teams only (SPEC-033 §5.4).
      if (
        project === undefined ||
        project.deletedAt !== null ||
        !canSeeGroups(actor, project.syncGroups) ||
        (limit !== null && !project.teamIds.some((id) => limit.includes(id)))
      ) {
        throw notFound();
      }
      return;
    }
    case 'cycle': {
      const cycle = await access.lockCycle(target.id);
      const limit = keyTeamLimit(actor);
      if (
        cycle === undefined ||
        !canSeeGroups(actor, cycle.syncGroups) ||
        (limit !== null && !limit.includes(cycle.teamId))
      ) {
        throw notFound();
      }
      return;
    }
    case 'team':
    case 'user':
    case 'myIssues':
      // Never deleted in M2 (no `team.delete`): nothing to wait for.
      return;
  }
}

export function targetLockAccess(ctx: Pick<HandlerContext, 'tx'>): TargetLockAccess {
  const { tx } = ctx;
  return {
    async lockOwner(userId) {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for('no key update');
    },
    async lockView(viewId) {
      const [row] = await tx
        .select({
          id: customViews.id,
          scope: customViews.scope,
          teamId: customViews.teamId,
          ownerId: customViews.ownerId,
          syncGroups: customViews.syncGroups,
        })
        .from(customViews)
        .where(eq(customViews.id, viewId))
        .for('key share');
      return row;
    },
    async lockIssue(issueId) {
      const [row] = await tx
        .select({ id: issues.id, teamId: issues.teamId, syncGroups: issues.syncGroups })
        .from(issues)
        .where(eq(issues.id, issueId))
        .for('key share');
      return row;
    },
    async lockProject(projectId) {
      const [row] = await tx
        .select({
          id: projects.id,
          deletedAt: projects.deletedAt,
          syncGroups: projects.syncGroups,
        })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for('key share');
      if (row === undefined) return undefined;
      const links = await tx
        .select({ teamId: projectTeams.teamId })
        .from(projectTeams)
        .where(eq(projectTeams.projectId, projectId));
      return { ...row, teamIds: links.map((link) => link.teamId) };
    },
    async lockCycle(cycleId) {
      const [row] = await tx
        .select({ id: cycles.id, teamId: cycles.teamId, syncGroups: cycles.syncGroups })
        .from(cycles)
        .where(eq(cycles.id, cycleId))
        .for('key share');
      return row;
    },
    async lockLabel(labelId) {
      const [row] = await tx
        .select({ id: labels.id, teamId: labels.teamId, syncGroups: labels.syncGroups })
        .from(labels)
        .where(eq(labels.id, labelId))
        .for('key share');
      return row;
    },
  };
}
