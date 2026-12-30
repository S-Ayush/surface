// PLAN-022 S4, SPEC-030 and SPEC-032 §6: a bulk change names a cycle, project, milestone and parent
// per element. A stub database answers by table; it cannot prove the SQL.
import type { Actor } from '@surface/domain';
import { ALL_OPERATIONS, issueBulkUpdate } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import type { ResolvedRef } from '@surface/operations';
import { refPlan, resolveElementRefs } from '../src/executor/refs/resolve.js';

const uid = (n: number): string => `0192f0c1-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const TEAM = uid(1);
const actor: Actor = {
  kind: 'system',
  userId: uid(2),
  role: 'admin',
  groups: [],
  publicTeams: [],
  memberOf: [],
};

/** The id of a single resolved reference. */
const idOf = (ref: ResolvedRef | null | undefined): unknown =>
  ref !== null && ref !== undefined && 'id' in ref ? ref.id : undefined;

const issue = (number: number) => ({
  id: uid(100 + number),
  teamId: TEAM,
  teamKey: 'ENG',
  number,
  syncGroups: [],
});

function stubDb() {
  const queries: string[] = [];
  const answer = (sql: string): unknown[] => {
    if (sql.includes('FROM cycles')) return [{ id: uid(3), teamId: TEAM, number: 4 }];
    if (sql.includes('FROM projects p')) return [];
    if (sql.includes('FROM issues i')) return [issue(1), issue(2), issue(3)];
    throw new Error(`unexpected query: ${sql}`);
  };
  const db = {
    query: (sql: string) => {
      queries.push(sql);
      return Promise.resolve({ rows: answer(sql) });
    },
  } as unknown as Queryable;
  return { db, queries };
}

describe('element references for bulk planning fields', () => {
  it('builds a plan for every registered operation', () => {
    for (const def of ALL_OPERATIONS) expect(() => refPlan(def), def.name).not.toThrow();
  });

  it('resolves a cycle and a parent per element, looking the cycle up once', async () => {
    const { db, queries } = stubDb();
    const refs = await resolveElementRefs(
      issueBulkUpdate,
      {
        updates: [
          { issue: 'ENG-1', cycle: 'current', parent: 'ENG-3' },
          { issue: 'ENG-2', cycle: 'current', parent: null },
        ],
      },
      actor,
      db,
    );
    const [first, second] = refs['updates'] ?? [];
    expect(first?.ok && idOf(first.refs['cycle'])).toBe(uid(3));
    expect(first?.ok && idOf(first.refs['parent'])).toBe(uid(103));
    expect(second?.ok && idOf(second.refs['cycle'])).toBe(uid(3));
    expect(queries.filter((q) => q.includes('FROM cycles'))).toHaveLength(1);
  });

  it('fails only the elements that name a project or parent that is not there', async () => {
    const { db } = stubDb();
    const refs = await resolveElementRefs(
      issueBulkUpdate,
      {
        updates: [
          { issue: 'ENG-1', project: 'Nope' },
          { issue: 'ENG-2', parent: 'ENG-99' },
          { issue: 'ENG-3' },
        ],
      },
      actor,
      db,
    );
    expect(refs['updates']?.map((r) => (r.ok ? 'ok' : r.error.code))).toEqual([
      'NOT_FOUND',
      'NOT_FOUND',
      'ok',
    ]);
  });
});
