/**
 * The SQL of `issue.search` (SPEC-023 §4.3, §5.3; PLAN-023 S7). Every piece of the query is a
 * bound parameter, taken only from `parseSearchQuery`'s output. There is one branch per source, so
 * each can use its own index, and `visible` (visibility, deleted, archived, the filter) is inside
 * every one, before anything is ranked, limited or counted. Ranking reads only the row's own
 * properties, so a hidden row can't move a visible one.
 */
import type { SearchQuery, SearchTerm } from '@surface/domain';
import { sql, type SQL } from 'drizzle-orm';
import { TITLE_TSVECTOR_SQL } from '../../db/search-sql.js';

/** The tier of each branch: its index in `SEARCH_MATCHES`. */
export const TIER = { identifier: 0, title: 1, description: 2, comment: 3 } as const;

const titleVector = sql.raw(TITLE_TSVECTOR_SQL);

/** The tsquery of one term. A signed one (`ENG-1`) also matches the stored `-1`, `-12` as typed. */
function termTsQuery(term: SearchTerm): SQL {
  if (term.kind === 'phrase') {
    return sql`phraseto_tsquery('english'::regconfig, ${term.text}::text)`;
  }
  if (term.kind === 'word') {
    const word = sql`plainto_tsquery('english'::regconfig, ${term.text}::text)`;
    return term.signed
      ? sql`(${word} || plainto_tsquery('english'::regconfig, '-' || ${term.text}::text))`
      : word;
  }
  const prefix = sql`to_tsquery('english'::regconfig, ${term.text}::text || ':*')`;
  return term.signed
    ? sql`(${prefix} || to_tsquery('english'::regconfig, '-' || ${term.text}::text || ':*'))`
    : prefix;
}

const sqlKind = (term: SearchTerm): string => (term.signed ? `signed-${term.kind}` : term.kind);

/**
 * A joined token as one quoted, prefixed operand (`'index.ts':*`). The text stays a bound
 * parameter; Postgres doubles its backslashes and quotes, so none of it is read as syntax.
 */
function wholeTsQuery(text: string): SQL {
  return sql`to_tsquery('english'::regconfig,
    '''' || replace(replace(${text}::text, '\\', '\\\\'), '''', '''''') || ''':*')`;
}

const and = (parts: readonly SQL[]): SQL =>
  parts.length === 0 ? sql`''::tsquery` : sql`(${sql.join([...parts], sql` && `)})`;

/** The tsquery of the whole search: every term ANDed; a stop word adds nothing. */
export function searchTsQuery(query: SearchQuery): SQL {
  const { compound, terms } = query;
  if (compound === undefined) return and(terms.map(termTsQuery));
  const rest = terms.filter((term) => term.token !== compound.token).map(termTsQuery);
  const own = terms.filter((term) => term.token === compound.token).map(termTsQuery);
  return and([...rest, sql`(${and(own)} || ${wholeTsQuery(compound.text)})`]);
}

const array = (values: readonly (string | number)[], type: 'text' | 'int'): SQL =>
  sql`${sql.param([...values])}::${sql.raw(type)}[]`;

/** In the identifier query a part of a joined token is also met by the whole token. */
const unlessWhole = ({ compound }: SearchQuery): SQL =>
  compound === undefined
    ? sql``
    : sql`
            AND NOT (term.term_token = ${compound.token}::int
              AND ${titleVector} @@ ${wholeTsQuery(compound.text)})`;

/** Issues named by identifier whose title holds every other term (§3.3, D29). */
function identifierBranch(query: SearchQuery, visible: SQL, q: SQL): SQL {
  const excluded = query.identifiers.flatMap((identifier, i) =>
    identifier.tokens.map((token) => ({ ident: i + 1, token })),
  );
  return sql`
    SELECT issues.id, ${sql.raw(String(TIER.identifier))} AS tier,
           ts_rank_cd(${titleVector}, ${q}, 1) AS score
      FROM unnest(${array(
        query.identifiers.map((i) => i.key),
        'text',
      )}, ${array(
        query.identifiers.map((i) => i.number),
        'int',
      )}) WITH ORDINALITY AS ident(ident_key, ident_number, idx)
      JOIN teams ON teams.key = ident.ident_key
      JOIN issues ON issues.team_id = teams.id AND issues.number = ident.ident_number
     WHERE ${visible}
       AND NOT EXISTS (
         SELECT 1
           FROM unnest(${array(query.terms.map(sqlKind), 'text')}, ${array(
             query.terms.map((t) => t.text),
             'text',
           )}, ${array(
             query.terms.map((t) => t.token),
             'int',
           )}) AS term(term_kind, term_text, term_token)
          CROSS JOIN LATERAL (SELECT CASE term.term_kind
                  WHEN 'word' THEN plainto_tsquery('english'::regconfig, term.term_text)
                  WHEN 'phrase' THEN phraseto_tsquery('english'::regconfig, term.term_text)
                  WHEN 'signed-word' THEN plainto_tsquery('english'::regconfig, term.term_text)
                    || plainto_tsquery('english'::regconfig, '-' || term.term_text)
                  WHEN 'signed-prefix' THEN
                    to_tsquery('english'::regconfig, term.term_text || ':*')
                    || to_tsquery('english'::regconfig, '-' || term.term_text || ':*')
                  ELSE to_tsquery('english'::regconfig, term.term_text || ':*')
                END AS tq) AS built
          WHERE NOT EXISTS (
                  SELECT 1 FROM unnest(${array(
                    excluded.map((e) => e.ident),
                    'int',
                  )}, ${array(
                    excluded.map((e) => e.token),
                    'int',
                  )}) AS ex(ex_ident, ex_token)
                   WHERE ex.ex_ident = ident.idx AND ex.ex_token = term.term_token)
            AND numnode(built.tq) > 0
            AND NOT (${titleVector} @@ built.tq)${unlessWhole(query)})`;
}

/**
 * `WITH best AS (…)`: one row per matching visible issue, with its best tier and that tier's
 * score. No branch has a `LIMIT`, so none can drop the right hit or change the count.
 */
export function searchMatches(query: SearchQuery, visible: SQL): SQL {
  const q = searchTsQuery(query);
  const branches: SQL[] = [
    sql`
    SELECT issues.id, ${sql.raw(String(TIER.title))} AS tier,
           ts_rank_cd(${titleVector}, ${q}, 1) AS score
      FROM issues
     WHERE numnode(${q}) > 0 AND ${titleVector} @@ ${q} AND ${visible}`,
    sql`
    SELECT issues.id, ${sql.raw(String(TIER.description))} AS tier,
           ts_rank_cd(t.search_vector, ${q}, 1) AS score
      FROM issue_search_text t
      JOIN issues ON issues.id = t.issue_id
     WHERE numnode(${q}) > 0 AND t.search_vector @@ ${q} AND ${visible}`,
    sql`
    SELECT issues.id, ${sql.raw(String(TIER.comment))} AS tier,
           ts_rank_cd(c.search_vector, ${q}, 1) AS score
      FROM comment_search_text c
      JOIN comments ON comments.id = c.comment_id AND comments.deleted_at IS NULL
      JOIN issues ON issues.id = comments.issue_id
     WHERE numnode(${q}) > 0 AND c.search_vector @@ ${q} AND ${visible}`,
  ];
  if (query.identifiers.length > 0) branches.unshift(identifierBranch(query, visible, q));
  return sql`WITH matches AS (${sql.join(branches, sql` UNION ALL `)}),
  best AS (
    SELECT DISTINCT ON (id) id, tier, score FROM matches ORDER BY id, tier, score DESC
  )`;
}
