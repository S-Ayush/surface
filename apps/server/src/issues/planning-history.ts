/**
 * History entries for the M3 issue properties (cycle, project, milestone, parent) and the roll.
 * They store ids only and are resolved when read: a name could belong to a row some viewer of
 * the issue can't see (SPEC-033 §6, ADR-0035). Never folded.
 */
import type { IssueHistoryKind } from '@surface/domain';
import { uuidv7 } from '../db/uuidv7.js';
import type { HandlerContext } from '../executor/context.js';
import { historyActorOf } from './history.js';

export async function writePlanningHistory(
  ctx: Pick<HandlerContext, 'repo' | 'actor'>,
  issue: { readonly id: string; readonly teamId: string },
  kind: IssueHistoryKind,
  changes: Readonly<Record<string, unknown>>,
): Promise<void> {
  await ctx.repo.insert('IssueHistory', {
    id: uuidv7(),
    issueId: issue.id,
    teamId: issue.teamId,
    ...historyActorOf(ctx.actor),
    kind,
    changes,
  });
}
