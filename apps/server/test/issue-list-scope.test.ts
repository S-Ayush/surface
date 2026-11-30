// PLAN-021 S3 (SPEC-021 AC-38, AC-42's output part, E49; §5.4 item 7, §5.3 item 14): `scope` is a
// second filter of `issue.list` and `issue.count`, ANDed after `filter` and next to visibility and
// an API key's teams, never instead. The SQL is checked as Drizzle builds it on a recording
// connection; Postgres runs it in `issue-scope-leak.int.test.ts`. NOT RUN (the M2 test pause).
import type { Actor, Filter } from '@surface/domain';
import { issueCount, issueList } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { queryHelpers, type HandlerContext } from '../src/executor/context.js';
import { SurfaceError } from '../src/executor/errors.js';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import { countHandler, listHandler } from '../src/handlers/issues/list.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const NOW = new Date('2026-11-30T12:00:00.000Z');
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const PRIVATE_TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e2';
const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`, `team:${TEAM}`],
  publicTeams: [],
  memberOf: [TEAM],
};
const keyActor = (teamIds: string[]): Actor => ({
  ...MEMBER,
  kind: 'api',
  apiKey: { id: 'k1', permissions: ['read'], teamIds, allowDestructive: false },
});

const ISSUE_ROW: Record<string, unknown> = {
  id: ISSUE,
  team_id: TEAM,
  number: 7,
  title: 'Login page flickers',
  status_id: STATUS,
  priority: 2,
  assignee_id: null,
  label_ids: [],
  estimate: 3,
  due_date: null,
  sort_order: 'a0',
  creator_id: ADA,
  started_at: '2026-11-02T00:00:00.000Z',
  completed_at: null,
  canceled_at: null,
  archived_at: null,
  deleted_at: null,
  deleted_by_id: null,
  sync_groups: [`team:${TEAM}`],
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-03T00:00:00.000Z',
};

function database() {
  const tables: Record<string, Record<string, unknown>[]> = {
    issues: [ISSUE_ROW],
    teams: [{ id: TEAM, key: 'ENG' }],
    workflow_statuses: [{ id: STATUS, name: 'In progress', category: 'started' }],
    users: [{ id: ADA, name: 'Ada Lovelace' }],
    labels: [],
  };
  return recordingDb((text) => {
    const match = /^select (.+?) from "(\w+)"/.exec(text);
    if (match?.[1] === undefined || match[2] === undefined) return [];
    if (/^count\(/.test(match[1])) return [[1]];
    const columns = match[1].split(', ').map((c) => c.replace(/^.*"(\w+)"$/, '$1'));
    return (tables[match[2]] ?? []).map((row) => columns.map((name) => row[name] ?? null));
  });
}

const noClient = {
  query: () => Promise.reject(new Error('no reference lookups here')),
} as unknown as Queryable;

function contextFor(actor: Actor, db: ReturnType<typeof database>['db']): HandlerContext {
  const ctx: Pick<HandlerContext, 'actor' | 'refs' | 'tx' | 'query' | 'publicUrl' | 'now'> = {
    actor,
    refs: {},
    tx: db,
    query: queryHelpers(db, noClient, actor, NOW),
    publicUrl: 'https://surface.test',
    now: () => NOW,
  };
  return ctx as HandlerContext;
}

const selectFromIssues = (statements: readonly Statement[]): Statement => {
  const statement = statements.find((s) => /^select .* from "issues"/.test(s.text));
  if (statement === undefined) throw new Error('no select from issues');
  return statement;
};

async function listAs(actor: Actor, input: Record<string, unknown> = {}) {
  const { db, statements } = database();
  const output = await listHandler.run(contextFor(actor, db), issueList.input.parse(input));
  return { output, select: selectFromIssues(statements) };
}

const priority = (value: number): Filter => ({ field: 'priority', op: 'eq', value });
const team = (value: string): Filter => ({ field: 'team', op: 'eq', value });

function nested(levels: number, leaf: Filter): Filter {
  let node = leaf;
  for (let i = 0; i < levels; i++) node = i % 2 === 0 ? { and: [node] } : { or: [node] };
  return node;
}

describe('issue.list scope', () => {
  it('ANDs scope after filter, after the actor’s sync groups, in one where', async () => {
    const { select } = await listAs(MEMBER, { filter: priority(1), scope: priority(3) });
    const groups = select.params.findIndex((p) => Array.isArray(p) && p.includes(`team:${TEAM}`));
    const filter = select.params.indexOf(1);
    const scope = select.params.indexOf(3);
    expect(groups).toBeGreaterThanOrEqual(0);
    // Parameters appear in the order of the SQL: visibility, then filter, then scope.
    expect(groups).toBeLessThan(filter);
    expect(filter).toBeLessThan(scope);
    expect(select.text).toContain('"issues"."sync_groups" && $');
    expect(select.text.indexOf('"issues"."sync_groups" && $')).toBeLessThan(
      select.text.indexOf('"issues"."priority"'),
    );
  });

  it('keeps visibility when scope names a private team in an or, and never lifts it', async () => {
    const scope: Filter = { or: [priority(1), team(PRIVATE_TEAM)] };
    const { select } = await listAs(MEMBER, { scope });
    expect(select.text).toContain('"issues"."sync_groups" && $');
    expect(select.text.indexOf('"issues"."sync_groups" && $')).toBeLessThan(
      select.text.indexOf(' or '),
    );
    expect(select.params).toContain(PRIVATE_TEAM);
    // The same visibility parameters as a list without scope.
    const plain = await listAs(MEMBER);
    const groupsOf = (s: Statement) => s.params.find((p) => Array.isArray(p));
    expect(groupsOf(select)).toEqual(groupsOf(plain.select));
  });

  it('keeps an API key’s teams beside scope', async () => {
    const actor = narrowToKeyTeams(keyActor([TEAM]));
    const { select } = await listAs(actor, { scope: team(PRIVATE_TEAM) });
    expect(select.text).toMatch(/"issues"\."team_id" in \(\$\d+\)/);
    expect(select.params).toContain(TEAM);
  });

  it('keeps a key with no team limited to none, whatever scope says', async () => {
    const actor = narrowToKeyTeams(keyActor([]));
    const { select } = await listAs(actor, { scope: { or: [priority(1), team(TEAM)] } });
    expect(select.text).toMatch(/"issues"\."team_id" in \(/);
  });

  it('reads a filter at exactly 8 levels or 200 nodes together with a scope (E49)', async () => {
    for (const filter of [
      nested(8, priority(1)),
      { and: Array.from({ length: 199 }, () => priority(1)) } satisfies Filter,
    ]) {
      const input = { filter, scope: nested(8, priority(2)) };
      expect(issueList.input.safeParse(input).success).toBe(true);
      const { output } = await listAs(MEMBER, input);
      expect(output.nodes).toHaveLength(1);
    }
  });

  it('refuses a scope over the limits on its own, with the same limits as filter', () => {
    const tooDeep = nested(9, priority(1));
    const tooMany: Filter = { and: Array.from({ length: 200 }, () => priority(1)) };
    for (const operation of [issueList, issueCount]) {
      for (const bad of [tooDeep, tooMany]) {
        const asScope = operation.input.safeParse({ scope: bad });
        const asFilter = operation.input.safeParse({ filter: bad });
        expect(asScope.success).toBe(false);
        expect(asFilter.success).toBe(false);
        if (!asScope.success && !asFilter.success) {
          expect(asScope.error.issues.map((i) => i.message)).toEqual(
            asFilter.error.issues.map((i) => i.message),
          );
          expect(asScope.error.issues[0]?.path[0]).toBe('scope');
        }
      }
      // A valid filter does not excuse a scope over the limit, nor the other way round.
      const ok = nested(8, priority(1));
      expect(operation.input.safeParse({ filter: ok, scope: tooDeep }).success).toBe(false);
      expect(operation.input.safeParse({ filter: tooDeep, scope: ok }).success).toBe(false);
    }
  });

  it('reports a problem in scope at a path starting at scope, and a filter problem first', async () => {
    const bad: Filter = { field: 'nope', op: 'eq', value: 1 };
    const failure = async (input: Record<string, unknown>) => {
      try {
        await listAs(MEMBER, input);
      } catch (error) {
        if (error instanceof SurfaceError) return error;
        throw error;
      }
      throw new Error('expected a refusal');
    };
    const onScope = await failure({ scope: bad });
    expect(onScope.code).toBe('INVALID_INPUT');
    expect(JSON.stringify(onScope.details)).toContain('"scope"');
    const both = await failure({ filter: bad, scope: { field: 'other', op: 'eq', value: 1 } });
    expect(JSON.stringify(both.details)).toContain('"filter"');
    expect(JSON.stringify(both.details)).not.toContain('"scope"');
  });

  it('counts with scope in the same where as a list', async () => {
    const { db, statements } = database();
    const input = issueCount.input.parse({ scope: priority(3), filter: priority(1) });
    const result = await countHandler.run(contextFor(MEMBER, db), input);
    expect(result).toEqual({ count: 1 });
    const select = statements.find((s) => /count\(\*\)/.test(s.text));
    expect(select?.text).toContain('"issues"."sync_groups" && $');
    expect(select?.params).toContain(3);
  });

  it('answers each summary with sortOrder, teamId, creator, startedAt and canceledAt', async () => {
    const { output } = await listAs(MEMBER);
    expect(output.nodes[0]).toMatchObject({
      identifier: 'ENG-7',
      sortOrder: 'a0',
      teamId: TEAM,
      creator: { id: ADA, name: 'Ada Lovelace' },
      startedAt: '2026-11-02T00:00:00.000Z',
      canceledAt: null,
    });
    expect(issueList.output.safeParse(output).success).toBe(true);
  });

  it('reads the creator’s name whether or not the user is deactivated', async () => {
    const { db, statements } = database();
    await listHandler.run(contextFor(MEMBER, db), issueList.input.parse({}));
    const users = statements.find((s) => /from "users"/.test(s.text));
    // A deactivated user keeps their row and name (SPEC-005): nothing filters on it here.
    expect(users?.text).not.toMatch(/active|deactivated/i);
  });
});
