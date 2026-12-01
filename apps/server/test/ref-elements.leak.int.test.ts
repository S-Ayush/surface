// PLAN-022 S4 leak test (SPEC-022 §6.2 item 2, AC-13; permissions.md §5; CLAUDE.md rule 4; not
// held, plans README §6; Postgres; WRITTEN, NOT RUN in M2's test pause). On the real SQL, the
// grouped lookup of `refs/elements.ts` must give each element exactly what one lookup per
// reference gives, and a hidden or out-of-key row must look like a missing one: same code, same
// message apart from the text the caller sent, same path, same number of queries. Members and
// non-members of the private team SEC, a key limited to ENG, a key with no teams, a mixed-case
// name, an ambiguous name and the same name in two teams are all covered by `cases` below.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import {
  eachOrSkip,
  elementFail,
  IssueRef,
  LabelRef,
  scopedTo,
  StatusRef,
  UserRef,
  type Actor,
} from '@surface/domain';
import { defineOperation } from '@surface/operations';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import { resolveElementRefs, type ElementResult } from '../src/executor/refs/resolve.js';
import { lookup } from '../src/executor/refs/sources.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

const bulk = defineOperation({
  name: 'debug.bulk',
  kind: 'query',
  domain: 'debug',
  summary: 'Resolve element references',
  description: 'Test fixture for element references.',
  keywords: ['refs', 'elements'],
  input: z.object({
    updates: z.array(
      z.object({
        issue: eachOrSkip(IssueRef),
        status: elementFail(scopedTo(StatusRef, 'issue')).optional(),
        assignee: elementFail(UserRef).optional(),
        addLabels: z.array(elementFail(scopedTo(LabelRef, 'issue'))).optional(),
      }),
    ),
  }),
  output: z.object({}),
  permission: () => true,
  destructive: false,
  examples: [],
  internal: true,
});

let h: ExecutorHarness;
const ana = randomUUID(); // Member of ENG only
const sam = randomUUID(); // the only member of private SEC
let actors: Record<string, Actor>;
const engIssue = uuidv7();
const secIssue = uuidv7();
const SEC_STATUS = 'Todo';

beforeAll(async () => {
  h = await executorHarness();
  const publicTeams = [h.teams.eng];
  const executor = testExecutor(h.pool).executor;
  const anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  const samActor = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  const sammy = { id: sam, memberships: [{ teamId: h.teams.sec, private: true }], publicTeams };
  actors = {
    member: samActor,
    nonMember: anaActor,
    keyEng: actorFor(sammy, {
      kind: 'api',
      apiKey: { id: 'k1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
    }),
    keyNoTeams: actorFor(sammy, {
      kind: 'api',
      apiKey: { id: 'k2', permissions: null, teamIds: [], allowDestructive: false },
    }),
  };
  for (const [id, team, who] of [
    [engIssue, 'ENG', anaActor],
    [secIssue, 'SEC', samActor],
  ] as const) {
    const result = await executor.execute('issue.create', { id, team, title: 'Leak check' }, who);
    if (!result.ok) throw new Error(result.error.message);
  }
});

afterAll(async () => {
  await h.close();
});

/** Counts the queries that go through it. */
function counted(db: { query: (...args: never[]) => Promise<unknown> }) {
  let n = 0;
  const wrapped = {
    query: (...args: never[]) => {
      n += 1;
      return db.query(...args);
    },
  };
  return { db: wrapped as never, count: () => n };
}

async function grouped(who: Actor, updates: object[]) {
  const client = await h.pool.connect();
  try {
    const c = counted(client);
    const refs = await resolveElementRefs(bulk, { updates }, narrowToKeyTeams(who), c.db);
    return { list: refs['updates'] ?? [], queries: c.count() };
  } finally {
    client.release();
  }
}

const shape = (r: ElementResult | undefined, sent: string) =>
  r === undefined || r.ok
    ? 'ok'
    : JSON.stringify({ ...r.error, message: r.error.message.replace(`"${sent}"`, '"X"') });

describe('element references on real SQL', () => {
  const names = ['Todo', 'todo', 'TODO', 'Nope', 'Bug', 'ada', 'me'];

  it('answers a hidden or out-of-key issue exactly like a missing one, with the same queries, for every kind of caller', async () => {
    for (const [name, who] of Object.entries(actors)) {
      const hidden = await grouped(who, [
        { issue: 'SEC-1', status: SEC_STATUS, addLabels: ['Bug'] },
      ]);
      const missing = await grouped(who, [
        { issue: 'SEC-999', status: SEC_STATUS, addLabels: ['Bug'] },
      ]);
      if (name === 'member') {
        expect(
          hidden.list[0]?.ok,
          'a SEC member sees SEC-1, so the others come from visibility',
        ).toBe(true);
        continue;
      }
      expect(shape(hidden.list[0], 'SEC-1'), name).toBe(shape(missing.list[0], 'SEC-999'));
      expect(hidden.queries, name).toBe(missing.queries);
    }
  });

  it('gives each element what one lookup per reference gives (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.keys(actors)),
        fc.constantFrom('ENG-1', 'SEC-1', 'ENG-99'),
        fc.constantFrom(...names),
        fc.constantFrom(...names),
        async (who, issue, status, assignee) => {
          const viewer = narrowToKeyTeams(actors[who] as Actor);
          const { list, queries } = await grouped(actors[who] as Actor, [
            { issue, status, assignee },
          ]);
          expect(queries).toBeLessThanOrEqual(9);
          const client = await h.pool.connect();
          try {
            // The same exact comparison as the unit property: plan order (issue, status,
            // assignee), whole rows on success, and code, message and path on failure.
            const rows: Record<string, unknown> = {};
            let expected: { code: string; message: string; path: unknown } | undefined;
            try {
              const scope = await lookup('IssueRef', issue, {
                db: client,
                actor: viewer,
                path: ['issue'],
                allowInactive: false,
              });
              rows['issue'] = scope;
              const team = { id: scope['teamId'] as string, key: scope['teamKey'] as string };
              rows['status'] = await lookup('StatusRef', status, {
                db: client,
                actor: viewer,
                path: ['status'],
                scopeTeam: team,
                allowInactive: false,
              });
              rows['assignee'] = await lookup('UserRef', assignee, {
                db: client,
                actor: viewer,
                path: ['assignee'],
                allowInactive: false,
              });
            } catch (error) {
              const e = error as {
                code: string;
                message: string;
                details?: { issues?: { path: unknown }[] };
              };
              expected = { code: e.code, message: e.message, path: e.details?.issues?.[0]?.path };
            }
            const got = list[0];
            if (expected === undefined) {
              expect(got?.ok).toBe(true);
              expect(got?.ok ? got.refs : undefined).toEqual(rows);
            } else {
              expect(got?.ok === false ? got.error : undefined).toMatchObject({
                code: expected.code,
                message: expected.message,
                path: expected.path ?? [],
              });
            }
          } finally {
            client.release();
          }
        },
      ),
      propertyParameters({ seed: 20261204, numRuns: 60 }, { full: true }),
    );
  });
});
