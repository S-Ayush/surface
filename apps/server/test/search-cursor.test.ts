// PLAN-023 S7: keyset cursors and the timeout message of `issue.search` (SPEC-023 §6).
import { describe, expect, it } from 'vitest';
import {
  decodeSearchCursor,
  encodeSearchCursor,
  searchFingerprint,
} from '../src/handlers/issues/search-cursor.js';
import { SEARCH_TIMEOUT_MESSAGE, withSearchTimeout } from '../src/handlers/issues/search.js';

const id = '0190b7f0-0000-7000-8000-000000000001';
const h = searchFingerprint(['login', null, null, false, 'relevance']);
const cursor = { h, k: ['1', '0', '1', '-0.06079271', '-1798000000000'], i: id };

describe('search cursor', () => {
  it('keeps the score text exactly as Postgres gave it', () => {
    expect(decodeSearchCursor(encodeSearchCursor(cursor), 'relevance', h)).toEqual(cursor);
    const tiny = { ...cursor, k: ['1', '0', '1', '-1.5e-07', '-1'] };
    expect(decodeSearchCursor(encodeSearchCursor(tiny), 'relevance', h).k[3]).toBe('-1.5e-07');
  });

  it('refuses a tampered key its Postgres type can not hold', () => {
    for (const k of [
      ['99999999999', '0', '1', '0', '-1'],
      ['1', '0', '1', '1e999', '-1'],
      ['1', '0', '1', '1e-999', '-1'],
      ['1', '0', '1', '0', '-99999999999999999999'],
      ['1.5', '0', '1', '0', '-1'],
    ]) {
      expect(() =>
        decodeSearchCursor(encodeSearchCursor({ ...cursor, k }), 'relevance', h),
      ).toThrow(/cursor is not valid/);
    }
  });

  it('refuses a cursor of another query or order, and nonsense', () => {
    const text = encodeSearchCursor(cursor);
    const other = searchFingerprint(['other', null, null, false, 'relevance']);
    expect(() => decodeSearchCursor(text, 'relevance', other)).toThrow(/different search/);
    expect(() => decodeSearchCursor(text, 'updatedAt', h)).toThrow(/not valid/);
    expect(() => decodeSearchCursor('nonsense', 'relevance', h)).toThrow(/not valid/);
    const injected = { ...cursor, k: ['1; DROP', '0', '1', '0', '0'] };
    expect(() => decodeSearchCursor(encodeSearchCursor(injected), 'relevance', h)).toThrow(
      /not valid/,
    );
  });
});

describe('search timeout', () => {
  it('says how to fix a cancelled query, and leaves other errors alone', async () => {
    const wrapped = (code: string) => new Error('query failed', { cause: { code } });
    await expect(withSearchTimeout(() => Promise.reject(wrapped('57014')))).rejects.toMatchObject({
      code: 'INTERNAL',
      message: SEARCH_TIMEOUT_MESSAGE,
    });
    const other = wrapped('42P01');
    await expect(withSearchTimeout(() => Promise.reject(other))).rejects.toBe(other);
  });
});
