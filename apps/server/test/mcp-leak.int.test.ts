// PLAN-061 S1, SPEC-061 §5.2 item 5, AC-15 (the executor half): a replay of a change stored before
// the caller lost access shows nothing of its result. PLAN-061 S3 adds item 2: what
// `search_operations` answers does not depend on workspace data. S6 adds the checks through MCP.
import { randomUUID } from 'node:crypto';
import type { Actor, Role } from '@surface/domain';
import { ALL_OPERATIONS, createRegistry } from '@surface/operations';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PostHandlerCheck } from '../src/executor/execute.js';
import { createExecutor } from '../src/executor/execute.js';
import { ACCESS_CHANGED_HINT } from '../src/executor/idempotency-rules.js';
import { HANDLERS } from '../src/handlers/index.js';
import { searchOperations } from '../src/mcp/search.js';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { syncRepo } from '../src/sync/repo.js';
import { createTestDatabase, type TestDatabase } from './db.js';
import { actorFor, captureLogs } from './helpers.js';
import { seedFixture, type SeedFixture } from './seed.js';

let db: TestDatabase;
let seed: SeedFixture;
const secId = randomUUID();

beforeAll(async () => {
  db = await createTestDatabase();
  seed = await seedFixture(db);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    const workflow = teamWorkflow(secId);
    await repo.insert('Team', {
      id: secId,
      key: 'SEC',
      name: 'Security',
      private: true,
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    await seedTeamWorkflow(repo, workflow);
    await repo.insert('TeamMembership', {
      id: randomUUID(),
      teamId: secId,
      userId: seed.users.iris,
    });
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});
afterAll(async () => {
  await db.drop();
});

const executor = (checks: readonly PostHandlerCheck[] = []) =>
  createExecutor({
    checks,
    pool: db.pool,
    registry: createRegistry(ALL_OPERATIONS),
    handlers: HANDLERS,
    allowInternal: false,
    log: pino({ level: 'info' }, captureLogs().stream),
    backoff: () => 0,
    publicUrl: 'https://surface.example.com',
  });

// With the public teams, as a real session's actor has them (`SELECT_SESSION`).
const iris = (inSec: boolean, role: Role = 'member'): Actor => ({
  ...actorFor({
    id: seed.users.iris,
    role,
    memberships: inSec ? [{ teamId: secId, private: true }] : [],
  }),
  publicTeams: [seed.teams.eng],
});

const omitted = {
  ok: true,
  resultOmitted: { reason: 'access_changed', hint: ACCESS_CHANGED_HINT },
  replayed: true,
};

describe('a replayed change and private teams (SPEC-061 §4.7, permissions.md §5)', () => {
  const create = (who: Actor, fields?: string[]) =>
    executor().execute('issue.create', { team: 'SEC', title: 'Breach in billing' }, who, {
      clientMutationId: 'leak-1',
      ...(fields === undefined ? {} : { fields }),
    });

  it('replays the whole result while the caller is still in the team, without running again', async () => {
    const first = await create(iris(true));
    expect(first).toMatchObject({ ok: true, result: { title: 'Breach in billing' } });
    expect(await create(iris(true))).toMatchObject({
      ok: true,
      replayed: true,
      result: { title: 'Breach in billing' },
    });
    const { rows } = await db.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM issues WHERE team_id = $1',
      [secId],
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('stores the role and the visible groups, the private team among them', async () => {
    const { rows } = await db.pool.query<{ owner_role: string; visible_groups: string[] }>(
      `SELECT owner_role, visible_groups FROM api_idempotency WHERE client_mutation_id = 'leak-1'`,
    );
    expect(rows[0]?.owner_role).toBe('member');
    expect(rows[0]?.visible_groups).toContain(`team:${secId}`);
  });

  it('shows nothing of it to someone who has left the private team', async () => {
    const answer = await create(iris(false));
    expect(answer).toEqual(omitted);
    expect(JSON.stringify(answer)).not.toMatch(/Breach|SEC-/);
  });

  it.each([[['title']], [['identifier']]])('nor when they ask for %j', async (fields) => {
    expect(await create(iris(false), fields)).toEqual(omitted);
  });

  it('nor to an Admin outside the team', async () => {
    expect(await create(iris(false, 'admin'))).toEqual(omitted);
  });

  it('hides a result stored by someone who was an Admin and no longer is', async () => {
    const run = (who: Actor) =>
      executor().execute('issue.create', { team: 'ENG', title: 'Admin note' }, who, {
        clientMutationId: 'leak-2',
      });
    expect(await run(seed.actor)).toMatchObject({ ok: true });
    expect(await run({ ...seed.actor, role: 'member' })).toEqual(omitted);
  });

  it('hides a result from a team that was public then and can’t be seen now', async () => {
    const run = (who: Actor) =>
      executor().execute('issue.create', { team: 'ENG', title: 'Was public' }, who, {
        clientMutationId: 'leak-3',
      });
    expect(await run(seed.actor)).toMatchObject({ ok: true });
    expect(await run({ ...seed.actor, publicTeams: [] })).toEqual(omitted);
  });
});

// A retry usually overlaps its original: the client timed out while the first call was still
// running. The retry's actor was read before it began to wait, so access can go in between.
describe('access lost while a retry waits for the first call (SPEC-061 §4.7)', () => {
  async function overlapping(
    id: string,
    team: string,
    who: Actor,
    meanwhile: () => Promise<unknown>,
  ) {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let reached: (pid: number) => void = () => undefined;
    const holding = new Promise<number>((resolve) => {
      reached = resolve;
    });
    const park: PostHandlerCheck = async ({ tx }) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      reached(rows[0]?.pid ?? 0);
      await gate;
    };
    const input = { team, title: 'Written while waiting' };
    const first = executor([park]).execute('issue.create', input, who, { clientMutationId: id });
    let retry: Promise<unknown> = Promise.resolve();
    try {
      const pid = await Promise.race([
        holding,
        first.then((r) => {
          throw new Error(`the first call ended early: ${JSON.stringify(r)}`);
        }),
      ]);
      retry = executor().execute('issue.create', input, who, { clientMutationId: id });
      const deadline = Date.now() + 10_000;
      for (;;) {
        const { rowCount } = await db.pool.query(
          `SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND $1::int = ANY (pg_blocking_pids(pid))`,
          [pid],
        );
        if ((rowCount ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error('the retry never waited');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await meanwhile();
      open();
      expect(await first).toMatchObject({ ok: true });
      return await retry;
    } finally {
      open();
      await Promise.allSettled([first, retry]);
    }
  }

  it('shows nothing when the caller is removed from the private team during the wait', async () => {
    const answer = await overlapping('wait-1', 'SEC', iris(true), () =>
      db.pool.query('DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2', [
        secId,
        seed.users.iris,
      ]),
    );
    expect(answer).toEqual(omitted);
  }, 30_000);

  it('shows nothing when the caller stops being an Admin during the wait', async () => {
    await db.pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [seed.users.iris]);
    const answer = await overlapping('wait-2', 'ENG', iris(false, 'admin'), () =>
      db.pool.query(`UPDATE users SET role = 'member' WHERE id = $1`, [seed.users.iris]),
    );
    expect(answer).toEqual(omitted);
  }, 30_000);
});

describe('search_operations and workspace data (SPEC-061 §5.2 item 2, AC-15)', () => {
  const words = [
    'SEC',
    'Security',
    'Breach in billing',
    'iris',
    'issue',
    'create a team',
    'who is in the team',
  ];
  const answers = (who: Actor) =>
    words.map((query) =>
      JSON.stringify(searchOperations(executor().operations(who), { query, limit: 10 })),
    );

  it('answers byte for byte the same for a member of a private team and for someone outside it', () => {
    expect(answers(iris(true))).toEqual(answers(iris(false)));
  });

  it('names nothing from the workspace: not the private team’s key, the issue in it or the person', () => {
    for (const answer of answers(iris(true))) {
      // "security" is also an ordinary word in an operation's text: only workspace values count.
      expect(answer).not.toMatch(/Breach in billing|SEC-\d|\bIris\b|\bSEC\b/);
      expect(answer).not.toContain(secId);
    }
  });

  it('describes the lifecycle operations the same for everyone, as GET /api/ops does (lifecycle-leak)', () => {
    const lifecycle = [
      'issue.delete',
      'issue.restore',
      'issue.purge',
      'issue.listDeleted',
      'team.updateAutomations',
    ];
    const entryOf = (who: Actor, name: string) => {
      const answer = searchOperations(executor().operations(who), { query: name, limit: 1 });
      return 'operations' in answer ? answer.operations[0] : undefined;
    };
    for (const name of lifecycle) {
      const member = entryOf(iris(true), name);
      expect(member?.name, name).toBe(name);
      for (const who of [iris(false), iris(false, 'admin')]) {
        // A member sees what an Admin sees only where permissions agree: compare names and text.
        const other = entryOf(who, name);
        if (other?.name === name) expect(JSON.stringify(other)).toBe(JSON.stringify(member));
      }
    }
    const autoOnes = searchOperations(executor().operations(iris(true, 'admin')), {
      query: 'issue.autoArchive',
      limit: 10,
    });
    expect(JSON.stringify(autoOnes)).not.toContain('"issue.autoArchive"');
  });

  it('answers the same for an Admin outside the private team as for any Admin', () => {
    expect(answers(iris(false, 'admin'))).toEqual(answers(iris(true, 'admin')));
  });
});
