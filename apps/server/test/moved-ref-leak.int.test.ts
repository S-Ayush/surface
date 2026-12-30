// SPEC-031 E-4 and SPEC-030 AC-8: the "This issue moved to X" answer names an identifier, so it
// must only reach someone who sees both the issue and the old status. Everything runs through the
// executor on real Postgres.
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
let admin: Actor;
const anaId = randomUUID();
let desId: string;
let secId: string;

const member = (teamIds: readonly string[]): Actor =>
  actorFor({
    id: anaId,
    memberships: teamIds.map((teamId) => ({ teamId, private: teamId === secId })),
    publicTeams: [h.teams.eng, desId],
  });

async function ok(operation: string, input: object, actor: Actor): Promise<{ id: string }> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.code} ${result.error.message}`);
  return result.result as { id: string };
}

async function edit(issue: string, status: string, actor: Actor) {
  const result = await executor.execute('issue.update', { issue, status }, actor);
  return result.ok ? { code: 'ok', message: '' } : result.error;
}

const statusOf = async (teamId: string): Promise<string> => {
  const { rows } = await h.pool.query<{ id: string }>(
    "SELECT id FROM workflow_statuses WHERE team_id = $1 AND category = 'unstarted' LIMIT 1",
    [teamId],
  );
  return rows[0]!.id;
};

/** A new issue in `from`, moved to `to`, with a status of the team it left. */
async function moved(from: string, to: string) {
  const id = uuidv7();
  await ok('issue.create', { id, team: from, title: 'Moving' }, admin);
  const old = await statusOf(from);
  await ok('issue.moveTeam', { issue: id, team: to }, admin);
  return { id, old };
}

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
      role: 'admin',
      syncGroups: [],
    });
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  executor = testExecutor(h.pool).executor;
  const setup = actorFor({ id: anaId, role: 'admin', publicTeams: [h.teams.eng] });
  desId = (await ok('team.create', { name: 'Design', key: 'DES' }, setup)).id;
  secId = (await ok('team.create', { name: 'Security', key: 'SEC', private: true }, setup)).id;
  admin = actorFor({
    id: anaId,
    role: 'admin',
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: desId, private: false },
      { teamId: secId, private: true },
    ],
    publicTeams: [h.teams.eng, desId],
  });
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('the moved answer (SPEC-031 E-4)', () => {
  it('names the new identifier to someone who sees both', async () => {
    const { id, old } = await moved(h.teams.eng, desId);
    expect(await edit(id, old, member([h.teams.eng, desId]))).toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/^This issue moved to DES-\d+$/) as string,
    });
  });

  it('says nothing to someone who cannot see the private team it moved to', async () => {
    const { id, old } = await moved(h.teams.eng, secId);
    const answer = await edit(id, old, member([h.teams.eng]));
    expect(answer.code).toBe('NOT_FOUND');
    expect(answer.message).not.toContain('SEC');
  });

  it('says nothing about a status of a private team the actor cannot see', async () => {
    const { id, old } = await moved(secId, desId);
    const answer = await edit(id, old, member([desId]));
    expect(answer.code).toBe('NOT_FOUND');
    expect(answer.message).not.toContain('moved');
  });

  it('says nothing to a key limited to other teams', async () => {
    const { id, old } = await moved(h.teams.eng, desId);
    const key = {
      ...member([h.teams.eng, desId]),
      kind: 'api' as const,
      apiKey: {
        id: randomUUID(),
        permissions: null,
        teamIds: [h.teams.eng],
        allowDestructive: true,
      } satisfies ApiKeyScope,
    };
    const answer = await edit(id, old, key);
    expect(answer.code).toBe('NOT_FOUND');
    expect(answer.message).not.toContain('DES-');
  });

  it('does not call an issue moved once it is back in the status team', async () => {
    const { id, old } = await moved(h.teams.eng, desId);
    await ok('issue.moveTeam', { issue: id, team: h.teams.eng }, admin);
    const answer = await edit(id, old, member([h.teams.eng]));
    expect(answer.message).not.toContain('moved');
  });
});
