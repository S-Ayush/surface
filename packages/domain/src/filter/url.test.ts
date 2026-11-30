// SPEC-021 AC-5 (functions): the ?filter value (PLAN-021 S1).
import { describe, expect, it } from 'vitest';
import { decodeFilterParam, encodeFilterParam, type Filter } from './index.js';

// Values made with the platform's own `Buffer.from(json, 'utf8').toString('base64url')`.
const KNOWN: { filter: Filter; value: string }[] = [
  { filter: { and: [] }, value: 'eyJhbmQiOltdfQ' },
  {
    filter: { and: [{ field: 'priority', op: 'in', value: [1, 2] }] },
    value: 'eyJhbmQiOlt7ImZpZWxkIjoicHJpb3JpdHkiLCJvcCI6ImluIiwidmFsdWUiOlsxLDJdfV19',
  },
  {
    filter: { field: 'title', op: 'contains', value: 'İ😀' },
    value: 'eyJmaWVsZCI6InRpdGxlIiwib3AiOiJjb250YWlucyIsInZhbHVlIjoixLDwn5iAIn0',
  },
];

describe('filter URL value (SPEC-021 §3.3 item 2)', () => {
  it.each(KNOWN)(
    'is the JSON as UTF-8 in base64url without padding: $value',
    ({ filter, value }) => {
      expect(encodeFilterParam(filter)).toBe(value);
      expect(decodeFilterParam(value)).toEqual({ ok: true, filter });
    },
  );

  it('calls a value invalid when it is not base64url, UTF-8, JSON or a Filter, and never throws', () => {
    const bad = [
      '',
      '!!!',
      'eyJhbmQiOltdfQ==', // padding
      'eyJhbmQiOltdfR', // trailing bits are not zero
      'A', // one character is never valid
      '_w', // 0xff is not UTF-8
      'eyJhbmQiOlt9', // {"and":[}: not JSON
      'eyJmb28iOjF9', // {"foo":1}: not a Filter
      'eyJhbmQiOltdLCJvciI6W119', // an and and an or at once
      'W10', // []
      'Ingi', // "x"
      'eyJhbmQiOltdfQA', // a NUL after the JSON
      'ü',
      encodeFilterParam({ and: [] }).repeat(5_000), // long, and not JSON
    ];
    for (const value of bad) {
      expect(decodeFilterParam(value), value.slice(0, 30)).toEqual({ ok: false });
    }
  });

  it('refuses a filter past FILTER_LIMITS', () => {
    let deep: Filter = { and: [] };
    for (let i = 0; i < 8; i++) deep = { and: [deep] };
    expect(decodeFilterParam(encodeFilterParam(deep))).toEqual({ ok: false });
  });
});
