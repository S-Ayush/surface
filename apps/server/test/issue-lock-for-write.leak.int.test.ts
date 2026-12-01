// PLAN-022 S9a leak test (SPEC-022 §5, AC-14's pattern; permissions.md §5; CLAUDE.md rule 4; not
// held, plans README §6; Postgres; not run in M2's test pause). On the real SQL, for a member of a
// private team, a non-member and an API key outside the issue's `teamIds`: `lockIssuesForWrite`
// leaves out a missing id and an invisible id alike, and `lockIssueForWrite` answers both with the
// same NOT_FOUND text. Rows come back in ascending id. A member of SEC gets the row, so the answers
// come from visibility, not from a broken helper.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import type { Actor } from '@surface/domain';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import { lockIssueForWrite, lockIssuesForWrite } from '../src/issues/lifecycle.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: ReturnType<typeof testExecutor>['executor'];

const ana = randomUUID(); // a Member of ENG only
const sam = randomUUID(); // the only member of private SEC
let anaActor: Actor;
let samActor: Actor;
/** Sam through an API key limited to ENG: SEC is outside the key's teams. */
let samEngKeyActor: Actor;
/** Sam through an API key with no teams at all: it sees nothing. */
let samNoTeamsKeyActor: Actor;

const engIssues = [uuidv7(), uuidv7(), uuidv7()];
const secIssue = uuidv7();

async function transaction(write: (repo: Repo) => Promise<unknown>): Promise<void> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    await write(repo);
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function ok(operation: string, input: object, actor: Actor): Promise<void> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
}

/** Runs `run` in a transaction on its own connection, as a handler would, and rolls it back. */
async function inTransaction<T>(run: (tx: NodePgDatabase) => Promise<T>): Promise<T> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    return await run(drizzle({ client, casing: 'snake_case' }));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

beforeAll(async () => {
  h = await executorHarness();
  const publicTeams = [h.teams.eng];
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [sam, 'sam'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role: 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, ana],
      [h.teams.sec, sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
  });
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  const sammy = { id: sam, memberships: [{ teamId: h.teams.sec, private: true }], publicTeams };
  samEngKeyActor = actorFor(sammy, {
    kind: 'api',
    apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
  });
  samNoTeamsKeyActor = actorFor(sammy, {
    kind: 'api',
    apiKey: { id: 'key-2', permissions: null, teamIds: [], allowDestructive: false },
  });
  executor = testExecutor(h.pool).executor;
  for (const id of engIssues) {
    await ok('issue.create', { id, team: 'ENG', title: `Issue ${id.slice(-4)}` }, anaActor);
  }
  await ok(
    'issue.create',
    { id: secIssue, team: 'SEC', title: 'Rotate the leaked token' },
    samActor,
  );
});

afterAll(async () => {
  await h.close();
});

const lockIds = (actor: Actor, ids: readonly string[]) =>
  inTransaction(async (tx) => (await lockIssuesForWrite(tx, ids, { actor })).map((r) => r.id));

describe('lockIssuesForWrite on real SQL', () => {
  it('returns the rows in ascending id, whatever order the ids come in', async () => {
    const shuffled = [engIssues[2], engIssues[0], engIssues[1]].filter((id) => id !== undefined);
    expect(await lockIds(anaActor, shuffled)).toEqual([...engIssues].sort());
  });

  it('gives a SEC member the SEC row, so the answers below come from visibility', async () => {
    expect(await lockIds(samActor, [secIssue])).toEqual([secIssue]);
  });

  it('leaves an invisible issue out exactly as it leaves a missing id out, for a non-member', async () => {
    const mine = engIssues[0] ?? '';
    const invisible = await lockIds(anaActor, [mine, secIssue]);
    const missing = await lockIds(anaActor, [mine, uuidv7()]);
    expect(invisible).toEqual([mine]);
    expect(invisible).toEqual(missing);
  });

  it('leaves a SEC issue out for an API key outside its team, though the key’s owner is a member', async () => {
    expect(await lockIds(samEngKeyActor, [secIssue])).toEqual([]);
    expect(await lockIds(samEngKeyActor, [uuidv7()])).toEqual([]);
    // A key with no teams sees nothing, not every team (`[]` is not `null`).
    expect(await lockIds(samNoTeamsKeyActor, [engIssues[0] ?? '', secIssue])).toEqual([]);
  });

  it('gives the single helper the same NOT_FOUND text for a missing and an invisible issue', async () => {
    const message = async (actor: Actor, id: string) =>
      inTransaction(async (tx) => {
        try {
          await lockIssueForWrite(tx, id, { actor }, 'edit');
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
        return 'locked';
      });
    for (const actor of [anaActor, samEngKeyActor, samNoTeamsKeyActor]) {
      const invisible = await message(actor, secIssue);
      const missing = await message(actor, uuidv7());
      // The ref is the one as given, so only the id differs: compare with it replaced.
      expect(invisible.replace(secIssue, '<id>')).toBe(missing.replace(/[0-9a-f-]{36}/, '<id>'));
      expect(invisible).toContain('not found');
    }
  });

  it('holds for any mix of visible, invisible and missing ids', async () => {
    const pool = [...engIssues, secIssue];
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(pool, { minLength: 1 }),
        fc.integer({ min: 0, max: 3 }),
        async (chosen, unknownCount) => {
          const unknown = Array.from({ length: unknownCount }, () => uuidv7());
          const ids = [...chosen, ...unknown];
          const expectedForAna = [...chosen.filter((id) => id !== secIssue)].sort();
          expect(await lockIds(anaActor, ids)).toEqual(expectedForAna);
          expect(await lockIds(samEngKeyActor, ids)).toEqual(expectedForAna);
          expect(await lockIds(samNoTeamsKeyActor, ids)).toEqual([]);
        },
      ),
      propertyParameters({ seed: 20261201, numRuns: 40 }, { full: true }),
    );
  });
});
