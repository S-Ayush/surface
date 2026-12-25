// PLAN-060 S7, SPEC-060 §5.3 and AC-8/AC-10, SPEC-033 §5.4: a key limited to some teams reaches a
// project (and its milestones) only through a ProjectTeam row of an allowed team. The operations
// in `LEFT_TO_REFERENCE` (`key-permissions.test.ts`) rely on that, and nothing else tested it.
// Private-team leak tests may use Postgres during the hold. Everything runs through the executor.
import { randomUUID } from 'node:crypto';
import type { Actor, ApiKeyScope } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let session: Actor;
let admin: Actor;
const anaId = randomUUID();
let opsId: string;
/** A project led by OPS alone, and one that ENG and OPS share, each with a milestone. */
const only = { id: uuidv7(), milestone: uuidv7() };
const shared = { id: uuidv7(), milestone: uuidv7() };

const keyFor = (teamIds: readonly string[] | null): Actor =>
  actorFor(
    {
      id: anaId,
      memberships: [
        { teamId: h.teams.eng, private: false },
        { teamId: opsId, private: false },
      ],
      publicTeams: [h.teams.eng, opsId],
    },
    {
      kind: 'api',
      apiKey: { id: randomUUID(), permissions: null, teamIds, allowDestructive: true },
    } satisfies { kind: 'api'; apiKey: ApiKeyScope },
  );

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.code} ${result.error.message}`);
  return result.result;
}

async function answer(operation: string, input: object, actor: Actor) {
  const result = await executor.execute(operation, input, actor);
  return result.ok ? 'ok' : { code: result.error.code, message: result.error.message };
}

const projectName = async (id: string): Promise<string | undefined> => {
  const { rows } = await h.pool.query<{ name: string }>('SELECT name FROM projects WHERE id = $1', [
    id,
  ]);
  return rows[0]?.name;
};

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    await repo.insert('User', {
      id: anaId,
      email: 'ana@example.com',
      name: 'ana',
      displayName: 'ana',
      role: 'member',
      syncGroups: [],
    });
    await repo.insert('TeamMembership', {
      id: randomUUID(),
      teamId: h.teams.eng,
      userId: anaId,
      syncGroups: [],
    });
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  executor = testExecutor(h.pool).executor;
  admin = actorFor({
    id: anaId,
    role: 'admin',
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams: [h.teams.eng],
  });
  const created = await ok('team.create', { name: 'Operations', key: 'OPS' }, admin);
  opsId = String((created as { id: string }).id);
  session = actorFor({
    id: anaId,
    role: 'admin',
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: opsId, private: false },
    ],
    publicTeams: [h.teams.eng, opsId],
  });
  await ok('project.create', { id: only.id, name: 'Ops only', team: 'OPS' }, session);
  await ok('project.create', { id: shared.id, name: 'Shared', team: 'ENG' }, session);
  await ok('project.addTeam', { project: 'Shared', team: 'OPS' }, session);
  await ok('milestone.create', { id: only.milestone, project: 'Ops only', name: 'Alpha' }, session);
  await ok('milestone.create', { id: shared.milestone, project: 'Shared', name: 'Beta' }, session);
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('a key limited to ENG and projects (SPEC-033 §5.4, SPEC-060 §5.3, AC-8, AC-10)', () => {
  const eng = () => keyFor([h.teams.eng]);

  it.each([
    ['project.update', { project: only.id, name: 'Renamed' }],
    ['project.updateOverview', { project: only.id, overview: 'x', baseVersion: 1 }],
    ['project.addMember', { project: only.id, user: 'me' }],
    ['project.removeMember', { project: only.id, user: 'me' }],
    ['project.delete', { project: only.id }],
    ['project.restore', { project: only.id }],
    ['milestone.create', { project: only.id, name: 'Nope' }],
    ['milestone.update', { milestone: only.milestone, name: 'Renamed' }],
    ['milestone.delete', { milestone: only.milestone }],
  ])('answers %s on a project with no ENG team like an unknown one', async (name, input) => {
    const hidden = await answer(name, input, eng());
    expect(hidden).toMatchObject({ code: 'NOT_FOUND' });
    // The same operation on a project that doesn't exist, compared with the ids removed.
    const unknown = { ...input } as Record<string, unknown>;
    for (const key of ['project', 'milestone']) {
      if (key in unknown) unknown[key] = uuidv7();
    }
    const missing = await answer(name, unknown, eng());
    const clean = (value: unknown) => JSON.stringify(value).replace(/[0-9a-f-]{36}/g, 'ID');
    expect(clean(hidden)).toBe(clean(missing));
    expect(JSON.stringify(hidden)).not.toMatch(/Ops only|Alpha|Operations/);
  });

  it('leaves the hidden project and its milestone unchanged', async () => {
    expect(await projectName(only.id)).toBe('Ops only');
    // A milestone is deleted outright, so the row must still be there.
    const { rows } = await h.pool.query<{ name: string }>(
      'SELECT name FROM project_milestones WHERE id = $1',
      [only.milestone],
    );
    expect(rows[0]?.name).toBe('Alpha');
  });

  it('still changes a project that ENG takes part in, as the specs say', async () => {
    await ok('project.update', { project: shared.id, name: 'Shared renamed' }, eng());
    expect(await projectName(shared.id)).toBe('Shared renamed');
    await ok('milestone.update', { milestone: shared.milestone, name: 'Beta 2' }, eng());
  });

  it('lets a key for all teams change the project the limited key cannot reach', async () => {
    await ok('project.update', { project: only.id, name: 'Ops only 2' }, keyFor(null));
    expect(await projectName(only.id)).toBe('Ops only 2');
  });

  it('gives a key limited to no team nothing at all', async () => {
    expect(
      await answer('project.update', { project: shared.id, name: 'x' }, keyFor([])),
    ).toMatchObject({ code: 'NOT_FOUND' });
  });
});
