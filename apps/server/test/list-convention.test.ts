// SPEC-003 §7.1: `cycle.list`, `project.list` and `relation.list` page like every list. The SQL is
// read as Drizzle builds it on a recording connection, so this needs no database.
import { systemActor, type Actor } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { queryHelpers } from '../src/executor/context.js';
import { cycleListModel } from '../src/handlers/cycles/list.js';
import { PROJECT_HANDLERS, projectListModel } from '../src/handlers/projects/index.js';
import { RELATION_HANDLERS } from '../src/handlers/relations/index.js';
import { recordingDb } from './support/scripted-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;
const TEAM = id(1);
const ADA = id(2);

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`, `team:${TEAM}`],
  publicTeams: [],
  memberOf: [TEAM],
};

const noClient = {
  query: () => Promise.reject(new Error('no reference lookups here')),
} as unknown as Queryable;

/** Every select of `table` answers `ids.length` rows holding only their id. */
function connection(table: string, ids: readonly string[], actor: Actor = MEMBER) {
  const { db, statements } = recordingDb((text) => {
    const match = new RegExp(`^select (.+?) from "${table}"`).exec(text);
    if (match?.[1] === undefined) return [];
    const columns = match[1].split(', ').map((c) => c.replace(/^.*"(\w+)"$/, '$1'));
    return ids.map((row) => columns.map((name) => (name === 'id' ? row : null)));
  });
  return { query: queryHelpers(db, noClient, actor, NOW), statements };
}

const run = (handlers: readonly { op: { name: string } }[], name: string) => {
  const found = handlers.find((h) => h.op.name === name) as unknown as {
    run: (ctx: unknown, input: unknown) => Promise<unknown>;
  };
  return found.run;
};

describe('paging on the three lists', () => {
  it.each(['cycles', 'projects'] as const)('pages %s with a limit and a cursor', async (table) => {
    const model = (table === 'cycles' ? cycleListModel : projectListModel) as typeof cycleListModel;
    const first = connection(table, [id(10), id(11), id(12)]);
    const page = await first.query.list(model, { limit: 2 });
    expect(page.nodes).toHaveLength(2);
    expect(page.pageInfo.hasNextPage).toBe(true);
    const cursor = page.pageInfo.endCursor;
    if (cursor === null) throw new Error('no cursor');
    const next = connection(table, [id(12)]);
    const last = await next.query.list(model, { limit: 2, cursor });
    expect(last.pageInfo.hasNextPage).toBe(false);
    expect(next.statements[0]?.params).toContain(id(11));
  });

  it('pages relation.list, and scopes it to the whole issue for the system actor', async () => {
    for (const actor of [MEMBER, systemActor()]) {
      const { query, statements } = connection('issue_relations', [], actor);
      await run(RELATION_HANDLERS, 'relation.list')(
        { actor, query, refs: { issue: { id: id(20) } } },
        { limit: 2 },
      );
      const text = statements[0]?.text ?? '';
      expect(text).toContain('from "issue_relations"');
      // A dropped visibility condition must not leave a dangling AND.
      expect(text).not.toMatch(/AND\s*\)/i);
    }
  });
});

describe('project.list filters', () => {
  const asked = async (input: Record<string, unknown>, refs: Record<string, unknown>) => {
    const { query, statements } = connection('projects', []);
    await run(PROJECT_HANDLERS, 'project.list')({ actor: MEMBER, query, refs }, input);
    return statements.find((s) => s.text.includes('from "projects"'));
  };

  it('asks for the team through the teams the actor can see', async () => {
    const statement = await asked({}, { team: { id: TEAM } });
    expect(statement?.text).toContain('project_teams');
    expect(statement?.text).toContain('t.sync_groups &&');
    expect(statement?.params).toContain(TEAM);
  });

  it('asks for a member through project_members', async () => {
    const statement = await asked({ filter: { field: 'member', op: 'in', value: [ADA] } }, {});
    expect(statement?.text).toContain('project_members');
    expect(statement?.params).toContain(ADA);
  });
});
