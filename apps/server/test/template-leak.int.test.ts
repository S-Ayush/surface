// PLAN-044 S2 leak test (SPEC-044 §5, AC-9, permissions.md §5, CLAUDE.md rule 4): a non-member
// (Member or Admin) and a key narrowed to another team never get private team SEC's templates, by
// list, id or name, and every answer matches the one for a template that never existed; SEC's rows
// are logged to its group only. NOT RUN: the `templates` migration is pending.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
const ana = randomUUID(); // member of ENG only
const sam = randomUUID(); // the only member of private SEC
const zoe = randomUUID(); // an Admin, member of ENG only
let outsiders: Actor[] = [];
let samActor: Actor;
const secTemplate = uuidv7();

beforeAll(async () => {
  h = await executorHarness();
  executor = testExecutor(h.pool).executor;
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ana, 'ana'],
      [sam, 'sam'],
      [zoe, 'zoe'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, ana],
      [h.teams.sec, sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const eng = [{ teamId: h.teams.eng, private: false }];
  samActor = actorFor({ id: sam, memberships: [{ teamId: h.teams.sec, private: true }] });
  outsiders = [
    actorFor({ id: ana, memberships: eng }),
    actorFor({ id: zoe, role: 'admin', memberships: eng }),
  ];
  const made = await executor.execute(
    'template.create',
    { id: secTemplate, team: 'SEC', name: 'Incident', title: 'Canary-title' },
    samActor,
  );
  expect(made).toMatchObject({ ok: true });
});
afterAll(async () => {
  await h.close();
});

const answer = async (op: string, input: unknown, actor: Actor) => {
  const result = await executor.execute(op, input, actor);
  expect(result.ok).toBe(false);
  return result.ok ? '' : `${result.error.code} ${result.error.message}`;
};

describe('a private team’s templates', () => {
  it('are in no list for an outsider, a non-member Admin included', async () => {
    for (const actor of outsiders) {
      const result = await executor.execute('template.list', {}, actor);
      expect(JSON.stringify(result)).not.toContain('Canary');
    }
  });

  it('read like templates that never existed, by id and by name', async () => {
    const unknown = uuidv7();
    for (const actor of outsiders) {
      for (const op of ['template.get', 'template.update', 'template.delete']) {
        expect(await answer(op, { template: secTemplate }, actor)).toBe(
          (await answer(op, { template: unknown }, actor)).replace(unknown, secTemplate),
        );
        expect(await answer(op, { template: 'Incident', team: 'SEC' }, actor)).not.toContain(
          'Canary',
        );
      }
    }
  });

  it('are logged to the private group only', async () => {
    const { rows } = await h.pool.query<{ groups: string[] }>(
      `SELECT groups FROM sync_log WHERE model = 'Template' AND model_id = $1`,
      [secTemplate],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.groups).toEqual([`team:${h.teams.sec}`]);
  });
});
