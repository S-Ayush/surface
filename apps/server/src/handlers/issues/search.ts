/**
 * `issue.search` (SPEC-023 §5.3, §6; PLAN-023 S7, S8). Visibility is in SQL, inside every branch
 * of the match, before anything is ranked, limited or counted: the actor's groups (never a
 * socket's), an API key's teams, not deleted, not archived unless asked. Snippets are cut only for
 * the returned page's rows, with the same condition applied again.
 */
import { parseSearchQuery } from '@surface/domain';
import {
  issueSearch,
  SEARCH_LIMIT_DEFAULT,
  SEARCH_MATCHES,
  SEARCH_TOTAL_MAX,
} from '@surface/operations';
import { and, inArray, sql, type SQL } from 'drizzle-orm';
import { issues } from '../../db/schema/index.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { postgresCode } from '../../executor/transaction.js';
import { issueOutputsWithoutReactions } from './access.js';
import { issueListModel } from './list-model.js';
import { scoped } from './list.js';
import {
  afterSearchCursor,
  decodeSearchCursor,
  encodeSearchCursor,
  searchFingerprint,
  SORT_KEYS,
  type SearchOrder,
} from './search-cursor.js';
import {
  HEADLINE_FROM,
  HEADLINE_TO,
  SNIPPET_OPTIONS,
  snippetOf,
  TITLE_OPTIONS,
  titleHighlightsOf,
} from './search-snippet.js';
import { searchMatches, searchTsQuery, TIER } from './search-sql.js';

/** §6: a query that runs longer than this is refused (E13). */
export const SEARCH_TIMEOUT_MS = 3000;
export const SEARCH_TIMEOUT_MESSAGE =
  'Search took too long. Try more specific words or add a filter.';

/** Postgres's `query_canceled` becomes the message of §6; everything else stays generic. */
export async function withSearchTimeout<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (postgresCode(error) === '57014') {
      throw new SurfaceError('INTERNAL', SEARCH_TIMEOUT_MESSAGE);
    }
    throw error;
  }
}

type PageRow = Record<string, unknown> & { id: string; tier: number };
type DetailRow = Record<string, unknown> & {
  id: string;
  title_headline: string;
  snippet_headline: string | null;
  comment_id: string | null;
  author_id: string | null;
  author_name: string | null;
};

const headline = (column: SQL, q: SQL, options: string): SQL =>
  sql`ts_headline('english'::regconfig, translate(${column}, ${HEADLINE_FROM}::text, ${HEADLINE_TO}::text), ${q}, ${options}::text)`;

/**
 * Title headline, and for description and comment hits the snippet and its comment. A snippet is
 * cut from the whole saved text, not only the indexed part (SPEC-023 §4.2, D37).
 */
async function details(
  ctx: HandlerContext,
  page: readonly PageRow[],
  q: SQL,
  visible: SQL,
): Promise<Map<string, DetailRow>> {
  if (page.length === 0) return new Map();
  const ids = (tier: number) => page.filter((row) => row.tier === tier).map((row) => row.id);
  const uuids = (values: string[]) => sql`${sql.param(values)}::uuid[]`;
  const result = await ctx.tx.execute<DetailRow>(sql`
    SELECT issues.id,
           ${headline(sql`normalize(issues.title, NFC)`, q, TITLE_OPTIONS)} AS title_headline,
           coalesce(description.headline, comment.headline) AS snippet_headline,
           comment.comment_id, comment.author_id, comment.author_name
      FROM issues
      LEFT JOIN LATERAL (
        SELECT ${headline(sql`normalize(t.description_text, NFC)`, q, SNIPPET_OPTIONS)} AS headline
          FROM issue_search_text t
         WHERE t.issue_id = issues.id AND issues.id = ANY(${uuids(ids(TIER.description))})
      ) AS description ON TRUE
      LEFT JOIN LATERAL (
        SELECT ${headline(sql`normalize(c.text, NFC)`, q, SNIPPET_OPTIONS)} AS headline,
               comments.id AS comment_id, users.id AS author_id, users.name AS author_name
          FROM comments
          JOIN comment_search_text c ON c.comment_id = comments.id
          JOIN users ON users.id = comments.user_id
         WHERE comments.issue_id = issues.id AND comments.deleted_at IS NULL
           AND issues.id = ANY(${uuids(ids(TIER.comment))})
           AND c.search_vector @@ ${q}
         ORDER BY ts_rank_cd(c.search_vector, ${q}, 1) DESC, comments.created_at, comments.id
         LIMIT 1
      ) AS comment ON TRUE
     WHERE issues.id = ANY(${uuids(page.map((row) => row.id))}) AND ${visible}`);
  return new Map(result.rows.map((row) => [row.id, row]));
}

export default handler(issueSearch, async (ctx, input) => {
  const order: SearchOrder = input.orderBy ?? 'relevance';
  const limit = input.limit ?? SEARCH_LIMIT_DEFAULT;
  const includeArchived = input.includeArchived ?? false;
  const scope = scoped(ctx, { team: input.team, filter: input.filter });
  const fingerprint = searchFingerprint([
    input.query,
    input.filter ?? null,
    input.team === undefined ? null : scope.scopeTeam?.id,
    includeArchived,
    order,
  ]);
  const cursor =
    input.cursor === undefined ? undefined : decodeSearchCursor(input.cursor, order, fingerprint);
  const visible =
    (await ctx.query.where(issueListModel, {
      filter: scope.filter,
      scopeTeam: scope.scopeTeam,
      includeArchived,
    })) ?? sql`TRUE`;
  const query = parseSearchQuery(input.query);
  const matches = searchMatches(query, visible);
  const q = searchTsQuery(query);

  return withSearchTimeout(async () => {
    await ctx.tx.execute(
      sql`SELECT set_config('statement_timeout', ${String(SEARCH_TIMEOUT_MS)}, true)`,
    );
    const keys = SORT_KEYS[order];
    const names = sql.raw([...keys.map((k) => k.name), 'id'].join(', '));
    const time = order === 'createdAt' ? sql.raw('created_at') : sql.raw('updated_at');
    const texts = sql.raw(keys.map((k) => `${k.name}::text AS ${k.name}`).join(', '));
    const result = await ctx.tx.execute<PageRow>(sql`
      ${matches},
      keyed AS (
        SELECT issues.id, best.tier,
               CASE WHEN best.tier = ${sql.raw(String(TIER.identifier))} THEN 0 ELSE 1 END AS k_exact,
               CASE WHEN issues.archived_at IS NOT NULL THEN 4
                    WHEN s.category IN ('started', 'unstarted') THEN 0
                    WHEN s.category IN ('backlog', 'triage') THEN 1
                    WHEN s.category = 'completed' THEN 2
                    ELSE 3 END AS k_bucket,
               best.tier AS k_tier,
               -(best.score)::float4 AS k_score,
               -(extract(epoch FROM issues.${time}) * 1000)::bigint AS k_time
          FROM best
          JOIN issues ON issues.id = best.id
          JOIN workflow_statuses s ON s.id = issues.status_id
      ),
      ranked AS (
        SELECT *, row_number() OVER (ORDER BY ${names}) AS position FROM keyed
      )
      SELECT id, tier, ${texts}
        FROM ranked
       WHERE position <= ${SEARCH_TOTAL_MAX}
         AND ${cursor === undefined ? sql`TRUE` : afterSearchCursor(cursor, order)}
       ORDER BY position
       LIMIT ${limit + 1}`);
    const hasNextPage = result.rows.length > limit;
    const page = result.rows.slice(0, limit);

    let total: number | undefined;
    if (input.withTotal === true) {
      const counted = await ctx.tx.execute<{ count: number }>(sql`
        ${matches}
        SELECT count(*)::int AS count
          FROM (SELECT 1 FROM best LIMIT ${SEARCH_TOTAL_MAX + 1}) AS counted`);
      total = counted.rows[0]?.count ?? 0;
    }

    const rows =
      page.length === 0
        ? []
        : await ctx.tx
            .select()
            .from(issues)
            .where(
              and(
                inArray(
                  issues.id,
                  page.map((row) => row.id),
                ),
                visible,
              ),
            );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = page.flatMap((row) => byId.get(row.id) ?? []);
    const outputs = new Map(
      (await issueOutputsWithoutReactions(ctx, ordered)).map((issue) => [issue.id, issue]),
    );
    const extras = await details(ctx, page, q, visible);

    const last = page.at(-1);
    return {
      nodes: page.flatMap((row) => {
        const issue = outputs.get(row.id);
        const extra = extras.get(row.id);
        const matchedIn = SEARCH_MATCHES[row.tier];
        if (issue === undefined || extra === undefined || matchedIn === undefined) return [];
        const { comment_id: commentId, author_id: authorId, author_name: authorName } = extra;
        return [
          {
            issue,
            matchedIn,
            snippet: extra.snippet_headline === null ? null : snippetOf(extra.snippet_headline),
            comment:
              commentId === null || authorId === null || authorName === null
                ? null
                : { id: commentId, author: { id: authorId, name: authorName } },
            titleHighlights: titleHighlightsOf(issue.title, extra.title_headline),
          },
        ];
      }),
      pageInfo: {
        hasNextPage,
        endCursor:
          last === undefined
            ? null
            : encodeSearchCursor({
                h: fingerprint,
                k: keys.map((k) => String(last[k.name])),
                i: last.id,
              }),
      },
      ...(total === undefined
        ? {}
        : {
            totalCount: Math.min(total, SEARCH_TOTAL_MAX),
            totalCountCapped: total > SEARCH_TOTAL_MAX,
          }),
    };
  });
});
