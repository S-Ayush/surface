// PLAN-021 S3 (SPEC-021 §5.4 item 3, §5.3 item 14): `issue.groupBy {by: 'team'}` keys on the team
// id and names the team from a subquery that applies the actor's groups, over rows already limited
// to the actor's groups and a key's teams, at most `ISSUE_GROUP_LIMIT` groups. The SQL is checked
// on a recording connection; Postgres runs it in `issue-scope-leak.int.test.ts`. NOT RUN.
import type { Actor } from '@surface/domain';
import { ISSUE_GROUP_LIMIT, issueCount, issueGroupBy, issueList } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { queryHelpers, type HandlerContext } from '../src/executor/context.js';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import { groupByHandler } from '../src/handlers/issues/list.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const ENG = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const OPS = '0192f0c1-7e5a-7b3c-9d4e-0000000000e2';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`, `team:${ENG}`],
  publicTeams: [],
  memberOf: [ENG],
};
const keyActor = (teamIds: string[] | null): Actor => ({
  ...MEMBER,
  kind: 'api',
  apiKey: { id: 'k1', permissions: ['read'], teamIds, allowDestructive: false },
});

const noClient = {
  query: () => Promise.reject(new Error('no reference lookups here')),
} as unknown as Queryable;

async function groupAs(actor: Actor, answer: unknown[][] = []) {
  const { db, statements } = recordingDb(() => answer);
  const ctx: Pick<HandlerContext, 'actor' | 'refs' | 'tx' | 'query'> = {
    actor,
    refs: {},
    tx: db,
    query: queryHelpers(db, noClient, actor, NOW),
  };
  const output = await groupByHandler.run(
    ctx as HandlerContext,
    issueGroupBy.input.parse({ by: 'team' }),
  );
  const select = statements.find((s: Statement) => /from "issues"/.test(s.text));
  if (select === undefined) throw new Error('no select from issues');
  return { output, select };
}

describe('issue.groupBy by team', () => {
  it('accepts team and names it in the by message', () => {
    expect(issueGroupBy.input.safeParse({ by: 'team' }).success).toBe(true);
    const bad = issueGroupBy.input.safeParse({ by: 'cycle' });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues[0]?.message).toBe(
        'Group by status, assignee, priority, label or team',
      );
    }
  });

  it('keys on the team id and names it from a subquery that applies the actor’s groups', async () => {
    const { select } = await groupAs(MEMBER);
    expect(select.text).toContain('"issues"."team_id"::text');
    expect(select.text).toMatch(
      /FROM teams t\s+WHERE t\.id = "issues"\."team_id" AND t\.sync_groups && \$\d+::text\[\]/,
    );
    // The groups parameter of the subquery is the actor's; the same list limits the rows.
    const lists = select.params.filter((p) => Array.isArray(p));
    expect(lists.length).toBeGreaterThanOrEqual(2);
    for (const list of lists) expect(list).toEqual(expect.arrayContaining([`team:${ENG}`]));
  });

  it('limits the rows by visibility before grouping and the group limit', async () => {
    const { select } = await groupAs(MEMBER);
    expect(select.text).toContain('"issues"."sync_groups" && $');
    expect(select.text.indexOf('"issues"."sync_groups" && $')).toBeLessThan(
      select.text.indexOf('group by'),
    );
    expect(select.text.indexOf('group by')).toBeLessThan(select.text.indexOf('limit'));
    expect(select.params).toContain(ISSUE_GROUP_LIMIT);
  });

  it('narrows an API key to its teams, a key with no team to none, and only null to every team', async () => {
    const one = await groupAs(narrowToKeyTeams(keyActor([ENG])));
    expect(one.select.text).toMatch(/"issues"\."team_id" in \(\$\d+\)/);
    expect(one.select.params).toContain(ENG);
    expect(one.select.params).not.toContain(OPS);
    const none = await groupAs(narrowToKeyTeams(keyActor([])));
    expect(none.select.text).toMatch(/"issues"\."team_id" in \(/);
    const all = await groupAs(narrowToKeyTeams(keyActor(null)));
    expect(all.select.text).not.toMatch(/"issues"\."team_id" in \(/);
  });

  it('answers key, name and count of each group', async () => {
    const { output } = await groupAs(MEMBER, [
      [ENG, 'Engineering', 4],
      [OPS, 'Operations', 1],
    ]);
    expect(output.groups).toEqual([
      { key: ENG, name: 'Engineering', count: 4 },
      { key: OPS, name: 'Operations', count: 1 },
    ]);
    expect(issueGroupBy.output.safeParse(output).success).toBe(true);
  });
});

describe('reads that do not take scope', () => {
  it('drops scope from issue.groupBy’s input, so it never reaches the handler', () => {
    const parsed = issueGroupBy.input.parse({
      by: 'status',
      scope: { field: 'team', op: 'eq', value: OPS },
    });
    expect(parsed).not.toHaveProperty('scope');
  });

  it('takes scope on issue.list and issue.count only', () => {
    const scope = { field: 'priority', op: 'eq', value: 1 };
    expect(issueList.input.parse({ scope })).toHaveProperty('scope');
    expect(issueCount.input.parse({ scope })).toHaveProperty('scope');
  });
});
