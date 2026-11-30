// PLAN-021 S3 (SPEC-021 §5.4 item 3, §5.3 item 14): `issue.groupBy {by: 'team'}` keys on the team
// id and names the team from a subquery that applies the actor's groups, over rows already limited
// to the actor's groups and a key's teams, at most `ISSUE_GROUP_LIMIT` groups. The SQL is checked
// on a recording connection; Postgres runs it in `issue-scope-leak.int.test.ts`. NOT RUN.
//
// SQL expectations checked by reading Drizzle 0.45.4 (`pg-core/dialect.js`, `sql/expressions/
// conditions.js`) and `list-model.ts`: ` where `, ` group by `, ` limit ` and ` and ` are lower case;
// `buildSelection` drops the table only for a column that is a top-level chunk of a `sql` field, and
// here the grouping's `key` and `label` are nested `sql` values, so the column stays qualified
// (`"issues"."team_id"::text`); `inArray(col, [])` is `false`; `arrayOverlaps` binds a text[] literal like `{"workspace","user:…"}`.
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

function whereIndex(text: string): number {
  const index = text.indexOf(' where ');
  expect(index, text).toBeGreaterThan(-1);
  return index;
}

async function groupAs(actor: Actor, answer: unknown[][] = [], input: object = {}) {
  const { db, statements } = recordingDb(() => answer);
  const ctx: Pick<HandlerContext, 'actor' | 'refs' | 'tx' | 'query'> = {
    actor,
    refs: {},
    tx: db,
    query: queryHelpers(db, noClient, actor, NOW),
  };
  const output = await groupByHandler.run(
    ctx as HandlerContext,
    issueGroupBy.input.parse({ by: 'team', ...input }),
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
    // The subquery's groups are a raw array (`sql.param`); the rows' visibility is a text[] literal.
    const raw = select.params.filter(Array.isArray);
    const literal = select.params.filter(
      (p): p is string => typeof p === 'string' && p.startsWith('{"'),
    );
    expect(raw).toHaveLength(1);
    expect(literal).toHaveLength(1);
    expect(JSON.stringify(raw[0])).toContain(`team:${ENG}`);
    expect(literal[0]).toContain(`team:${ENG}`);
    // The same list limits the rows and names the teams.
    expect(literal[0]).toBe(`{${(raw[0] as string[]).map((g) => `"${g}"`).join(',')}}`);
  });

  it('limits the rows by visibility before grouping and the group limit', async () => {
    const { select } = await groupAs(MEMBER);
    const where = whereIndex(select.text);
    const group = select.text.indexOf(' group by ');
    const limit = select.text.indexOf(' limit ');
    expect(group).toBeGreaterThan(-1);
    expect(limit).toBeGreaterThan(-1);
    expect(select.text.indexOf('"issues"."sync_groups" && $', where)).toBeGreaterThan(where);
    expect(where).toBeLessThan(group);
    expect(group).toBeLessThan(limit);
    expect(select.params).toContain(ISSUE_GROUP_LIMIT);
  });

  it('narrows an API key to its teams, a key with no team to none (false), and only null to every team', async () => {
    const one = await groupAs(narrowToKeyTeams(keyActor([ENG])));
    expect(one.select.text).toMatch(/"issues"\."team_id" in \(\$\d+\)/);
    expect(one.select.params).toContain(ENG);
    expect(one.select.params).not.toContain(OPS);
    // `inArray(col, [])` is `false`: `("issues"."sync_groups" && $1 and false)` is the first term
    // of the where's and(...), so no row is visible (PLAN-060 S1).
    const none = await groupAs(narrowToKeyTeams(keyActor([])));
    const noneWhere = none.select.text.slice(whereIndex(none.select.text));
    expect(noneWhere).toMatch(/^ where \(\("issues"\."sync_groups" && \$\d+ and false\) and /);
    expect(noneWhere).not.toMatch(/"issues"\."team_id" in \(/);
    const all = await groupAs(narrowToKeyTeams(keyActor(null)));
    expect(all.select.text).not.toMatch(/"issues"\."team_id" in \(/);
    expect(all.select.text.slice(whereIndex(all.select.text))).not.toContain('false');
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
  const scope = { field: 'team', op: 'eq', value: OPS };

  it('ignores scope sent to issue.groupBy: the same SQL, parameters and answer', async () => {
    const rows = [[ENG, 'Engineering', 4]];
    const plain = await groupAs(MEMBER, rows);
    const sent = await groupAs(MEMBER, rows, { scope });
    expect(sent.select.text).toBe(plain.select.text);
    expect(sent.select.params).toEqual(plain.select.params);
    expect(sent.output).toEqual(plain.output);
    expect(sent.select.params).not.toContain(OPS);
  });

  it('drops scope from issue.groupBy’s input, so it never reaches the handler', () => {
    expect(issueGroupBy.input.parse({ by: 'status', scope })).not.toHaveProperty('scope');
  });

  it('takes scope on issue.list and issue.count only', () => {
    expect(issueList.input.parse({ scope })).toHaveProperty('scope');
    expect(issueCount.input.parse({ scope })).toHaveProperty('scope');
  });
});
