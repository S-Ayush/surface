// PLAN-020 S9 leak test (SPEC-020 AC-14, §4.3 items 2-3, §5; permissions.md §5; CLAUDE.md rule 4;
// not held, plans README §6; Postgres). `issue.update` `position.after` / `before` naming a private
// team's issue, for a non-member and for an API key outside the team, gives the answer, the stored
// key, the sync log and the log lines of an unknown id; nothing about the invisible issue is
// written or logged; and the key for "after A" is the same whether or not an invisible issue lies
// between A and its visible successor. A SEC member and a key that does see SEC get real
// placements, so the answers come from visibility, not from a broken operation.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import { keyBetween, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

const JITTER = 'jjjj';
let h: ExecutorHarness;
let executor: ReturnType<typeof testExecutor>['executor'];
let logs: ReturnType<typeof testExecutor>['logs'];

const ana = randomUUID(); // a Member of ENG only
const sam = randomUUID(); // the only member of private SEC
let anaActor: Actor;
let samActor: Actor;
/** Sam through an API key limited to ENG: SEC is outside the key's teams. */
let samEngKeyActor: Actor;

const secTitle = 'Rotate the leaked token';
const issues = {
  first: uuidv7(),
  second: uuidv7(),
  third: uuidv7(),
  moved: uuidv7(),
  sec: uuidv7(),
};

/** One committed transaction through the repo, as the executor runs it (seeding only). */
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

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result;
}

async function keyOf(id: string): Promise<string> {
  const { rows } = await h.pool.query<{ k: string }>(
    'SELECT sort_order AS k FROM issues WHERE id = $1',
    [id],
  );
  return rows[0]?.k ?? '';
}

async function syncHead(): Promise<number> {
  const { rows } = await h.pool.query<{ last: string }>(
    'SELECT last_sync_id AS last FROM sync_state',
  );
  return Number(rows[0]?.last);
}

/** Puts `moved` back below every other issue, so each case starts from the same place. */
async function reset(): Promise<void> {
  await ok('issue.update', { issue: issues.moved, position: { after: issues.third } }, anaActor);
}

beforeAll(async () => {
  h = await executorHarness();
  const publicTeams = [h.teams.eng];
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
  samEngKeyActor = actorFor(
    { id: sam, memberships: [{ teamId: h.teams.sec, private: true }], publicTeams },
    {
      kind: 'api',
      apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
    },
  );
  const made = testExecutor(h.pool, { orderJitter: () => JITTER });
  executor = made.executor;
  logs = made.logs;
  // Users first (the ids above are only actors), as `issue-leak.int.test.ts` seeds them.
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
  // New issues go first, so create them in reverse: first < second < third < moved.
  for (const [id, title] of [
    [issues.moved, 'Moved'],
    [issues.third, 'Third'],
    [issues.second, 'Second'],
    [issues.first, 'First'],
  ] as const) {
    await ok('issue.create', { id, team: 'ENG', title }, anaActor);
  }
  await ok('issue.create', { id: issues.sec, team: 'SEC', title: secTitle }, samActor);
});

afterAll(async () => {
  await h.close();
});

describe('position naming an invisible issue (AC-14, E6)', () => {
  it('answers a non-member like an unknown id: same output, stored key, sync log and log lines', async () => {
    const outcomes: unknown[] = [];
    for (const neighbour of [issues.sec, uuidv7()]) {
      await reset();
      const before = await syncHead();
      logs.lines.length = 0;
      const output = await ok(
        'issue.update',
        { issue: issues.moved, position: { before: issues.first, after: neighbour } },
        anaActor,
      );
      const { rows: log } = await h.pool.query(
        'SELECT model, action FROM sync_log WHERE sync_id > $1 ORDER BY sync_id',
        [before],
      );
      outcomes.push({
        output,
        key: await keyOf(issues.moved),
        log,
        lines: logs.lines.map((l) => JSON.stringify({ ...l, time: 0, reqId: 0 })),
      });
    }
    expect(outcomes[0]).toEqual(outcomes[1]);
    // Nothing about the invisible issue in the answer, the log or the stored text.
    const text = JSON.stringify(outcomes[0]);
    for (const secret of [issues.sec, secTitle, h.teams.sec]) expect(text).not.toContain(secret);
  });

  it('answers an API key outside the team like an unknown id, though its owner can see the team', async () => {
    const outcomes: unknown[] = [];
    for (const neighbour of [issues.sec, uuidv7()]) {
      await reset();
      const output = await ok(
        'issue.update',
        { issue: issues.moved, position: { before: issues.first, after: neighbour } },
        samEngKeyActor,
      );
      outcomes.push({ output, key: await keyOf(issues.moved) });
    }
    expect(outcomes[0]).toEqual(outcomes[1]);
  });

  it('uses a SEC issue as a neighbour for a SEC member, so the answers above come from visibility', async () => {
    await ok('issue.update', { issue: issues.sec, position: { after: issues.first } }, samActor);
    const key = await keyOf(issues.sec);
    expect(key > (await keyOf(issues.first))).toBe(true);
    expect(key < (await keyOf(issues.second))).toBe(true);
  });

  it('gives "after A" the same key whether or not an invisible issue lies between A and its visible successor', async () => {
    // SEC's issue now lies between `first` and `second` in the global order. For Ana the visible
    // successor of `first` is `second`, so the key must be the one computed without SEC's issue.
    await reset();
    await ok('issue.update', { issue: issues.moved, position: { after: issues.first } }, anaActor);
    const withSecret = await keyOf(issues.moved);
    expect(withSecret).toBe(
      keyBetween(await keyOf(issues.first), await keyOf(issues.second), JITTER),
    );
  });

  it('holds for any neighbour mix, an invisible one standing in for an unknown one', async () => {
    const ids = [issues.first, issues.second, issues.third];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ids),
        fc.constantFrom('after', 'before'),
        async (kept, side) => {
          const run = async (stranger: string) => {
            await reset();
            const position =
              side === 'after'
                ? { after: kept, before: stranger }
                : { before: kept, after: stranger };
            await ok('issue.update', { issue: issues.moved, position }, anaActor);
            return keyOf(issues.moved);
          };
          expect(await run(issues.sec)).toBe(await run(uuidv7()));
        },
      ),
      propertyParameters({ seed: 20261201, numRuns: 30 }, { full: true }),
    );
  });
});
