// PLAN-023 S5, SPEC-023 §3.4 (AC-7 parts): each rung of the ranking, and the two date sorts.
import { describe, expect, it } from 'vitest';
import {
  SEARCH_BUCKETS,
  SEARCH_TIERS,
  compareSearchByTime,
  compareSearchHits,
  searchBucket,
  type SearchHit,
} from './search-rank.js';
import { STATUS_CATEGORIES } from './status-category.js';

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
  id: 'm',
  exactIdentifier: false,
  bucket: SEARCH_BUCKETS.active,
  tier: SEARCH_TIERS.title,
  score: 1,
  updatedAt: 100,
  ...over,
});

describe('searchBucket', () => {
  it('puts started and unstarted first, then backlog with Triage, completed, canceled with Duplicate', () => {
    const bucket = (statusCategory: (typeof STATUS_CATEGORIES)[number]) =>
      searchBucket({ statusCategory, archived: false });
    expect(bucket('started')).toBe(SEARCH_BUCKETS.active);
    expect(bucket('unstarted')).toBe(SEARCH_BUCKETS.active);
    expect(bucket('backlog')).toBe(SEARCH_BUCKETS.backlog);
    expect(bucket('triage')).toBe(SEARCH_BUCKETS.backlog);
    expect(bucket('completed')).toBe(SEARCH_BUCKETS.completed);
    expect(bucket('canceled')).toBe(SEARCH_BUCKETS.canceled);
    expect(bucket('duplicate')).toBe(SEARCH_BUCKETS.canceled);
  });

  it('puts an archived issue last whatever its category', () => {
    for (const statusCategory of STATUS_CATEGORIES) {
      expect(searchBucket({ statusCategory, archived: true })).toBe(SEARCH_BUCKETS.archived);
    }
  });
});

describe('compareSearchHits', () => {
  const before = (better: SearchHit, worse: SearchHit): void => {
    expect(compareSearchHits(better, worse)).toBeLessThan(0);
    expect(compareSearchHits(worse, better)).toBeGreaterThan(0);
  };

  it('puts an exact identifier before everything else', () => {
    before(
      hit({
        exactIdentifier: true,
        bucket: SEARCH_BUCKETS.archived,
        tier: SEARCH_TIERS.comments,
        score: 0,
      }),
      hit({ score: 99 }),
    );
  });

  it('then orders by bucket, tier, score, updatedAt and id', () => {
    before(
      hit({ bucket: SEARCH_BUCKETS.active, tier: SEARCH_TIERS.comments }),
      hit({ bucket: SEARCH_BUCKETS.backlog }),
    );
    before(
      hit({ tier: SEARCH_TIERS.title, score: 1 }),
      hit({ tier: SEARCH_TIERS.description, score: 9 }),
    );
    before(hit({ tier: SEARCH_TIERS.description }), hit({ tier: SEARCH_TIERS.comments }));
    before(hit({ score: 2, updatedAt: 1 }), hit({ score: 1, updatedAt: 9 }));
    before(hit({ updatedAt: 9 }), hit({ updatedAt: 1 }));
    before(hit({ id: 'a' }), hit({ id: 'b' }));
  });

  it('calls a hit equal to itself', () => {
    expect(compareSearchHits(hit(), hit())).toBe(0);
  });
});

describe('compareSearchHits with a NaN score', () => {
  it('treats NaN as the lowest score, equal to itself', () => {
    expect(compareSearchHits(hit({ score: Number.NaN }), hit({ score: Number.NaN }))).toBe(0);
    expect(compareSearchHits(hit({ score: Number.NaN }), hit({ score: -5 }))).toBeGreaterThan(0);
    expect(compareSearchHits(hit({ score: -5 }), hit({ score: Number.NaN }))).toBeLessThan(0);
    expect(
      compareSearchHits(hit({ score: Number.NaN, id: 'a' }), hit({ score: Number.NaN, id: 'b' })),
    ).toBeLessThan(0);
  });
});

describe('compareSearchByTime (Last updated, Last created)', () => {
  it('sorts newest first, then by id', () => {
    const rows = [
      { id: 'b', time: 5 },
      { id: 'a', time: 5 },
      { id: 'c', time: 9 },
      { id: 'd', time: 1 },
    ];
    expect(rows.sort(compareSearchByTime).map((row) => row.id)).toEqual(['c', 'a', 'b', 'd']);
  });
});
