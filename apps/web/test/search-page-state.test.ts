// PLAN-023 S16: the address, the remembered display options and searches, and the server seam.
import { describe, expect, it } from 'vitest';
import {
  readSearchDisplay,
  saveSearchDisplay,
} from '../src/features/search/display-preferences.js';
import { mergeServerResults, type ServerHit } from '../src/features/search/search-server.js';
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
  const hit = (id: string) => ({ id }) as ServerHit;

  it('takes the server’s list, keeping local rows it can’t know yet', () => {
    const merged = mergeServerResults(
      [hit('a'), hit('pending')],
      [hit('b'), hit('a')],
      (id) => id === 'pending',
    );
    expect(merged.map((h) => h.id)).toEqual(['pending', 'b', 'a']);
  });
});
