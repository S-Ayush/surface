// PLAN-043 S3, SPEC-043 §5.4 items 1, 2, 4 and 6: canary titles, bodies and addresses in a private
// team and in a private project, asked for by a non-member and by a key limited to another team.
// Written, NOT RUN: the tables have no migration yet (PLAN-043 S1 As built), and it needs
// Postgres. Everything runs through the executor.
import { randomUUID } from 'node:crypto';
import type { Actor, ApiKeyScope } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

const CANARY = 'canary-7f3a';
const inTeam = { document: uuidv7(), link: uuidv7() };
const inProject = { document: uuidv7(), link: uuidv7() };

let h: ExecutorHarness;
let executor: Executor;
let owner: Actor;
let outsider: Actor;
let outsideAdmin: Actor;
let key: Actor;

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.code} ${result.error.message}`);
  return result.result;
}

beforeAll(async () => {
  h = await executorHarness();
  const userId = randomUUID();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    await repo.insert('User', {
      id: userId,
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
  const creator = actorFor({ id: userId, role: 'admin', publicTeams: [h.teams.eng] });
  const team = await ok('team.create', { name: 'Secret', key: 'SEC', private: true }, creator);
  const secretId = String((team as { id: string }).id);
  owner = actorFor({
    id: userId,
    role: 'admin',
    memberships: [{ teamId: secretId, private: true }],
    publicTeams: [h.teams.eng],
  });
  // The same person without the membership: a non-member, as a member and as an Admin.
  outsider = actorFor({ id: userId, publicTeams: [h.teams.eng] });
  outsideAdmin = actorFor({ id: userId, role: 'admin', publicTeams: [h.teams.eng] });
  key = actorFor(
    { id: userId, memberships: [{ teamId: secretId, private: true }] },
    {
      kind: 'api',
      apiKey: {
        id: randomUUID(),
        permissions: null,
        teamIds: [h.teams.eng],
        allowDestructive: true,
      } satisfies ApiKeyScope,
    },
  );
  await ok('project.create', { name: `${CANARY} project`, team: 'SEC' }, owner);
  for (const [at, scope] of [
    [inTeam, { team: 'SEC' }],
    [inProject, { project: `${CANARY} project` }],
  ] as const) {
    await ok(
      'document.create',
      { id: at.document, ...scope, title: `${CANARY} title`, body: `${CANARY} body` },
      owner,
    );
    await ok(
      'resourceLink.create',
      { id: at.link, ...scope, url: `https://example.com/${CANARY}` },
      owner,
    );
  }
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe.each([
  ['a non-member', () => outsider],
  ['an Admin who is not a member', () => outsideAdmin],
  ['a key limited to another team', () => key],
])('%s (SPEC-043 §5.4)', (_who, actor) => {
  const cases = () => [
    ...[inTeam, inProject].flatMap((at) => [
      ['document.get', { document: at.document }],
      ['document.update', { document: at.document, title: 'x' }],
      ['document.updateBody', { document: at.document, baseVersion: 1, body: 'x' }],
      ['document.delete', { document: at.document }],
      ['document.restore', { document: at.document }],
      ['resourceLink.update', { link: at.link, title: 'x' }],
      ['resourceLink.delete', { link: at.link }],
    ]),
    ['document.get', { document: `${CANARY} title` }],
    ['document.list', { team: 'SEC' }],
  ];

  it('gets NOT_FOUND from every operation, by id and by title', async () => {
    for (const [operation, input] of cases()) {
      const result = await executor.execute(operation as string, input, actor());
      expect(result.ok, operation as string).toBe(false);
      if (result.ok) continue;
      expect(result.error.code, operation as string).toBe('NOT_FOUND');
    }
  });

  it('lists nothing of theirs', async () => {
    for (const input of [{}, { deleted: true }]) {
      expect(JSON.stringify(await ok('document.list', input, actor()))).not.toContain(CANARY);
    }
  });
});

it('keeps titles, bodies and addresses out of the events (§5.4 item 6)', async () => {
  const { rows } = await h.pool.query('SELECT * FROM event_outbox');
  expect(
    JSON.stringify(rows.filter((r) => /document|resource_link/.test(JSON.stringify(r)))),
  ).not.toContain(CANARY);
});
