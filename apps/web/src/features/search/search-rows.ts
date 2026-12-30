// What a result row shows (SPEC-023 §3.2 items 3 and 4, E1, E3, E4, E5, E42). Pure over the
// replica: a row the replica holds renders from it and stays live, any other from the server's
// summary, and the server's order is kept.
import { Team, WorkflowStatus } from '@surface/domain/model';
import type { SearchHit } from '@surface/operations';
import { entityOf, type Entity, type EntityContext } from '../../command-menu/entity.js';

export interface ResultSnippet {
  /** "Description" or "Comment by Ada". */
  readonly from: string;
  readonly text: string;
  readonly ranges: readonly (readonly [number, number])[];
}

export type ResultRow = Entity & {
  readonly snippet?: ResultSnippet;
  /** The replica holds the issue, so it can be edited here. */
  readonly held: boolean;
};

/**
 * A server hit as a row; undefined when its team is no longer in the replica, so the rows of a
 * private team the user left go in the same render as the team (E5).
 */
export function serverRow(ctx: EntityContext, hit: SearchHit): ResultRow | undefined {
  const { issue } = hit;
  if (ctx.pool.get(Team, issue.teamId) === undefined) return undefined;
  const held = entityOf(ctx, 'issue', issue.id);
  // The server's ranges are into the title it saw: on another title they would mark wrong letters.
  const ranges = held === undefined || held.title === issue.title ? hit.titleHighlights : [];
  const row: Entity =
    held === undefined
      ? {
          id: issue.id,
          kind: 'issue',
          title: issue.title,
          ranges,
          detail: issue.identifier,
          path: `/issue/${issue.identifier}`,
          visual: {
            type: 'issue',
            identifier: issue.identifier,
            status: {
              category: issue.status.category,
              color: ctx.pool.get(WorkflowStatus, issue.status.id)?.color ?? 'gray',
            },
            priority: issue.priority,
            assignee:
              issue.assignee === null ? null : { name: issue.assignee.name, avatarFileId: null },
            archived: issue.archivedAt !== null,
            updatedAt: issue.updatedAt,
          },
        }
      : { ...held, ranges };
  const comment = hit.matchedIn === 'comment' ? hit.comment : null;
  return {
    ...row,
    held: held !== undefined,
    ...(comment === null ? {} : { path: `${row.path}#comment-${comment.id}` }),
    ...(hit.snippet === null
      ? {}
      : {
          snippet: {
            from: comment === null ? 'Description' : `Comment by ${comment.author.name}`,
            text: hit.snippet.text,
            ranges: hit.snippet.highlights,
          },
        }),
  };
}

/** The server's list, with the local rows it can't know yet in front (E42); one row per issue. */
export function mergeServerResults(
  local: readonly ResultRow[],
  server: readonly ResultRow[],
  isPending: (id: string) => boolean,
): ResultRow[] {
  const known = new Set(server.map((row) => row.id));
  return [...local.filter((row) => !known.has(row.id) && isPending(row.id)), ...server];
}
