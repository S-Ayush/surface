// PLAN-022 S4: a reference value with U+0000 is not found without a query. Postgres rejects the
// character in text, so it must never reach SQL (the same rule as the single lookup, SPEC-003 §4).
import { eachOrSkip, elementFail, IssueRef, scopedTo, StatusRef, UserRef } from '@surface/domain';
import type { Actor } from '@surface/domain';
import { defineOperation } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { resolveElementRefs } from '../src/executor/refs/resolve.js';
import type { Queryable } from '../src/db/pool.js';

const op = defineOperation({
  name: 'debug.nul',
  kind: 'query',
  domain: 'debug',
  summary: 'Resolve element references',
  description: 'Test fixture for names with U+0000.',
  keywords: ['refs', 'nul'],
  input: z.object({
    updates: z.array(
      z.object({
        issue: eachOrSkip(IssueRef),
        status: elementFail(scopedTo(StatusRef, 'issue')).optional(),
        assignee: elementFail(UserRef).optional(),
      }),
    ),
  }),
  output: z.object({}),
  permission: () => true,
  destructive: false,
  examples: [],
  internal: true,
});

const actor: Actor = {
  kind: 'user',
  userId: '0192f0c1-0000-7000-8000-000000003001',
  role: 'member',
  groups: ['workspace'],
  publicTeams: [],
  memberOf: [],
};

/** A database that fails the test the moment anything is asked of it. */
const forbidden = {
  calls: 0,
  query: () => {
    forbidden.calls += 1;
    return Promise.reject(new Error('a value with U+0000 reached the database'));
  },
} as unknown as Queryable & { calls: number };

describe('a reference value with U+0000', () => {
  it('is not found without any query, and gives the same message shape as an unknown value', async () => {
    const result = await resolveElementRefs(
      op,
      { updates: [{ issue: 'ENG-1\u0000' }, { issue: '\u0000' }] },
      actor,
      forbidden,
    );
    expect(forbidden.calls).toBe(0);
    const list = result['updates'] ?? [];
    expect(list).toHaveLength(2);
    for (const item of list) {
      expect(item.ok).toBe(false);
      if (item.ok) continue;
      expect(item.error.code).toBe('NOT_FOUND');
      expect(item.error.path).toEqual(['issue']);
      expect(item.error.message).toMatch(/not found/i);
    }
  });
});
