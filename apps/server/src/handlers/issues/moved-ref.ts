/**
 * SPEC-031 E-4: a tab that was offline during a move sends an edit naming a status of the old
 * team. The status doesn't resolve in the issue's new team, so instead of "not found" the answer
 * says where the issue went. Only for an actor who sees both the issue and the old status.
 */
import { issueIdentifier, type Actor } from '@surface/domain';
import { and, eq, ne } from 'drizzle-orm';
import type { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { issueIdentifierAliases, issues, teams, workflowStatuses } from '../../db/schema/index.js';
import { SurfaceError } from '../../executor/errors.js';
import { visibleTo } from '../../executor/list.js';

const MovedEdit = z.object({ issue: z.uuid(), status: z.uuid() });

/** Throws the "moved to" conflict in place of `error` when that is what happened, else `error`. */
export async function explainMovedIssue(
  operation: string,
  input: unknown,
  actor: Actor,
  tx: Pick<ReturnType<typeof drizzle>, 'select'>,
  error: unknown,
): Promise<never> {
  const edit = MovedEdit.safeParse(input);
  if (
    operation !== 'issue.update' ||
    !edit.success ||
    !(error instanceof SurfaceError && error.code === 'NOT_FOUND')
  ) {
    throw error;
  }
  const [moved] = await tx
    .select({ key: teams.key, number: issues.number })
    .from(issues)
    .innerJoin(teams, eq(teams.id, issues.teamId))
    .innerJoin(issueIdentifierAliases, eq(issueIdentifierAliases.issueId, issues.id))
    .innerJoin(workflowStatuses, eq(workflowStatuses.teamId, issueIdentifierAliases.fromTeamId))
    .where(
      and(
        eq(issues.id, edit.data.issue),
        eq(workflowStatuses.id, edit.data.status),
        // Back in the status's team (A, B, A), a NOT_FOUND is about something else.
        ne(issueIdentifierAliases.fromTeamId, issues.teamId),
        visibleTo(actor, issues.syncGroups, issues.teamId),
        visibleTo(actor, workflowStatuses.syncGroups, workflowStatuses.teamId),
      ),
    )
    .limit(1);
  if (moved === undefined || moved.number === null) throw error;
  throw new SurfaceError(
    'CONFLICT',
    `This issue moved to ${issueIdentifier(moved.key, moved.number)}`,
  );
}
