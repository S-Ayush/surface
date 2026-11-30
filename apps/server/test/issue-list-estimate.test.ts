// PLAN-020 S8: `issue.list` accepts `orderBy: estimate` (SPEC-020 §6, AC-22). The SQL is checked as
// Drizzle builds it on a recording connection (the order of the rows over Postgres is the held
// `issue-list-estimate.int.test.ts`; the leak case is in `issue-leak.int.test.ts`). What is pinned
// here: the compiled order is `estimate DESC NULLS LAST, id`, visibility stays in the WHERE clause
// ahead of the keyset, and the (key, id) cursor round trips across the null boundary and at zero.
import type { Actor } from '@surface/domain';
import { issueList } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { queryHelpers } from '../src/executor/context.js';
import { SurfaceError } from '../src/executor/errors.js';
import { issueListModel } from '../src/handlers/issues/list-model.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const ID_A = '0192f0c1-7e5a-7b3c-9d4e-0000000000a1';
const ID_B = '0192f0c1-7e5a-7b3c-9d4e-0000000000a2';
const ID_C = '0192f0c1-7e5a-7b3c-9d4e-0000000000a3';

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`, `team:${TEAM}`],
  publicTeams: [],
  memberOf: [TEAM],
};

const row = (id: string, estimate: number | null): Record<string, unknown> => ({
  id,
  team_id: TEAM,
  number: 1,
  title: 'An issue',
  status_id: STATUS,
  priority: 0,
  assignee_id: null,
  label_ids: [],
  estimate,
  due_date: null,
  sort_order: 'a0',
  creator_id: ADA,
  started_at: null,
  completed_at: null,
  canceled_at: null,
  archived_at: null,
  deleted_at: null,
  deleted_by_id: null,
  sync_groups: [`team:${TEAM}`],
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
});

const noClient = {
  query: () => Promise.reject(new Error('no reference lookups here')),
} as unknown as Queryable;

/** Lists with the model's own helper over rows the "database" returns for every select. */
async function list(rows: Record<string, unknown>[], input: Record<string, unknown>) {
  const { db, statements } = recordingDb((text) => {
    const match = /^select (.+?) from "issues"/.exec(text);
    if (match?.[1] === undefined) return [];
    const columns = match[1].split(', ').map((c) => c.replace(/^.*"(\w+)"$/, '$1'));
    return rows.map((r) => columns.map((name) => r[name] ?? null));
  });
  const parsed = issueList.input.parse(input);
  const page = await queryHelpers(db, noClient, MEMBER, NOW).list(issueListModel, {
    orderBy: parsed.orderBy,
    limit: parsed.limit,
    cursor: parsed.cursor,
    includeArchived: parsed.includeArchived,
  });
  return { page, select: selectFromIssues(statements) };
}

const selectFromIssues = (statements: readonly Statement[]): Statement => {
  const statement = statements.find((s) => /^select .* from "issues"/.test(s.text));
  if (statement === undefined) throw new Error('no select from issues');
  return statement;
};

const BY_ESTIMATE = { orderBy: { field: 'estimate', direction: 'desc' } };

describe('issue.list orderBy estimate (AC-22)', () => {
  it('accepts estimate as a sort field, with either direction', () => {
    for (const direction of ['asc', 'desc']) {
      expect(issueList.input.safeParse({ orderBy: { field: 'estimate', direction } }).success).toBe(
        true,
      );
    }
    expect(issueListModel.order.estimate).toBe('number');
  });

  it('compiles to estimate DESC NULLS LAST, then id, after visibility', async () => {
    const { select } = await list([], BY_ESTIMATE);
    expect(select.text).toContain(
      'order by "issues"."estimate" DESC NULLS LAST, "issues"."id" asc',
    );
    // Visibility is in the WHERE clause, which Postgres applies before the sort and the keyset.
    expect(select.text.indexOf('"issues"."sync_groups" && $')).toBeGreaterThan(-1);
    expect(select.text.indexOf('where')).toBeLessThan(select.text.indexOf('order by'));
  });

  it('keeps nulls last when the direction is ascending, ties by id', async () => {
    const { select } = await list([], { orderBy: { field: 'estimate', direction: 'asc' } });
    expect(select.text).toContain('order by "issues"."estimate" ASC NULLS LAST, "issues"."id" asc');
  });

  it('keeps the default order for a list that names none', async () => {
    const { select } = await list([], {});
    expect(select.text).toContain('order by "issues"."sort_order" ASC NULLS LAST');
  });

  it('puts a cursor on the last row of a page: its estimate (zero included) and id', async () => {
    const first = await list([row(ID_A, 3), row(ID_B, 0), row(ID_C, null)], {
      ...BY_ESTIMATE,
      limit: 2,
    });
    expect(first.page.nodes).toHaveLength(2);
    expect(first.page.pageInfo.hasNextPage).toBe(true);
    const cursor = first.page.pageInfo.endCursor ?? '';
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))).toEqual({
      f: 'estimate',
      d: 'desc',
      k: 0,
      i: ID_B,
    });
    // Zero is a key, not a missing estimate: the next page compares with it, not with IS NULL.
    const next = await list([row(ID_C, null)], { ...BY_ESTIMATE, cursor });
    expect(next.select.text).toMatch(
      /\("issues"\."estimate" < \$\d+::double precision OR \("issues"\."estimate" = \$\d+::double precision AND "issues"\."id" > \$\d+::uuid\) OR "issues"\."estimate" IS NULL\)/i,
    );
    expect(next.select.params).toContain(0);
    expect(next.select.params).toContain(ID_B);
  });

  it('continues from a null boundary among the issues with no estimate only', async () => {
    const first = await list([row(ID_A, 5), row(ID_B, null), row(ID_C, null)], {
      ...BY_ESTIMATE,
      limit: 2,
    });
    // The page ends on the first issue without an estimate; the cursor says so with a null key.
    const cursor = first.page.pageInfo.endCursor ?? '';
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))).toMatchObject({
      k: null,
      i: ID_B,
    });
    const next = await list([row(ID_C, null)], { ...BY_ESTIMATE, cursor });
    expect(next.select.text).toMatch(
      /"issues"\."estimate" IS NULL AND "issues"\."id" > \$\d+::uuid/i,
    );
    expect(next.select.text).not.toMatch(/"issues"\."estimate" </);
    expect(next.select.params).toContain(ID_B);
  });

  it('continues past a page that ends on equal estimates by id, then onward to the nulls', async () => {
    const first = await list([row(ID_A, 3), row(ID_B, 3), row(ID_C, 3)], {
      ...BY_ESTIMATE,
      limit: 1,
    });
    const cursor = first.page.pageInfo.endCursor ?? '';
    const next = await list([], { ...BY_ESTIMATE, limit: 1, cursor });
    expect(next.select.text).toMatch(
      /"issues"\."estimate" = \$\d+::double precision AND "issues"\."id" > \$\d+::uuid/i,
    );
    expect(next.select.params).toContain(3);
    expect(next.select.params).toContain(ID_A);
  });

  it('ends with no cursor when a page is empty', async () => {
    const { page } = await list([], BY_ESTIMATE);
    expect(page.pageInfo).toEqual({ hasNextPage: false, endCursor: null });
  });

  it('refuses a cursor from another ordering or direction, and one that is not a number key', async () => {
    const other = await list([row(ID_A, 1), row(ID_B, 2)], {
      orderBy: { field: 'priority', direction: 'desc' },
      limit: 1,
    });
    const priorityCursor = other.page.pageInfo.endCursor ?? '';
    const forged = (key: unknown) =>
      Buffer.from(JSON.stringify({ f: 'estimate', d: 'desc', k: key, i: ID_A })).toString(
        'base64url',
      );
    for (const [input, cursor] of [
      [BY_ESTIMATE, priorityCursor],
      [{ orderBy: { field: 'estimate', direction: 'asc' } }, forged(1)],
      [BY_ESTIMATE, forged('3')],
    ] as const) {
      const failure = await list([], { ...input, cursor }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SurfaceError);
      expect(failure).toMatchObject({ code: 'INVALID_INPUT' });
    }
  });

  it('names estimate among the fields an unknown sort field may use', async () => {
    const failure = await list([], { orderBy: { field: 'nope' } }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'INVALID_INPUT' });
    expect((failure as Error).message).toContain('estimate');
  });
});
