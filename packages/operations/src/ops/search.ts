/**
 * `issue.search` (SPEC-023 §6, PLAN-023 S7 and S8): full-text search over the issues the actor can
 * see. Query only; the server does the matching, ranking and paging.
 */
import { FilterSchema, TeamRef } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { IssueSummarySchema } from './issue.js';

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 200;
export const SEARCH_LIMIT_DEFAULT = 25;
export const SEARCH_LIMIT_MAX = 50;
/** At most this many hits in total, and the most `totalCount` says (E12). */
export const SEARCH_TOTAL_MAX = 500;
/** What a search past the server's statement timeout answers (SPEC-023 §6, E13). */
export const SEARCH_TIMEOUT_MESSAGE =
  'Search took too long. Try more specific words or add a filter.';
export const SEARCH_ORDERS = ['relevance', 'updatedAt', 'createdAt'] as const;
export const SEARCH_MATCHES = ['identifier', 'title', 'description', 'comment'] as const;

/** Characters, not UTF-16 units, as the parser counts them (§3.3). */
const length = (text: string): number => [...text].length;

/** `[start, end]` offsets (UTF-16, end exclusive) into the text they highlight. */
const Highlights = z.array(z.tuple([z.int().min(0), z.int().min(0)]));

export const SearchHitSchema = z.object({
  issue: IssueSummarySchema,
  /** The best place the query matched. */
  matchedIn: z.enum(SEARCH_MATCHES),
  /** Plain text cut from the description or comment; `null` for identifier and title hits. */
  snippet: z.object({ text: z.string(), highlights: Highlights }).nullable(),
  /** The best matching comment, when `matchedIn` is `comment`. */
  comment: z
    .object({ id: z.uuid(), author: z.object({ id: z.uuid(), name: z.string() }) })
    .nullable(),
  /** Ranges into `issue.title`. */
  titleHighlights: Highlights,
});

export type SearchHit = z.output<typeof SearchHitSchema>;

export const issueSearch = defineOperation({
  name: 'issue.search',
  kind: 'query',
  domain: 'issue',
  summary: 'Search issues',
  description:
    'Full-text search of visible issues by identifier (ENG-12), title, description and comments. All words must be in one of them. "Quoted text" matches a phrase. Deleted issues never appear; archived ones only with includeArchived. At most 500 hits.',
  keywords: ['search', 'find', 'full text', 'query', 'text'],
  input: z.object({
    query: z
      .string()
      .trim()
      .refine((q) => length(q) >= SEARCH_MIN_LENGTH, 'Type at least 2 characters to search.')
      .refine((q) => length(q) <= SEARCH_MAX_LENGTH, 'Search text can be at most 200 characters.')
      .meta({ description: 'The search text, 2 to 200 characters.' }),
    filter: FilterSchema.optional(),
    team: TeamRef.optional(),
    includeArchived: z.boolean().optional(),
    orderBy: z.enum(SEARCH_ORDERS).optional(),
    limit: z.int().min(1).max(SEARCH_LIMIT_MAX).optional(),
    cursor: z.string().max(1000).optional(),
    withTotal: z.boolean().optional(),
  }),
  output: z.object({
    nodes: z.array(SearchHitSchema),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    totalCount: z.int().min(0).optional(),
    totalCountCapped: z.boolean().optional(),
  }),
  permission: (p) => p.any(),
  destructive: false,
  // SPEC-023 §5.3 item 9: counts only, never the text.
  logFields: (input, output) => ({
    queryLength: length(input.query),
    ...(output === undefined ? {} : { resultCount: output.nodes.length }),
  }),
  examples: [
    { query: 'login' },
    { query: 'ENG-1' },
    { query: '"login redirect"', team: 'ENG', includeArchived: true, orderBy: 'updatedAt' },
  ],
});
