// `skipped` on an `ok` mutation result (sync-protocol §4.4 v0.9, PLAN-022 S5, AC-12 codec half).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  MAX_SKIPPED_PER_RESULT,
  decodeMutateResponse,
  mutationOkSchema,
  mutationResultSchema,
} from '../src/index.js';

const ok = { seq: 1, status: 'ok', lastSyncId: 9 } as const;
const entry = (index: number) => ({ index, code: 'NOT_FOUND', message: 'gone' });

describe('mutationOkSchema skipped', () => {
  it('keeps skipped, with its path, when it parses a stored result', () => {
    const stored = { ...ok, skipped: [{ ...entry(3), path: ['status', 0] }] };
    expect(mutationResultSchema.parse(stored)).toEqual(stored);
  });

  it('accepts a result with and without it, and with []', () => {
    expect(mutationOkSchema.safeParse(ok).success).toBe(true);
    expect(mutationOkSchema.safeParse({ ...ok, skipped: [] }).success).toBe(true);
    expect(decodeMutateResponse({ results: [ok, { ...ok, seq: 2, skipped: [entry(0)] }] })).toEqual(
      { results: [ok, { ...ok, seq: 2, skipped: [entry(0)] }] },
    );
  });

  it('allows at most 250 entries', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => entry(i));
    expect(
      mutationOkSchema.safeParse({ ...ok, skipped: many(MAX_SKIPPED_PER_RESULT) }).success,
    ).toBe(true);
    expect(
      mutationOkSchema.safeParse({ ...ok, skipped: many(MAX_SKIPPED_PER_RESULT + 1) }).success,
    ).toBe(false);
  });

  it('allows a message of 240 UTF-8 bytes and refuses 241', () => {
    const at = (message: string) =>
      mutationOkSchema.safeParse({ ...ok, skipped: [{ ...entry(0), message }] });
    expect(at('a'.repeat(240)).success).toBe(true);
    expect(at('a'.repeat(241)).success).toBe(false);
    expect(at('é'.repeat(120)).success).toBe(true);
    expect(at('é'.repeat(121)).success).toBe(false);
  });

  it('allows a path of 6 segments of at most 32 bytes, and refuses more', () => {
    const at = (path: (string | number)[]) =>
      mutationOkSchema.safeParse({ ...ok, skipped: [{ ...entry(0), path }] });
    expect(at(['a', 'b', 'c', 'd', 'e', 'f']).success).toBe(true);
    expect(at(['a', 'b', 'c', 'd', 'e', 'f', 'g']).success).toBe(false);
    expect(at(['x'.repeat(32)]).success).toBe(true);
    expect(at(['x'.repeat(33)]).success).toBe(false);
    expect(at([-1]).success).toBe(false);
  });

  it('refuses an entry that carries no index or code', () => {
    expect(
      mutationOkSchema.safeParse({ ...ok, skipped: [{ code: 'X', message: 'm' }] }).success,
    ).toBe(false);
    expect(
      mutationOkSchema.safeParse({ ...ok, skipped: [{ index: 0, message: 'm' }] }).success,
    ).toBe(false);
  });

  it('is ignored by an older decoder, which strips the key it does not know', () => {
    const before = z.object({
      seq: z.number(),
      status: z.literal('ok'),
      lastSyncId: z.number(),
    });
    expect(before.parse({ ...ok, skipped: [entry(0)] })).toEqual(ok);
  });

  it('echoes no issue reference: an extra issue key is dropped', () => {
    const parsed = mutationOkSchema.parse({ ...ok, skipped: [{ ...entry(0), issue: 'ENG-1' }] });
    expect(parsed.skipped?.[0]).toEqual(entry(0));
  });
});
