// SPEC-023 §3.4 (PLAN-023 S5): one comparator for the local and the server results. Every input is
// a property of the row itself (§5.3), never a count or a statistic over other rows.
import type { StatusCategory } from './status-category.js';

/** Lower sorts first. */
export const SEARCH_BUCKETS = {
  active: 0,
  backlog: 1,
  completed: 2,
  canceled: 3,
  archived: 4,
} as const;

export type SearchBucket = (typeof SEARCH_BUCKETS)[keyof typeof SEARCH_BUCKETS];

/** Title before description before comments (§3.4 item 3). */
export const SEARCH_TIERS = { title: 0, description: 1, comments: 2 } as const;
export type SearchTier = (typeof SEARCH_TIERS)[keyof typeof SEARCH_TIERS];

/** Started and unstarted, then backlog (Triage joins it), completed, canceled (Duplicate too), archived. */
export function searchBucket(issue: {
  readonly statusCategory: StatusCategory;
  readonly archived: boolean;
}): SearchBucket {
  if (issue.archived) return SEARCH_BUCKETS.archived;
  switch (issue.statusCategory) {
    case 'started':
    case 'unstarted':
      return SEARCH_BUCKETS.active;
    case 'backlog':
    case 'triage':
      return SEARCH_BUCKETS.backlog;
    case 'completed':
      return SEARCH_BUCKETS.completed;
    case 'canceled':
    case 'duplicate':
      return SEARCH_BUCKETS.canceled;
  }
}

export interface SearchHit {
  readonly id: string;
  readonly exactIdentifier: boolean;
  readonly bucket: SearchBucket;
  readonly tier: SearchTier;
  /** Higher is better. NaN counts as the lowest score, so the order stays total. */
  readonly score: number;
  /** Milliseconds since the epoch. */
  readonly updatedAt: number;
}

function byId(a: string, b: string): number {
  // Code-unit order: the same on every device and locale, so the order is total (AC-7).
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Most relevant (§3.4): a total order. */
export function compareSearchHits(a: SearchHit, b: SearchHit): number {
  if (a.exactIdentifier !== b.exactIdentifier) return a.exactIdentifier ? -1 : 1;
  if (a.bucket !== b.bucket) return a.bucket - b.bucket;
  if (a.tier !== b.tier) return a.tier - b.tier;
  const scoreA = Number.isNaN(a.score) ? Number.NEGATIVE_INFINITY : a.score;
  const scoreB = Number.isNaN(b.score) ? Number.NEGATIVE_INFINITY : b.score;
  if (scoreA !== scoreB) return scoreA > scoreB ? -1 : 1;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
  return byId(a.id, b.id);
}

/** Last updated and Last created (§3.4): newest first among the matches, then `id`. */
export function compareSearchByTime(
  a: { readonly id: string; readonly time: number },
  b: { readonly id: string; readonly time: number },
): number {
  if (a.time !== b.time) return a.time > b.time ? -1 : 1;
  return byId(a.id, b.id);
}
