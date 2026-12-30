/**
 * Keyset paging of `issue.search` (SPEC-023 §6). Every sort key is turned so that ascending is the
 * wanted order, so "after the cursor" is one row comparison. Keys travel as Postgres's own text
 * (the `float4` score must come back bit for bit). The cursor is bound to the query, filter and
 * order by a hash.
 */
import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { SurfaceError } from '../../executor/errors.js';

export type SearchOrder = 'relevance' | 'updatedAt' | 'createdAt';

interface SortKey {
  readonly name: string;
  readonly type: 'int' | 'bigint' | 'float4';
}

/** Exact identifier, state bucket, field tier, score, then newest first (§3.4). */
export const SORT_KEYS: Readonly<Record<SearchOrder, readonly SortKey[]>> = {
  relevance: [
    { name: 'k_exact', type: 'int' },
    { name: 'k_bucket', type: 'int' },
    { name: 'k_tier', type: 'int' },
    { name: 'k_score', type: 'float4' },
    { name: 'k_time', type: 'bigint' },
  ],
  updatedAt: [{ name: 'k_time', type: 'bigint' }],
  createdAt: [{ name: 'k_time', type: 'bigint' }],
};

const CursorSchema = z.strictObject({
  h: z.string(),
  k: z.array(z.string().regex(/^-?\d+(\.\d+)?(e[+-]?\d+)?$/)),
  i: z.uuid(),
});

export type SearchCursor = z.output<typeof CursorSchema>;

export function searchFingerprint(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 16);
}

export function encodeSearchCursor(cursor: SearchCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function refuse(message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, {
    issues: [{ path: ['cursor'], message }],
  });
}

const BAD = 'This cursor is not valid. Use pageInfo.endCursor from the previous page.';

function fitsType(type: SortKey['type'], value: string): boolean {
  if (type === 'float4') {
    const size = Math.abs(Number(value));
    // `float4`'s range: beyond it, and below its smallest normal number, Postgres refuses.
    return size === 0 ? /^-?0(\.0+)?(e[+-]?\d+)?$/.test(value) : size >= 1.2e-38 && size <= 3.4e38;
  }
  if (!/^-?\d{1,18}$/.test(value)) return false;
  return type === 'bigint' || Math.abs(Number(value)) <= 2_147_483_647;
}

export function decodeSearchCursor(
  text: string,
  order: SearchOrder,
  fingerprint: string,
): SearchCursor {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    throw refuse(BAD);
  }
  const parsed = CursorSchema.safeParse(json);
  if (!parsed.success) throw refuse(BAD);
  if (parsed.data.h !== fingerprint) {
    throw refuse(
      'This cursor belongs to a different search. Drop the cursor to start from the first page.',
    );
  }
  const keys = SORT_KEYS[order];
  // Each key must fit its Postgres type, or the cast in the query fails as a 500.
  const fits = keys.every((key, i) => fitsType(key.type, parsed.data.k[i] ?? ''));
  if (parsed.data.k.length !== keys.length || !fits) throw refuse(BAD);
  return parsed.data;
}

/** `(k…, id) > (cursor…)`. */
export function afterSearchCursor(cursor: SearchCursor, order: SearchOrder): SQL {
  const keys = SORT_KEYS[order];
  const names = sql.raw([...keys.map((k) => k.name), 'id'].join(', '));
  const values = keys.map((k, i) => sql`${cursor.k[i] ?? '0'}::${sql.raw(k.type)}`);
  values.push(sql`${cursor.i}::uuid`);
  return sql`(${names}) > (${sql.join(values, sql`, `)})`;
}
