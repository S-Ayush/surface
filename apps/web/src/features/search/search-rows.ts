// What a result row shows (SPEC-023 §3.2 items 3 and 4, E1, E3, E4, E5, E42). Pure over the
// replica: a row the replica holds renders from it and stays live, any other from the server's
// summary, and the server's order is kept.
import {
  compareSearchByTime,
  compareSearchHits,
  SEARCH_TIERS,
  searchBucket,
  type SearchBucket,
  type SearchTier,
} from '@surface/domain';
import { Team, WorkflowStatus } from '@surface/domain/model';
import type { SearchHit } from '@surface/operations';
import { entityOf, type Entity, type EntityContext } from '../../command-menu/entity.js';
import type { SearchOrder } from '../../search/types.js';

export interface ResultSnippet {
  /** "Description" or "Comment by Ada". */
  readonly from: string;
  readonly text: string;
  readonly ranges: readonly (readonly [number, number])[];
}

/** What places a local row among the server's (§3.4). */
export interface ResultRank {
  readonly identifier: string;
  readonly bucket: SearchBucket;
  readonly tier: SearchTier;
  readonly updatedAt: string;
  readonly createdAt: string;
}

export type ResultRow = Entity & {
  readonly rank?: ResultRank;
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
    rank: {
      identifier: issue.identifier,
      bucket: searchBucket({
        statusCategory: issue.status.category,
        archived: issue.archivedAt !== null,
      }),
      tier:
        hit.matchedIn === 'comment'
          ? SEARCH_TIERS.comments
          : hit.matchedIn === 'description'
            ? SEARCH_TIERS.description
            : SEARCH_TIERS.title,
      updatedAt: issue.updatedAt,
      createdAt: issue.createdAt,
    },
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

/**
 * The server's list, with the local rows it can't know yet (E42) placed by the order's comparator;
 * one row per issue. The server's own order is kept.
 */
export function mergeServerResults(
  local: readonly ResultRow[],
  server: readonly ResultRow[],
  isPending: (id: string) => boolean,
  asked: { readonly query: string; readonly order: SearchOrder },
): ResultRow[] {
  const known = new Set(server.map((row) => row.id));
  const rows = [...server];
  for (const row of local) {
    if (known.has(row.id) || !isPending(row.id)) continue;
    const at = rows.findIndex((other) => ranksBefore(row, other, asked));
    rows.splice(at === -1 ? rows.length : at, 0, row);
  }
  return rows;
}

/** A row with no rank goes first. A local row has no server score, so scores don't count. */
function ranksBefore(
  row: ResultRow,
  other: ResultRow,
  { query, order }: { readonly query: string; readonly order: SearchOrder },
): boolean {
  if (row.rank === undefined || other.rank === undefined) return true;
  if (order === 'relevance') {
    const hit = (one: ResultRow, rank: ResultRank) => ({
      id: one.id,
      exactIdentifier: rank.identifier.toLowerCase() === query.toLowerCase(),
      bucket: rank.bucket,
      tier: rank.tier,
      score: 0,
      updatedAt: Date.parse(rank.updatedAt),
    });
    return compareSearchHits(hit(row, row.rank), hit(other, other.rank)) < 0;
  }
  const at = (one: ResultRow, rank: ResultRank) => ({
    id: one.id,
    time: Date.parse(order === 'createdAt' ? rank.createdAt : rank.updatedAt),
  });
  return compareSearchByTime(at(row, row.rank), at(other, other.rank)) < 0;
}
