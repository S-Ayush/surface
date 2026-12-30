// PLAN-044 S2 leak test (SPEC-044 §5, AC-9, permissions.md §5, CLAUDE.md rule 4): a non-member
// (Member or Admin) and a SEC member's key narrowed to ENG never get private team SEC's templates,
// by list, id or name, and every answer matches the one for a template that never existed; SEC's
// rows are logged to its group only, and bootstrap, catch-up and live deltas carry them to SEC's
// members alone.
import { randomUUID } from 'node:crypto';
import { TEMPLATE_MESSAGES, type Actor } from '@surface/domain';
import {
  decodeBootstrapFrame,
  decodeServerMessage,
  encodeSocketConnectParams,
  NdjsonDecoder,
  SOCKET_PATH,
  type BootstrapFrame,
  type DeltasMessage,
} from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { pgSyncLogSource } from '../src/sync/hub-source.js';
import { SyncHub } from '../src/sync/hub.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
const ana = randomUUID(); // member of ENG only
const sam = randomUUID(); // the only member of private SEC
const zoe = randomUUID(); // an Admin, member of ENG only
let outsiders: Actor[] = [];
let samActor: Actor;
let app: FastifyInstance;
let hub: SyncHub;
let socketUrl: string;
const registry = syncRegistry({ includeFixtures: true });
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
        role: name === 'zoe' ? 'admin' : 'member',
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
    // A SEC member's key limited to ENG.
    actorFor(
      { id: sam, memberships: [{ teamId: h.teams.sec, private: true }] },
      {
        kind: 'api',
        apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: true },
      },
    ),
  ];
  const made = await executor.execute(
    'template.create',
    { id: secTemplate, team: 'SEC', name: 'Incident', title: 'Canary-title' },
    samActor,
  );
  expect(made).toMatchObject({ ok: true });
  // A public template written after it: a catch-up can only be seen to end on a visible row.
  expect(
    await executor.execute(
      'template.create',
      { id: uuidv7(), team: 'ENG', name: 'Bug' },
      actorFor({ id: ana, memberships: eng }),
    ),
  ).toMatchObject({ ok: true });

  const config = testConfig();
  const lifecycle = new Lifecycle();
  const logger = createLogger(config, captureLogs().stream);
  hub = new SyncHub({
    source: pgSyncLogSource({
      pool: h.pool,
      listenClient: () => new pg.Client({ connectionString: h.db.url }),
    }),
    registry,
    log: logger,
  });
  app = await buildApp({
    config,
    lifecycle,
    logger,
    sync: {
      pool: h.pool,
      registry,
      resolveActor: headerActor({
        outsider: actorFor({ id: ana, memberships: eng }),
        member: samActor,
        admin: actorFor({ id: zoe, role: 'admin', memberships: eng }),
      }),
      hub,
    },
  });
  await hub.start();
  lifecycle.markReady();
  socketUrl = (await app.listen({ port: 0, host: '127.0.0.1' })).replace(/^http/, 'ws');
});
afterAll(async () => {
  await hub.stop();
  await app.close();
  await h.close();
});

/** A Member and an Admin outside SEC, and SEC's member. */
type Who = 'outsider' | 'admin' | 'member';
const userOf = (who: Who) => ({ outsider: ana, admin: zoe, member: sam })[who];

async function bootstrap(who: Who) {
  const res = await app.inject({
    url: `/sync/bootstrap?userId=${userOf(who)}`,
    headers: { 'x-test-actor': who },
  });
  expect(res.statusCode).toBe(200);
  const decoder = new NdjsonDecoder();
  return [...decoder.push(new Uint8Array(res.rawPayload)), ...decoder.end()]
    .map(decodeBootstrapFrame)
    .filter((f): f is Extract<BootstrapFrame, { t: 'row' }> => f.t === 'row');
}

function connect(who: Who, since: number) {
  const raw: string[] = [];
  const deltas: DeltasMessage[] = [];
  const query = encodeSocketConnectParams({
    since,
    clientId: randomUUID(),
    userId: userOf(who),
    schemaHash: registry.schemaHash,
  });
  const socket = new WebSocket(`${socketUrl}${SOCKET_PATH}?${query}`, {
    headers: { 'x-test-actor': who },
  });
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') throw new Error('binary frame');
    raw.push(event.data);
    const message = decodeServerMessage(event.data);
    if (message.t === 'deltas') deltas.push(message);
  });
  return {
    text: () => raw.join('\n'),
    reached: (id: number) => deltas.some((m) => m.packets.some((p) => p.id >= id)),
    close: () => socket.close(),
  };
}

async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in 5 s');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function head(): Promise<number> {
  const { rows } = await h.pool.query<{ last: string }>(
    'SELECT last_sync_id AS last FROM sync_state',
  );
  return Number(rows[0]?.last);
}

const answer = async (op: string, input: unknown, actor: Actor) => {
  const result = await executor.execute(op, input, actor);
  expect(result.ok).toBe(false);
  return result.ok ? '' : `${result.error.code} ${result.error.message}`;
};

describe('a private team’s templates', () => {
  it('are in no list for an outsider, a non-member Admin included', async () => {
    for (const actor of outsiders) {
      const result = await executor.execute('template.list', {}, actor);
      expect(result.ok).toBe(true);
      expect(JSON.stringify(result)).not.toContain('Canary');
      expect(JSON.stringify(result)).not.toContain(secTemplate);
    }
  });

  it('read like templates that never existed, by id and by name', async () => {
    const unknown = uuidv7();
    for (const actor of outsiders) {
      for (const op of ['template.get', 'template.update', 'template.delete']) {
        expect(await answer(op, { template: secTemplate }, actor)).toBe(
          (await answer(op, { template: unknown }, actor)).replace(unknown, secTemplate),
        );
        expect(await answer(op, { template: 'Incident', team: 'SEC' }, actor)).toBe(
          await answer(op, { template: 'Nobody', team: 'SEC' }, actor),
        );
      }
    }
  });

  it('are found by name by a member', async () => {
    const result = await executor.execute(
      'template.get',
      { template: 'Incident', team: 'SEC' },
      samActor,
    );
    expect(result).toMatchObject({ ok: true, result: { id: secTemplate } });
  });

  it('are logged to the private group only', async () => {
    const { rows } = await h.pool.query<{ groups: string[] }>(
      `SELECT groups FROM sync_log WHERE model = 'Template' AND model_id = $1`,
      [secTemplate],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.groups).toEqual([`team:${h.teams.sec}`]);
  });

  it('are in the member’s bootstrap and no outsider’s, an Admin’s included', async () => {
    for (const who of ['outsider', 'admin'] as const) {
      const outsider = JSON.stringify(await bootstrap(who));
      expect(outsider).not.toContain(secTemplate);
      expect(outsider).not.toContain('Canary');
    }
    const member = await bootstrap('member');
    expect(member.find((r) => r.m === 'Template' && r.d.id === secTemplate)).toBeDefined();
  });

  it('are not in an outsider’s catch-up or live deltas', async () => {
    const joined = await h.pool.query<{ id: string }>(
      `SELECT max(sync_id) AS id FROM sync_log WHERE model = 'TeamMembership'`,
    );
    // From the start for the outsider; the member from their membership, which is after 0.
    const outsider = connect('outsider', 0);
    const admin = connect('admin', 0);
    const member = connect('member', Number(joined.rows[0]?.id));
    try {
      const caughtUp = await head();
      await eventually(() => [outsider, admin, member].every((c) => c.reached(caughtUp)));
      expect(member.text()).toContain(secTemplate);

      const live = uuidv7();
      for (const [op, input] of [
        ['template.create', { id: live, team: 'SEC', name: 'Live', title: 'Canary-live' }],
        ['template.update', { template: live, title: 'Canary-edited' }],
        ['template.delete', { template: live }],
      ] as const) {
        expect(await executor.execute(op, input, samActor)).toMatchObject({ ok: true });
      }
      // Written last, in a public team: once it arrives, anything earlier would have arrived too.
      const marker = uuidv7();
      expect(
        await executor.execute(
          'template.create',
          { id: marker, team: 'ENG', name: 'Marker' },
          actorFor({ id: ana, memberships: [{ teamId: h.teams.eng, private: false }] }),
        ),
      ).toMatchObject({ ok: true });
      await eventually(
        () =>
          outsider.text().includes(marker) &&
          admin.text().includes(marker) &&
          member.text().includes(live),
      );
      for (const hidden of ['Canary', secTemplate, live]) {
        expect(outsider.text()).not.toContain(hidden);
        expect(admin.text()).not.toContain(hidden);
      }
    } finally {
      outsider.close();
      admin.close();
      member.close();
    }
  });

  // SPEC-071 §5: the Template model is no audit record, so the entry relies on the team its rows
  // are in. A delete has no row, only the row's groups.
  it('are hidden in the audit log from an Admin outside the team', async () => {
    const id = uuidv7();
    const apiKey = { id: uuidv7(), permissions: null, teamIds: null, allowDestructive: true };
    const samKey = actorFor(
      { id: sam, memberships: [{ teamId: h.teams.sec, private: true }] },
      { kind: 'api', apiKey },
    );
    for (const [op, input] of [
      ['template.create', { id, team: 'SEC', name: 'Audited' }],
      ['template.update', { template: id, title: 'Canary-audited' }],
      ['template.delete', { template: id }],
    ] as const) {
      expect(await executor.execute(op, input, samKey)).toMatchObject({ ok: true });
    }
    const { rows } = await h.pool.query<{ teams: string[] }>(
      `SELECT team_ids AS teams FROM audit_log
        WHERE action = 'operation.executed' AND data->>'operation' LIKE 'template.%'`,
    );
    expect(rows.map((r) => r.teams)).toEqual([[h.teams.sec], [h.teams.sec], [h.teams.sec]]);

    const listed = await executor.execute(
      'audit.list',
      { actions: ['operation.executed'] },
      outsiders[1] as Actor,
    );
    if (!listed.ok) throw new Error(listed.error.message);
    const { entries } = listed.result as {
      entries: { detailHidden: boolean; data: object; target: unknown }[];
    };
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry).toMatchObject({ detailHidden: true, data: {} });
    }
  });

  // SPEC-044 §5: the audience check of a description's mentions, on the real rows (`mentionHome`).
  it('can’t be mentioned by a public team’s template, and read as unknown to an outsider', async () => {
    const engOwn = [{ teamId: h.teams.eng, private: false }];
    const both = actorFor({
      id: sam,
      memberships: [...engOwn, { teamId: h.teams.sec, private: true }],
    });
    const ids = { eng: uuidv7(), sec: uuidv7(), project: uuidv7(), trashed: uuidv7() };
    for (const [op, input] of [
      ['issue.create', { id: ids.eng, team: 'ENG', title: 'Public' }],
      ['issue.create', { id: ids.sec, team: 'SEC', title: 'Hidden' }],
      ['issue.create', { id: ids.trashed, team: 'ENG', title: 'Trashed' }],
      ['issue.delete', { issue: ids.trashed }],
      ['project.create', { id: ids.project, team: 'SEC', name: 'Hidden plan' }],
    ] as const) {
      expect(await executor.execute(op, input, both)).toMatchObject({ ok: true });
    }
    const create = (team: string, kind: string, id: string, actor: Actor) =>
      executor.execute(
        'template.create',
        {
          id: uuidv7(),
          team,
          name: `${kind} ${id}`,
          description: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { kind, id } }] }],
          },
        },
        actor,
      );
    const refused = {
      ok: false,
      error: { code: 'INVALID_INPUT', message: TEMPLATE_MESSAGES.mention },
    };

    expect(await create('ENG', 'issue', ids.eng, both)).toMatchObject({ ok: true });
    expect(await create('SEC', 'issue', ids.sec, both)).toMatchObject({ ok: true });
    expect(await create('SEC', 'project', ids.project, both)).toMatchObject({ ok: true });
    for (const [kind, id] of [
      ['issue', ids.sec],
      ['project', ids.project],
      ['issue', ids.trashed],
    ] as const) {
      expect(await create('ENG', kind, id, both)).toMatchObject(refused);
    }
    // Someone outside SEC gets the answer of an id that never existed.
    for (const actor of outsiders.slice(0, 2)) {
      for (const [kind, id] of [
        ['issue', ids.sec],
        ['project', ids.project],
        ['issue', uuidv7()],
        ['project', uuidv7()],
      ] as const) {
        expect(await create('ENG', kind, id, actor)).toMatchObject(refused);
      }
    }
  });
});
