// SPEC-040 AC-16 (PLAN-040 S4): `issue.lookup` leaves out invisible, deleted and unknown ids the
// same way. The SQL is checked as Drizzle builds it on a recording connection; Postgres runs it in
// `notification-leak.int.test.ts`.
import { bindPredicates, type Actor } from '@surface/domain';
import { issueLookup } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { queryHelpers, type HandlerContext } from '../src/executor/context.js';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import lookup from '../src/handlers/issues/lookup.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const OTHER_TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e2';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const HIDDEN = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const UNKNOWN = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';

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

async function lookUp(actor: Actor, issues: string[]) {
  // The database answers no row: the id is unknown, invisible or deleted alike.
  const { db, statements } = recordingDb();
  const ctx: Pick<HandlerContext, 'actor' | 'tx' | 'query' | 'publicUrl'> = {
    actor,
    tx: db,
    query: queryHelpers(db, noClient, actor, NOW),
    publicUrl: 'https://surface.test',
  };
  const output = await lookup.run(ctx as HandlerContext, issueLookup.input.parse({ issues }));
  return { output, statements };
}

const only = (statements: readonly Statement[]): Statement => {
  const [statement, ...rest] = statements;
  if (statement === undefined || rest.length > 0) throw new Error('expected one statement');
  return statement;
};

describe('issue.lookup', () => {
  it('answers an id it has no row for with nothing, and no error', async () => {
    const hidden = await lookUp(MEMBER, [HIDDEN]);
    const unknown = await lookUp(MEMBER, [UNKNOWN]);
    expect(hidden.output).toEqual({ issues: [] });
    expect(unknown.output).toEqual(hidden.output);
  });

  it('filters visibility and deletion in one SQL statement, archived issues included', async () => {
    const { statements } = await lookUp(MEMBER, [HIDDEN, UNKNOWN]);
    const { text, params } = only(statements);
    expect(text).toContain('"issues"."sync_groups" && $');
    expect(text).toContain('"issues"."deleted_at" is null');
    expect(text).not.toContain('"archived_at" is null');
    expect(JSON.stringify(params)).toContain(`team:${TEAM}`);
    expect(JSON.stringify(params)).not.toContain(OTHER_TEAM);
  });

  it('narrows an API key to its teams in SQL', async () => {
    const actor = narrowToKeyTeams({
      ...MEMBER,
      kind: 'api',
      apiKey: { id: 'k1', permissions: ['read'], teamIds: [TEAM], allowDestructive: false },
    });
    const { text } = only((await lookUp(actor, [HIDDEN])).statements);
    expect(text).toMatch(/"issues"\."team_id" in \(\$\d+\)/);
    expect(issueLookup.permission(bindPredicates(actor).p, {}, { issues: [HIDDEN] })).toBe(true);
  });

  it('takes 1 to 100 ids', () => {
    expect(issueLookup.input.safeParse({ issues: [] }).success).toBe(false);
    expect(issueLookup.input.safeParse({ issues: Array(101).fill(HIDDEN) }).success).toBe(false);
    expect(issueLookup.input.safeParse({ issues: ['ENG-42'] }).success).toBe(false);
  });
});
