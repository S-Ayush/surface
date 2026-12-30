// PLAN-023 S16: the address, the remembered display options and searches, and the server seam.
import { describe, expect, it } from 'vitest';
import {
  readSearchDisplay,
  saveSearchDisplay,
} from '../src/features/search/display-preferences.js';
import { mergeServerResults, type ResultRow } from '../src/features/search/search-rows.js';
import {
  readSearchQuery,
  searchPath,
  writeSearchQuery,
} from '../src/features/search/search-url.js';
import {
  addRecentSearch,
  clearRecentSearches,
  readRecentSearches,
} from '../src/search/recent-searches.js';

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('the search address', () => {
  it('round trips the query and Include archived, keeping other parameters', () => {
    const search = writeSearchQuery('?filter=abc', { q: 'a & b', includeArchived: false });
    expect(search).toContain('filter=abc');
    expect(readSearchQuery(search)).toEqual({ q: 'a & b', includeArchived: false });
    expect(writeSearchQuery('?q=x', { q: '', includeArchived: undefined })).toBe('');
    expect(searchPath(' ')).toBe('/search');
    expect(readSearchQuery(searchPath('log in').slice('/search'.length)).q).toBe('log in');
  });
});

describe('what the device remembers', () => {
  it('keeps the display options, defaulting when storage fails', () => {
    const storage = memory();
    saveSearchDisplay({ order: 'updatedAt', includeArchived: false }, storage);
    expect(readSearchDisplay(storage)).toEqual({ order: 'updatedAt', includeArchived: false });
    expect(readSearchDisplay(null)).toEqual({ order: 'relevance', includeArchived: true });
  });

  it('keeps the last five searches per user until sign-out', () => {
    const storage = memory();
    for (const q of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) addRecentSearch('u', q, storage);
    expect(readRecentSearches('u', storage)).toEqual(['b', 'f', 'e', 'd', 'c']);
    expect(readRecentSearches('v', storage)).toEqual([]);
    clearRecentSearches('u', storage);
    expect(readRecentSearches('u', storage)).toEqual([]);
  });
});

describe('the server seam', () => {
  const hit = (id: string) => ({ id }) as ResultRow;

  it('takes the server’s list, keeping local rows it can’t know yet', () => {
    const merged = mergeServerResults(
      [hit('a'), hit('pending')],
      [hit('b'), hit('a')],
      (id) => id === 'pending',
      { query: 'x', order: 'relevance' },
    );
    expect(merged.map((h) => h.id)).toEqual(['pending', 'b', 'a']);
  });
});

describe('where a pending local row goes among the server rows (E42)', () => {
  const ranked = (
    id: string,
    bucket: number,
    updatedAt: string,
    createdAt = updatedAt,
  ): ResultRow =>
    ({
      id,
      kind: 'issue',
      title: id,
      held: true,
      rank: { identifier: `ENG-${id}`, bucket, tier: 0, updatedAt, createdAt },
    }) as unknown as ResultRow;
  const server = [ranked('1', 0, '2026-12-20'), ranked('2', 1, '2026-12-25')];
  const order = (local: ResultRow, by: 'relevance' | 'updatedAt', query = 'login') =>
    mergeServerResults([local], server, () => true, { query, order: by }).map((r) => r.id);

  it('places it by the comparator of the chosen order', () => {
    expect(order(ranked('3', 0, '2026-12-10'), 'relevance')).toEqual(['1', '3', '2']);
    expect(order(ranked('3', 2, '2026-12-30'), 'relevance')).toEqual(['1', '2', '3']);
    expect(order(ranked('3', 2, '2026-12-30'), 'relevance', 'eng-3')).toEqual(['3', '1', '2']);
    expect(order(ranked('3', 0, '2026-12-10'), 'updatedAt')).toEqual(['1', '2', '3']);
    expect(order(ranked('3', 0, '2026-12-30'), 'updatedAt')).toEqual(['3', '1', '2']);
  });
});
