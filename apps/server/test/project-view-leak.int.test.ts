// M3 leak test (SPEC-034 §5, AC-3, AC-4, E-2; permissions.md §5; CLAUDE.md rule 4; private-team
// leak tests are not held, plans README §6). Private team SEC, with Sam in it; Ana is a Member of
// public ENG only. Everything runs through the executor on Postgres.
import { randomUUID } from 'node:crypto';
import { DEFAULT_PROJECT_VIEW_STATE, DEFAULT_VIEW_STATE, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let ana: Actor;
let sam: Actor;
const anaId = randomUUID();
const samId = randomUUID();

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.code} ${result.error.message}`);
  return result.result;
}

async function code(operation: string, input: object, actor: Actor): Promise<string> {
  const result = await executor.execute(operation, input, actor);
  return result.ok ? 'ok' : result.error.code;
}

const inTeam = (id: string) => ({ field: 'team', op: 'in', value: [id] });

/** Everything Ana's sync groups have ever been sent, as one string. */
async function seenByAna(): Promise<string> {
  const { rows } = await h.pool.query<{ t: string }>(
    'SELECT row_to_json(s)::text AS t FROM sync_log s WHERE s.groups && $1::text[]',
    [['workspace', `team:${h.teams.eng}`, `user:${anaId}`]],
  );
  return rows.map((row) => row.t).join('\n');
}

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [anaId, 'ana'],
      [samId, 'sam'],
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
      [h.teams.eng, anaId],
      [h.teams.eng, samId],
      [h.teams.sec, samId],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const publicTeams = [h.teams.eng];
  ana = actorFor({
    id: anaId,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  sam = actorFor({
    id: samId,
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams,
  });
  executor = testExecutor(h.pool).executor;
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('saving a project view (SPEC-034 AC-3)', () => {
  it('stores model project with its own display and reads it back', async () => {
    const id = uuidv7();
    await ok(
      'view.create',
      {
        id,
        model: 'project',
        name: 'Active projects',
        scope: 'workspace',
        filters: { field: 'status', op: 'in', value: ['in_progress'] },
      },
      ana,
    );
    const view = await ok('view.get', { view: id }, ana);
    expect(view).toMatchObject({ model: 'project', display: DEFAULT_PROJECT_VIEW_STATE });
  });

  it('refuses a display of the other kind, on create and on update', async () => {
    const filters = { field: 'status', op: 'in', value: ['in_progress'] };
    expect(
      await code(
        'view.create',
        { model: 'project', name: 'x', scope: 'personal', filters, display: DEFAULT_VIEW_STATE },
        ana,
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await code(
        'view.create',
        { name: 'x', scope: 'personal', filters, display: DEFAULT_PROJECT_VIEW_STATE },
        ana,
      ),
    ).toBe('INVALID_INPUT');
    const id = uuidv7();
    await ok('view.create', { id, model: 'project', name: 'p', scope: 'personal', filters }, ana);
    expect(await code('view.update', { view: id, display: DEFAULT_VIEW_STATE }, ana)).toBe(
      'INVALID_INPUT',
    );
  });

  it('refuses an issue field in a project filter', async () => {
    expect(
      await code(
        'view.create',
        {
          model: 'project',
          name: 'x',
          scope: 'personal',
          filters: { field: 'labels', op: 'in', value: [randomUUID()] },
        },
        ana,
      ),
    ).toBe('INVALID_INPUT');
  });
});

describe('a private team in a project view (SPEC-034 AC-4)', () => {
  it('can’t be named by an outsider: NOT_FOUND, the same as a team that doesn’t exist', async () => {
    const named = await code(
      'view.create',
      { model: 'project', name: 'x', scope: 'personal', filters: inTeam(h.teams.sec) },
      ana,
    );
    const missing = await code(
      'view.create',
      { model: 'project', name: 'x', scope: 'personal', filters: inTeam(randomUUID()) },
      ana,
    );
    expect(named).toBe('NOT_FOUND');
    expect(missing).toBe('NOT_FOUND');
  });

  it('can’t be named in a workspace view even by a member, but can in a team or personal view', async () => {
    const make = (scope: unknown) =>
      code(
        'view.create',
        { model: 'project', name: 'SEC projects', scope, filters: inTeam(h.teams.sec) },
        sam,
      );
    expect(await make('workspace')).toBe('INVALID_INPUT');
    expect(await make({ team: 'ENG' })).toBe('INVALID_INPUT');
    expect(await make({ team: 'SEC' })).toBe('ok');
    expect(await make('personal')).toBe('ok');
  });

  it('keeps a team view of the private team, and a personal view, away from outsiders', async () => {
    const teamView = uuidv7();
    const personal = uuidv7();
    await ok(
      'view.create',
      {
        id: teamView,
        model: 'project',
        name: 'Nightjar board',
        scope: { team: 'SEC' },
        filters: inTeam(h.teams.sec),
      },
      sam,
    );
    await ok(
      'view.create',
      {
        id: personal,
        model: 'project',
        name: 'Kingfisher list',
        scope: 'personal',
        filters: inTeam(h.teams.sec),
      },
      sam,
    );
    expect(await code('view.get', { view: teamView }, ana)).toBe('NOT_FOUND');
    expect(await code('view.get', { view: personal }, ana)).toBe('NOT_FOUND');
    expect(JSON.stringify(await ok('view.list', {}, ana))).not.toMatch(/Nightjar|Kingfisher/);
    expect(JSON.stringify(await ok('view.list', {}, sam))).toContain('Nightjar board');
    const seen = await seenByAna();
    expect(seen).not.toContain('Nightjar');
    expect(seen).not.toContain('Kingfisher');
    expect(seen).not.toContain(h.teams.sec);
  });

  it('can’t be moved into a shared scope that can’t see the team it names', async () => {
    const id = uuidv7();
    await ok(
      'view.create',
      { id, model: 'project', name: 'Mine', scope: 'personal', filters: inTeam(h.teams.sec) },
      sam,
    );
    expect(await code('view.update', { view: id, scope: 'workspace' }, sam)).toBe('INVALID_INPUT');
    expect(await code('view.update', { view: id, scope: { team: 'SEC' } }, sam)).toBe('ok');
  });
});
