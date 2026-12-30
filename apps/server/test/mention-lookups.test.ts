// PLAN-041 S2: the mention reads send a list as one array parameter (SPEC-041 §4.3).
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { linkLookup, userNames } from '../src/mentions/lookups.js';

/** A transaction that only records the `WHERE` it is given. */
function recording() {
  const conditions: SQL[] = [];
  const tx = {
    select: () => ({
      from: () => ({
        where: (condition: SQL) => {
          conditions.push(condition);
          return Promise.resolve([]);
        },
      }),
    }),
  };
  const ctx = { tx, actor: { kind: 'system' } };
  return {
    // A test double: only `select().from().where()` is used by these two reads.
    ctx: ctx as unknown as Parameters<typeof userNames>[0],
    params: () => conditions.map((c) => new PgDialect().sqlToQuery(c).params.length),
  };
}

const many = Array.from({ length: 5000 }, (_, i) => `u${String(i)}`);

describe('mention lookups', () => {
  it('pass the names as one parameter beside the active flag', async () => {
    const seen = recording();
    await linkLookup(seen.ctx).users(many);
    expect(seen.params()).toEqual([2]);
  });

  it('pass the ids as one parameter', async () => {
    const seen = recording();
    await userNames(seen.ctx, many);
    expect(seen.params()).toEqual([1]);
  });
});
