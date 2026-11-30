// PLAN-011 S4 leak test (SPEC-011 AC-10, E13; permissions.md §5; CLAUDE.md rule 4; not held,
// plans README §6). For private team SEC and a user outside it (a Member and an Admin):
// - bootstrap, catch-up and live deltas carry no SEC issue, and not SEC's id;
// - `issue.get`, `issue.update`, `issue.delete` and `issue.restore` (PLAN-015 S1), `issue.purge`
//   (PLAN-015 S2), and every `IssueRef`, answer for a SEC issue exactly like for an issue that
//   doesn't exist, by identifier and by id, and write nothing;
// - an Admin outside SEC can't purge a deleted SEC issue (NOT_FOUND, E12), its delete and purge
//   never reach an outsider's connection, and the job (the system actor) purges it;
// - the `auto-archive` and `auto-close` jobs (the system actor, PLAN-015 S3) change a SEC issue
//   in SEC's group only, never on an outsider's connection, and an Admin outside SEC can't read
//   or change SEC's automations (`team.updateAutomations` is an unknown team);
// - a SEC status or label named by id in an ENG issue's edit is as unknown as one that never
//   existed;
// - `issue.list`, `issue.count` and `issue.groupBy` never count SEC's issues or name its labels,
//   even when a filter asks for them, and naming SEC as `team` is an unknown team;
// - an API key limited to ENG gets the same for public team OPS (E13).
// A SEC member gets everything, so the answers come from visibility, not from broken operations.
import { randomUUID } from 'node:crypto';
import { systemActor, type Actor } from '@surface/domain';
import {
  decodeBootstrapFrame,
  decodeServerMessage,
  encodeSocketConnectParams,
  NdjsonDecoder,
  SOCKET_PATH,
  type BootstrapFrame,
  type DeltaPacket,
  type DeltasMessage,
} from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { pgSyncLogSource } from '../src/sync/hub-source.js';
import { SyncHub } from '../src/sync/hub.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let app: FastifyInstance;
let hub: SyncHub;
let socketUrl: string;
let secGroup: string;
const registry = syncRegistry({ includeFixtures: true });

const ana = randomUUID(); // a Member of ENG only
const zoe = randomUUID(); // an Admin, member of ENG only
const sam = randomUUID(); // the only member of private SEC
const ops = randomUUID(); // a second public team, OPS
let anaActor: Actor;
let zoeActor: Actor;
let samActor: Actor;
/** Zoe through an API key limited to ENG. */
let engKeyActor: Actor;
/** The same key with "allow destructive", so `issue.delete` gets past step 3 to its refs. */
let engDestructiveKeyActor: Actor;

const secIssue = uuidv7();
const engIssue = uuidv7();
const opsIssue = uuidv7();
const secLabel = uuidv7();
const opsLabel = uuidv7();
let secStatusId = '';

/** One committed transaction through the repo, as the executor runs it. */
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

beforeAll(async () => {
  h = await executorHarness();
  secGroup = `team:${h.teams.sec}`;
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [zoe, 'zoe'],
      [sam, 'sam'],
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
      [h.teams.eng, zoe],
      [h.teams.sec, sam],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    const workflow = teamWorkflow(ops);
    await repo.insert('Team', {
      id: ops,
      key: 'OPS',
      name: 'Operations',
      private: false,
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    await seedTeamWorkflow(repo, workflow);
  });
  // Every user sees the public teams ENG and OPS (SPEC-011 §5.6), as the session store says.
  const publicTeams = [h.teams.eng, ops];
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  zoeActor = actorFor({
    id: zoe,
    role: 'admin',
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  engKeyActor = actorFor(
    {
      id: zoe,
      role: 'admin',
      memberships: [{ teamId: h.teams.eng, private: false }],
      publicTeams,
    },
    {
      kind: 'api',
      apiKey: { id: 'key-1', permissions: null, teamIds: [h.teams.eng], allowDestructive: false },
    },
  );
  engDestructiveKeyActor = actorFor(
    {
      id: zoe,
      role: 'admin',
      memberships: [{ teamId: h.teams.eng, private: false }],
      publicTeams,
    },
    {
      kind: 'api',
      apiKey: { id: 'key-2', permissions: null, teamIds: [h.teams.eng], allowDestructive: true },
    },
  );
  const { rows } = await h.pool.query<{ id: string }>(
    `SELECT id FROM workflow_statuses WHERE team_id = $1 AND name = 'Todo'`,
    [h.teams.sec],
  );
  secStatusId = rows[0]?.id ?? '';

  executor = testExecutor(h.pool).executor;
  await ok('label.create', { id: secLabel, team: 'SEC', name: 'Secret sauce' }, samActor);
  await ok(
    'issue.create',
    {
      id: secIssue,
      team: 'SEC',
      title: 'Rotate the leaked token',
      status: 'Todo',
      assignee: 'me',
      labels: ['Secret sauce'],
    },
    samActor,
  );
  await ok('issue.create', { id: engIssue, team: 'ENG', title: 'Fix login' }, anaActor);
  await ok('issue.create', { id: opsIssue, team: 'OPS', title: 'Renew the cert' }, anaActor);
  await ok('label.create', { id: opsLabel, team: 'OPS', name: 'On call' }, zoeActor);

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
      resolveActor: headerActor({ outsider: anaActor, member: samActor }),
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

// ---------------------------------------------------------------------------------------------
// Sync: bootstrap, catch-up, live

type Who = 'outsider' | 'member';
const userOf = (who: Who) => (who === 'outsider' ? ana : sam);

function connect(who: Who, since = 0) {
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
    packets: () => deltas.flatMap((m) => m.packets),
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

const issueIdsIn = (packets: readonly DeltaPacket[]) =>
  packets.flatMap((p) => (p.a !== 'D' && p.a !== 'G' && p.m === 'Issue' ? [p.d.id] : []));

describe('SEC issues in sync', () => {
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

  it('are not in an outsider’s bootstrap, and are in the member’s with the private group only', async () => {
    const outsider = await bootstrap('outsider');
    const issues = outsider.filter((r) => r.m === 'Issue').map((r) => r.d.id);
    expect(issues).toEqual(expect.arrayContaining([engIssue, opsIssue]));
    expect(issues).not.toContain(secIssue);
    expect(JSON.stringify(outsider)).not.toContain(h.teams.sec);
    expect(JSON.stringify(outsider)).not.toContain('Rotate the leaked token');
    const member = await bootstrap('member');
    const row = member.find((r) => r.m === 'Issue' && r.d.id === secIssue);
    expect(row).toMatchObject({ d: { groups: [secGroup], title: 'Rotate the leaked token' } });
  });

  it('are not in an outsider’s catch-up; the member gets them once in SEC', async () => {
    // From the start for the outsider. The member joined SEC after 0, so from 0 they are told
    // to bootstrap again (`resync: groups`); they catch up from their membership instead.
    const joined = await h.pool.query<{ id: string }>(
      `SELECT max(sync_id) AS id FROM sync_log WHERE model = 'TeamMembership'`,
    );
    const outsider = connect('outsider');
    const member = connect('member', Number(joined.rows[0]?.id));
    try {
      const last = await head();
      await eventually(
        () =>
          outsider.packets().some((p) => p.id >= last) &&
          member.packets().some((p) => p.id >= last),
      );
      expect(issueIdsIn(outsider.packets())).toEqual(expect.arrayContaining([engIssue, opsIssue]));
      expect(issueIdsIn(outsider.packets())).not.toContain(secIssue);
      expect(outsider.text()).not.toContain(secIssue);
      expect(outsider.text()).not.toContain(h.teams.sec);
      expect(issueIdsIn(member.packets())).toContain(secIssue);
    } finally {
      outsider.close();
      member.close();
    }
  });

  it('created and edited live never reach an outsider', async () => {
    const at = await head();
    const outsider = connect('outsider', at);
    const member = connect('member', at);
    try {
      const live = uuidv7();
      await ok('issue.create', { id: live, team: 'SEC', title: 'Live secret' }, samActor);
      await ok('issue.update', { issue: live, status: 'Done', priority: 1 }, samActor);
      await ok('issue.update', { issue: secIssue, removeLabels: ['Secret sauce'] }, samActor);
      // Written last: once they arrive, anything earlier would have arrived too. One per
      // connection: since PLAN-011 S4b each follows its member teams only (SPEC-011 §5.7).
      const marker = uuidv7();
      const secMarker = uuidv7();
      await ok('issue.create', { id: marker, team: 'ENG', title: 'Marker' }, anaActor);
      await ok('issue.create', { id: secMarker, team: 'SEC', title: 'Marker' }, samActor);
      await eventually(() => outsider.text().includes(marker) && member.text().includes(secMarker));
      expect(outsider.text()).not.toContain(live);
      expect(outsider.text()).not.toContain(secIssue);
      expect(outsider.text()).not.toContain(h.teams.sec);
      expect(outsider.text()).not.toContain('Live secret');
      expect(issueIdsIn(member.packets())).toEqual(expect.arrayContaining([live, secIssue]));
      // Put the label back for the operation tests below.
      await ok('issue.update', { issue: secIssue, addLabels: ['Secret sauce'] }, samActor);
    } finally {
      outsider.close();
      member.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Operations

async function logLength(): Promise<number> {
  const { rows } = await h.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM sync_log');
  return rows[0]?.n ?? 0;
}

/** The failure of `operation`, with `hidden` replaced, so two answers can be compared. */
async function failure(operation: string, input: object, actor: Actor, hidden: string[]) {
  const result = await executor.execute(operation, input, actor);
  if (result.ok) return { ok: true };
  const hide = (text: string) => hidden.reduce((t, word) => t.replaceAll(word, '<ref>'), text);
  const { code, message, issues } = result.error;
  return {
    code,
    message: hide(message),
    issues: (issues ?? []).map((issue) => ({ ...issue, message: hide(issue.message) })),
  };
}

const SEC_REFS = (): [string, string][] => [
  ['SEC-1', 'SEC-99'],
  ['sec-1', 'ZZZ-1'],
  [secIssue, uuidv7()],
];

for (const [who, actor] of [
  ['a Member', () => anaActor],
  ['an Admin', () => zoeActor],
] as const) {
  describe(`${who} outside private team SEC`, () => {
    it('gets NOT_FOUND for a SEC issue from get, update and updateDescription, like an issue that doesn’t exist', async () => {
      const before = await logLength();
      for (const [secRef, unknown] of SEC_REFS()) {
        for (const [operation, input] of [
          ['issue.get', (issue: string) => ({ issue })],
          ['issue.update', (issue: string) => ({ issue, title: 'Leaked' })],
          ['issue.update', (issue: string) => ({ issue, status: 'Done', addLabels: ['Bug'] })],
          ['issue.delete', (issue: string) => ({ issue })],
          ['issue.restore', (issue: string) => ({ issue })],
          ['issue.purge', (issue: string) => ({ issue })],
          // PLAN-011 S6: a valid save, a stale base and an invalid document all read as unknown.
          [
            'issue.updateDescription',
            (issue: string) => ({ issue, baseVersion: 1, description: 'Leaked' }),
          ],
          [
            'issue.updateDescription',
            (issue: string) => ({ issue, baseVersion: 99, description: 'Leaked' }),
          ],
          [
            'issue.updateDescription',
            (issue: string) => ({
              issue,
              baseVersion: 1,
              description: { type: 'doc', content: [{ type: 'nope' }] },
            }),
          ],
        ] as const) {
          const real = await failure(operation, input(secRef), actor(), [secRef]);
          const none = await failure(operation, input(unknown), actor(), [unknown]);
          expect(real, `${operation} ${secRef}`).toMatchObject({ code: 'NOT_FOUND' });
          expect(real).toEqual(none);
        }
      }
      expect(await logLength()).toBe(before);
    });

    it('gets the same answer for a SEC status or label id in an ENG issue’s edit as for an unknown one', async () => {
      const before = await logLength();
      for (const [field, secId] of [
        ['status', secStatusId],
        ['addLabels', secLabel],
        ['removeLabels', secLabel],
      ] as const) {
        const input = (id: string) => ({
          issue: engIssue,
          [field]: field === 'status' ? id : [id],
        });
        const unknown = uuidv7();
        const real = await failure('issue.update', input(secId), actor(), [secId]);
        const none = await failure('issue.update', input(unknown), actor(), [unknown]);
        expect(real, field).toMatchObject({ code: 'NOT_FOUND' });
        expect(real).toEqual(none);
      }
      for (const [field, secId] of [
        ['status', secStatusId],
        ['labels', secLabel],
      ] as const) {
        const input = (id: string) => ({
          team: 'ENG',
          title: 'Sneaky',
          [field]: field === 'status' ? id : [id],
        });
        const unknown = uuidv7();
        const real = await failure('issue.create', input(secId), actor(), [secId]);
        const none = await failure('issue.create', input(unknown), actor(), [unknown]);
        expect(real, field).toMatchObject({ code: 'NOT_FOUND' });
        expect(real).toEqual(none);
      }
      expect(await logLength()).toBe(before);
    });

    it('gets NOT_FOUND for SEC as the team of list, count, groupBy and create, like an unknown team', async () => {
      for (const [operation, extra] of [
        ['issue.list', {}],
        ['issue.count', {}],
        ['issue.groupBy', { by: 'status' }],
        ['issue.create', { title: 'Leak' }],
      ] as const) {
        for (const [secRef, unknown] of [
          ['SEC', 'ZZZ'],
          [h.teams.sec, randomUUID()],
        ] as const) {
          const real = await failure(operation, { ...extra, team: secRef }, actor(), [secRef]);
          const none = await failure(operation, { ...extra, team: unknown }, actor(), [unknown]);
          expect(real, `${operation} ${secRef}`).toMatchObject({ code: 'NOT_FOUND' });
          expect(real).toEqual(none);
        }
      }
    });

    it('never lists, counts or groups SEC issues, even when a filter asks for them', async () => {
      const bySec = { field: 'team', op: 'eq', value: h.teams.sec };
      const byLabel = { field: 'labels', op: 'hasAny', value: [secLabel] };
      for (const filter of [undefined, bySec]) {
        const input = filter === undefined ? { limit: 100 } : { filter, limit: 100 };
        const listed = await ok('issue.list', { ...input, includeArchived: true }, actor());
        expect(JSON.stringify(listed)).not.toContain(secIssue);
        expect(JSON.stringify(listed)).not.toContain('Secret sauce');
      }
      expect(await ok('issue.count', { filter: bySec }, actor())).toEqual({ count: 0 });
      // A SEC label id in a filter is unknown, like a label that never existed.
      const unknown = uuidv7();
      const real = await failure('issue.count', { filter: byLabel }, actor(), [secLabel]);
      const none = await failure(
        'issue.count',
        { filter: { ...byLabel, value: [unknown] } },
        actor(),
        [unknown],
      );
      expect(real).toEqual(none);
      const all = (await ok('issue.count', {}, actor())) as { count: number };
      const withSec = (await ok('issue.count', {}, samActor)) as { count: number };
      expect(all.count).toBeGreaterThan(0);
      for (const by of ['status', 'assignee', 'priority', 'label'] as const) {
        const grouped = await ok('issue.groupBy', { by }, actor());
        const text = JSON.stringify(grouped);
        expect(text, by).not.toContain('Secret sauce');
        expect(text, by).not.toContain(secLabel);
        expect(text, by).not.toContain(secStatusId);
        expect(text, by).not.toContain(sam);
        const total = (grouped as { groups: { count: number }[] }).groups.reduce(
          (n, g) => n + (by === 'label' ? 0 : g.count),
          0,
        );
        if (by !== 'label') expect(total, by).toBe(all.count);
      }
      // The control: SEC's member counts the SEC issues the others don't.
      expect(withSec.count).toBeGreaterThan(0);
    });
  });
}

describe('an API key limited to ENG (E13)', () => {
  it('answers for an issue of public team OPS like for one that doesn’t exist', async () => {
    const before = await logLength();
    for (const [opsRef, unknown] of [
      ['OPS-1', 'OPS-99'],
      [opsIssue, uuidv7()],
    ] as const) {
      for (const [operation, input, key] of [
        ['issue.get', (issue: string) => ({ issue }), engKeyActor],
        ['issue.update', (issue: string) => ({ issue, priority: 2 }), engKeyActor],
        ['issue.delete', (issue: string) => ({ issue }), engDestructiveKeyActor],
        ['issue.restore', (issue: string) => ({ issue }), engKeyActor],
        ['issue.purge', (issue: string) => ({ issue }), engDestructiveKeyActor],
      ] as const) {
        const real = await failure(operation, input(opsRef), key, [opsRef]);
        const none = await failure(operation, input(unknown), key, [unknown]);
        expect(real, `${operation} ${opsRef}`).toMatchObject({ code: 'NOT_FOUND' });
        expect(real).toEqual(none);
      }
    }
    // A label id resolves only to a label of the key's teams or a workspace label (SPEC-010 §6).
    for (const operation of ['issue.update', 'issue.create'] as const) {
      const input = (label: string) =>
        operation === 'issue.update'
          ? { issue: engIssue, addLabels: [label] }
          : { team: 'ENG', title: 'Tag it', labels: [label] };
      const unknown = uuidv7();
      const real = await failure(operation, input(opsLabel), engKeyActor, [opsLabel]);
      const none = await failure(operation, input(unknown), engKeyActor, [unknown]);
      expect(real, operation).toMatchObject({ code: 'NOT_FOUND' });
      expect(real).toEqual(none);
    }
    const real = await failure('issue.list', { team: 'OPS' }, engKeyActor, ['OPS']);
    const none = await failure('issue.list', { team: 'ZZZ' }, engKeyActor, ['ZZZ']);
    expect(real).toMatchObject({ code: 'NOT_FOUND' });
    expect(real).toEqual(none);
    expect(await logLength()).toBe(before);
  });

  it('never lists, counts or groups OPS issues', async () => {
    const listed = await ok('issue.list', { limit: 100, includeArchived: true }, engKeyActor);
    expect(JSON.stringify(listed)).not.toContain(opsIssue);
    expect(JSON.stringify(listed)).toContain(engIssue);
    const byOps = { field: 'team', op: 'eq', value: ops };
    expect(await ok('issue.count', { filter: byOps }, engKeyActor)).toEqual({ count: 0 });
    const withKey = (await ok('issue.count', {}, engKeyActor)) as { count: number };
    const without = (await ok('issue.count', {}, zoeActor)) as { count: number };
    expect(withKey.count).toBeLessThan(without.count);
    const grouped = (await ok('issue.groupBy', { by: 'priority' }, engKeyActor)) as {
      groups: { count: number }[];
    };
    expect(grouped.groups.reduce((n, g) => n + g.count, 0)).toBe(withKey.count);
  });
});

describe('a member of SEC', () => {
  it('gets, edits, lists and groups SEC issues by identifier and id', async () => {
    expect(await ok('issue.get', { issue: 'SEC-1' }, samActor)).toMatchObject({
      id: secIssue,
      identifier: 'SEC-1',
      labels: [{ name: 'Secret sauce' }],
      // Absolute, on `SURFACE_URL` (D11).
      url: 'https://surface.example.com/issue/SEC-1/rotate-the-leaked-token',
    });
    expect(await ok('issue.update', { issue: secIssue, priority: 2 }, samActor)).toMatchObject({
      priority: 2,
    });
    const listed = await ok('issue.list', { team: 'SEC' }, samActor);
    expect(JSON.stringify(listed)).toContain(secIssue);
    const grouped = await ok('issue.groupBy', { team: 'SEC', by: 'label' }, samActor);
    expect(JSON.stringify(grouped)).toContain('Secret sauce');
  });

  it('may edit a public ENG issue, but not give it a SEC status or label (INV-06)', async () => {
    // A status resolves within the issue's team, so another team's is NOT_FOUND (§6.4).
    const status = await executor.execute(
      'issue.update',
      { issue: engIssue, status: secStatusId },
      samActor,
    );
    expect(status).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    // A label id resolves to any label the actor sees; INV-06 then refuses it (§4.2).
    const label = await executor.execute(
      'issue.update',
      { issue: engIssue, addLabels: [secLabel] },
      samActor,
    );
    expect(label).toMatchObject({
      ok: false,
      error: {
        code: 'INVALID_INPUT',
        message: 'That label belongs to another team. Use a label of ENG or a workspace label.',
      },
    });
    // A status name resolves in the issue's own team (ENG), never in SEC.
    expect(
      await ok('issue.update', { issue: engIssue, status: 'In Progress' }, samActor),
    ).toMatchObject({ status: { name: 'In Progress' } });
  });
});

// ---------------------------------------------------------------------------------------------
// Purge (PLAN-015 S2, SPEC-015 §5.3, E12)

describe('purging a deleted SEC issue', () => {
  it('is NOT_FOUND for an Admin outside SEC, like an issue that doesn’t exist, and writes nothing (E12)', async () => {
    const doomed = uuidv7();
    await ok('issue.create', { id: doomed, team: 'SEC', title: 'Old secret' }, samActor);
    await ok('issue.delete', { issue: doomed }, samActor);
    const before = await logLength();
    const unknown = uuidv7();
    const real = await failure('issue.purge', { issue: doomed }, zoeActor, [doomed]);
    const none = await failure('issue.purge', { issue: unknown }, zoeActor, [unknown]);
    expect(real).toMatchObject({ code: 'NOT_FOUND' });
    expect(real).toEqual(none);
    // SEC's member sees it, but isn't an Admin: the refusal is FORBIDDEN, so the NOT_FOUND above
    // comes from visibility.
    expect(await failure('issue.purge', { issue: doomed }, samActor, [])).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await logLength()).toBe(before);
    const { rowCount } = await h.pool.query('SELECT 1 FROM issues WHERE id = $1', [doomed]);
    expect(rowCount).toBe(1);
  });

  it('never reaches an outsider’s connection, deleted or purged; the job purges it', async () => {
    const at = await head();
    const outsider = connect('outsider', at);
    const member = connect('member', at);
    try {
      const doomed = uuidv7();
      await ok('issue.create', { id: doomed, team: 'SEC', title: 'Doomed secret' }, samActor);
      await ok('issue.delete', { issue: doomed }, samActor);
      // Due for the job (D20): deleted 721 h ago. Test setup, so the unlogged write is harmless:
      // no connection holds the deleted issue.
      await h.pool.query(
        `UPDATE issues SET deleted_at = deleted_at - interval '721 hours' WHERE id = $1`,
        [doomed],
      );
      // The `trash-purge` job runs it as the system actor, which sees every team.
      expect(await ok('issue.purge', { issue: doomed }, systemActor())).toEqual({ purged: true });
      const marker = uuidv7();
      const secMarker = uuidv7();
      await ok('issue.create', { id: marker, team: 'ENG', title: 'Marker' }, anaActor);
      await ok('issue.create', { id: secMarker, team: 'SEC', title: 'Marker' }, samActor);
      await eventually(() => outsider.text().includes(marker) && member.text().includes(secMarker));
      expect(outsider.text()).not.toContain(doomed);
      expect(outsider.text()).not.toContain('Doomed secret');
      // The member got the Issue's D, in SEC's group only.
      expect(member.packets().some((p) => p.a === 'D' && p.m === 'Issue' && p.mid === doomed)).toBe(
        true,
      );
      const { rows } = await h.pool.query<{ groups: string[] }>(
        `SELECT groups FROM sync_log WHERE model = 'Issue' AND model_id = $1 AND action = 'D'`,
        [doomed],
      );
      expect(rows).toEqual([{ groups: [secGroup] }]);
    } finally {
      outsider.close();
      member.close();
    }
  });

  it('is NOT_FOUND for an API key limited to ENG on a deleted OPS issue (E13)', async () => {
    const doomed = uuidv7();
    await ok('issue.create', { id: doomed, team: 'OPS', title: 'Old cert' }, anaActor);
    await ok('issue.delete', { issue: doomed }, anaActor);
    const before = await logLength();
    const unknown = uuidv7();
    const real = await failure('issue.purge', { issue: doomed }, engDestructiveKeyActor, [doomed]);
    const none = await failure('issue.purge', { issue: unknown }, engDestructiveKeyActor, [
      unknown,
    ]);
    expect(real).toMatchObject({ code: 'NOT_FOUND' });
    expect(real).toEqual(none);
    expect(await logLength()).toBe(before);
    // Zoe herself, an Admin of the workspace, may purge it: the key's teams are what hid it.
    expect(await ok('issue.purge', { issue: doomed }, zoeActor)).toEqual({ purged: true });
  });
});

describe('the auto-archive and auto-close jobs in SEC', () => {
  it('archive and close a SEC issue in SEC’s group only, and never reach an outsider’s connection', async () => {
    const at = await head();
    const outsider = connect('outsider', at);
    const member = connect('member', at);
    try {
      const closed = uuidv7();
      const stale = uuidv7();
      await ok(
        'issue.create',
        { id: closed, team: 'SEC', title: 'Old secret', status: 'Done' },
        samActor,
      );
      await ok('issue.create', { id: stale, team: 'SEC', title: 'Stale secret' }, samActor);
      await ok('team.updateAutomations', { team: 'SEC', autoCloseMonths: 6 }, samActor);
      // Due for the jobs: closed and last updated 13 months ago. Test setup, so the unlogged write
      // is harmless: the checks below read the logged `A` and `U` that follow it.
      await h.pool.query(
        `UPDATE issues SET completed_at = now() - interval '13 months',
                           updated_at = now() - interval '13 months'
          WHERE id = $1`,
        [closed],
      );
      // An open issue has no `completed_at` (INV-20), so only its `updated_at` ages.
      await h.pool.query(
        `UPDATE issues SET updated_at = now() - interval '13 months' WHERE id = $1`,
        [stale],
      );
      await ok('issue.autoArchive', { issue: closed }, systemActor());
      await ok('issue.autoClose', { issue: stale }, systemActor());
      const marker = uuidv7();
      const secMarker = uuidv7();
      await ok('issue.create', { id: marker, team: 'ENG', title: 'Marker' }, anaActor);
      await ok('issue.create', { id: secMarker, team: 'SEC', title: 'Marker' }, samActor);
      await eventually(() => outsider.text().includes(marker) && member.text().includes(secMarker));
      for (const text of [closed, stale, 'Old secret', 'Stale secret']) {
        expect(outsider.text(), text).not.toContain(text);
      }
      // The log holds each in SEC's group only (the member's socket takes Issue deltas only for
      // a subscribed team, SPEC-011 §5.7, so what reaches it isn't what this checks).
      const { rows } = await h.pool.query<{ action: string; model_id: string; groups: string[] }>(
        `SELECT action, model_id, groups FROM sync_log
          WHERE model = 'Issue' AND model_id = ANY($1) AND action IN ('A', 'U')
          ORDER BY sync_id DESC LIMIT 2`,
        [[closed, stale]],
      );
      expect(rows.map((r) => r.groups)).toEqual([[secGroup], [secGroup]]);
      expect(rows.map((r) => r.action).sort()).toEqual(['A', 'U']);
    } finally {
      outsider.close();
      member.close();
    }
  });

  it('is an unknown team to an Admin outside SEC: team.updateAutomations writes nothing (E12)', async () => {
    const before = await logLength();
    const real = await failure(
      'team.updateAutomations',
      { team: 'SEC', autoArchiveMonths: 3 },
      zoeActor,
      ['SEC'],
    );
    const none = await failure(
      'team.updateAutomations',
      { team: 'ZZZ', autoArchiveMonths: 3 },
      zoeActor,
      ['ZZZ'],
    );
    expect(real).toMatchObject({ code: 'NOT_FOUND' });
    expect(real).toEqual(none);
    expect(await logLength()).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------
// The Recently deleted list (PLAN-015 S4, SPEC-015 §5.3, AC-10, AC-11, E13)

describe('issue.listDeleted', () => {
  const deletedSec = uuidv7();
  const deletedOps = uuidv7();
  const deletedEng = uuidv7();
  const expiredEng = uuidv7();

  beforeAll(async () => {
    await ok('issue.create', { id: deletedSec, team: 'SEC', title: 'Deleted secret' }, samActor);
    await ok('issue.delete', { issue: deletedSec }, samActor);
    await ok('issue.create', { id: deletedOps, team: 'OPS', title: 'Deleted ops' }, anaActor);
    await ok('issue.delete', { issue: deletedOps }, anaActor);
    await ok('issue.create', { id: deletedEng, team: 'ENG', title: 'Deleted eng' }, anaActor);
    await ok('issue.delete', { issue: deletedEng }, anaActor);
    await ok('issue.create', { id: expiredEng, team: 'ENG', title: 'Expired eng' }, anaActor);
    await ok('issue.delete', { issue: expiredEng }, anaActor);
    // Past its purgeAfter, before the job ran (D6). Test setup, so the unlogged write is harmless:
    // no connection holds the deleted issue.
    await h.pool.query(
      `UPDATE issues SET deleted_at = deleted_at - interval '721 hours' WHERE id = $1`,
      [expiredEng],
    );
  });

  const ids = (page: unknown) => (page as { nodes: { id: string }[] }).nodes.map((node) => node.id);

  for (const [who, actor] of [
    ['a Member', () => anaActor],
    ['an Admin', () => zoeActor],
  ] as const) {
    it(`never lists or counts a SEC issue for ${who} outside SEC, even when a filter asks`, async () => {
      const bySec = { field: 'team', op: 'eq', value: h.teams.sec };
      for (const input of [
        { limit: 100, withTotal: true },
        { filter: bySec, withTotal: true },
      ]) {
        const page = await ok('issue.listDeleted', input, actor());
        const text = JSON.stringify(page);
        expect(text).not.toContain(deletedSec);
        expect(text).not.toContain('Deleted secret');
        expect(text).not.toContain(sam);
        const { totalCount } = page as { totalCount: number };
        expect(totalCount).toBe(ids(page).length);
      }
      const filtered = await ok('issue.listDeleted', { filter: bySec, withTotal: true }, actor());
      expect(filtered).toMatchObject({ nodes: [], totalCount: 0 });
    });

    it(`answers SEC as the team like an unknown team for ${who} outside SEC`, async () => {
      for (const [secRef, unknown] of [
        ['SEC', 'ZZZ'],
        [h.teams.sec, randomUUID()],
      ] as const) {
        const real = await failure('issue.listDeleted', { team: secRef }, actor(), [secRef]);
        const none = await failure('issue.listDeleted', { team: unknown }, actor(), [unknown]);
        expect(real).toMatchObject({ code: 'NOT_FOUND' });
        expect(real).toEqual(none);
      }
    });
  }

  it('lists SEC’s deleted issue for its member (the control), with who deleted it', async () => {
    const page = await ok('issue.listDeleted', { team: 'SEC', limit: 100 }, samActor);
    expect(ids(page)).toContain(deletedSec);
    expect(JSON.stringify(page)).toContain(sam);
  });

  it('lists a Member’s deleted public issues, and leaves one past its purgeAfter out (E13, AC-19)', async () => {
    const page = await ok('issue.listDeleted', { limit: 100 }, anaActor);
    expect(ids(page)).toEqual(expect.arrayContaining([deletedEng, deletedOps]));
    expect(ids(page)).not.toContain(expiredEng);
    // `issue.list` never lists a deleted issue, even with includeArchived.
    const live = await ok('issue.list', { limit: 100, includeArchived: true }, anaActor);
    expect(JSON.stringify(live)).not.toContain(deletedEng);
  });

  it('never lists or counts an OPS issue for an API key limited to ENG (AC-10, E13)', async () => {
    const page = await ok('issue.listDeleted', { limit: 100, withTotal: true }, engKeyActor);
    expect(ids(page)).toContain(deletedEng);
    expect(ids(page)).not.toContain(deletedOps);
    expect((page as { totalCount: number }).totalCount).toBe(ids(page).length);
    const real = await failure('issue.listDeleted', { team: 'OPS' }, engKeyActor, ['OPS']);
    const none = await failure('issue.listDeleted', { team: 'ZZZ' }, engKeyActor, ['ZZZ']);
    expect(real).toMatchObject({ code: 'NOT_FOUND' });
    expect(real).toEqual(none);
  });
});

// PLAN-011 S8 (permissions.md §5, "`A` and `V` frames"): an archive and a restore of an issue go
// out as `A` and `V` with the whole row, like `I` and `U`, and the row's groups cut to the
// connection's: a public issue Ana created and Sam is assigned names neither user's group to the
// other. A SEC issue's archive and restore reach SEC's member only.
describe('A and V frames of issues', () => {
  it('carry the full row with its groups cut to the connection’s, and a SEC restore never reaches an outsider', async () => {
    const issueModel = registry.models.find((m) => m.name === 'Issue');
    if (issueModel === undefined) throw new Error('No Issue model');
    const fields = [...new Set(['id', ...Object.keys(issueModel.def.fields)])].sort();
    const at = await head();
    const outsider = connect('outsider', at);
    const member = connect('member', at);
    try {
      const shared = uuidv7();
      const secret = uuidv7();
      await ok(
        'issue.create',
        { id: shared, team: 'ENG', title: 'Shared work', status: 'Done', assignee: sam },
        anaActor,
      );
      await ok(
        'issue.create',
        { id: secret, team: 'SEC', title: 'Restored secret', status: 'Done' },
        samActor,
      );
      // Due for the job: completed 13 months ago. Test setup, so the unlogged write is harmless:
      // the checks below read the logged `A` and `V` that follow it.
      await h.pool.query(
        `UPDATE issues SET completed_at = now() - interval '13 months',
                           updated_at = now() - interval '13 months'
          WHERE id = ANY($1)`,
        [[shared, secret]],
      );
      await ok('issue.autoArchive', { issue: shared }, systemActor());
      await ok('issue.autoArchive', { issue: secret }, systemActor());
      await ok('issue.restore', { issue: shared }, anaActor);
      await ok('issue.restore', { issue: secret }, samActor);
      const marker = uuidv7();
      const secMarker = uuidv7();
      await ok('issue.create', { id: marker, team: 'ENG', title: 'Marker' }, anaActor);
      await ok('issue.create', { id: secMarker, team: 'SEC', title: 'Marker' }, samActor);
      await eventually(() => outsider.text().includes(marker) && member.text().includes(secMarker));

      const frames = (packets: readonly DeltaPacket[], id: string) =>
        packets.flatMap((p) =>
          (p.a === 'A' || p.a === 'V') && p.m === 'Issue' && p.d.id === id ? [p] : [],
        );
      // Ana through `team:ENG` and her own group, Sam through his `user:` group (he follows SEC).
      for (const [connection, own, other] of [
        [outsider, ana, sam],
        [member, sam, ana],
      ] as const) {
        const got = frames(connection.packets(), shared);
        expect(got.map((p) => p.a)).toEqual(['A', 'V']);
        for (const p of got) {
          expect(Object.keys(p.d).sort()).toEqual(fields);
          expect(p.d['title']).toBe('Shared work');
          expect(p.d['groups']).toContain(`user:${own}`);
          expect(p.d['groups']).not.toContain(`user:${other}`);
        }
      }
      expect(frames(member.packets(), secret).map((p) => p.a)).toEqual(['A', 'V']);
      expect(outsider.text()).not.toContain(secret);
      expect(outsider.text()).not.toContain('Restored secret');
      const { rows } = await h.pool.query<{ action: string; groups: string[] }>(
        `SELECT action, groups FROM sync_log
          WHERE model = 'Issue' AND model_id = $1 AND action IN ('A', 'V') ORDER BY sync_id`,
        [secret],
      );
      expect(rows).toEqual([
        { action: 'A', groups: [secGroup] },
        { action: 'V', groups: [secGroup] },
      ]);
    } finally {
      outsider.close();
      member.close();
    }
  });
});

// PLAN-020 S8 (SPEC-020 §6, AC-22; permissions.md §5, the paging case of AC-14; not held, plans
// README §6): `issue.list` with `orderBy: estimate` over a database where private SEC's issues have
// estimates between the visible ones. As a Member outside SEC and as an API key limited to ENG, the
// pages, `totalCount` and every cursor are those of the visible rows alone, so a hidden estimate
// neither moves a row nor shows in a cursor. The visible order is recomputed here in JavaScript
// (estimate descending, nulls last, id ascending). Has not run: tests are paused.
describe('issue.list ordered by estimate with SEC issues between visible ones', () => {
  const secIds: string[] = [];

  beforeAll(async () => {
    // Visible estimates 8, 5, 3, 3, 0 and none; SEC's 9, 6, 4, 3, 0 and none lie between them.
    const plan: [string, 'ENG' | 'SEC', number | null][] = [
      ['v8', 'ENG', 8],
      ['s9', 'SEC', 9],
      ['v5', 'ENG', 5],
      ['s6', 'SEC', 6],
      ['s4', 'SEC', 4],
      ['v3a', 'ENG', 3],
      ['s3', 'SEC', 3],
      ['v3b', 'ENG', 3],
      ['v0', 'ENG', 0],
      ['s0', 'SEC', 0],
      ['vnone', 'ENG', null],
      ['snone', 'SEC', null],
    ];
    for (const [title, team, estimate] of plan) {
      const id = uuidv7();
      await ok(
        'issue.create',
        { id, team, title: `Estimate order ${title}` },
        team === 'SEC' ? samActor : anaActor,
      );
      // The repo writes the estimate: no scale is on for these teams, and only the order matters.
      await transaction((repo) =>
        repo.updateWhere('Issue', [id], { estimate }, { touchUpdatedAt: false }),
      );
      if (team === 'SEC') secIds.push(id);
    }
  });

  interface Page {
    nodes: { id: string }[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    totalCount?: number;
  }

  async function walk(actor: Actor, limit: number, first?: string) {
    const pages: Page[] = [];
    let cursor = first;
    for (;;) {
      const page = (await ok(
        'issue.list',
        {
          orderBy: { field: 'estimate', direction: 'desc' },
          limit,
          includeArchived: true,
          withTotal: true,
          ...(cursor === undefined ? {} : { cursor }),
        },
        actor,
      )) as Page;
      pages.push(page);
      if (!page.pageInfo.hasNextPage || page.pageInfo.endCursor === null) return pages;
      cursor = page.pageInfo.endCursor;
    }
  }

  /** Every issue of these teams, ordered as the spec says, read straight from the table. */
  async function expectedOrder(teamIds: string[]) {
    const { rows } = await h.pool.query<{ id: string; estimate: number | null }>(
      `SELECT id, estimate FROM issues WHERE deleted_at IS NULL AND team_id = ANY($1::uuid[])`,
      [teamIds],
    );
    return rows.sort((a, b) => {
      if (a.estimate === null || b.estimate === null) {
        if (a.estimate !== b.estimate) return a.estimate === null ? 1 : -1;
      } else if (a.estimate !== b.estimate) return b.estimate - a.estimate;
      return a.id < b.id ? -1 : 1;
    });
  }

  const cursorOf = (key: number | null, id: string) =>
    Buffer.from(JSON.stringify({ f: 'estimate', d: 'desc', k: key, i: id })).toString('base64url');

  for (const [who, actor, teams] of [
    ['a Member outside SEC', () => anaActor, () => [h.teams.eng, ops]],
    ['an API key limited to ENG', () => engKeyActor, () => [h.teams.eng]],
  ] as const) {
    it(`pages, counts and cursors for ${who} are those of the visible issues alone`, async () => {
      const expected = await expectedOrder(teams());
      for (const limit of [1, 2, 3, 100]) {
        const pages = await walk(actor(), limit);
        const ids = pages.flatMap((p) => p.nodes.map((n) => n.id));
        // No skip and no repeat: exactly the visible rows, in the spec's order.
        expect(ids, `limit ${limit}`).toEqual(expected.map((r) => r.id));
        expect(ids.filter((id) => secIds.includes(id))).toEqual([]);
        for (const page of pages) {
          expect(page.totalCount).toBe(expected.length);
          // A cursor names the last row of its page, never a row the actor can't see.
          const cursor = page.pageInfo.endCursor;
          if (cursor !== null) {
            const { i } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
              i: string;
            };
            expect(page.nodes.at(-1)?.id).toBe(i);
            expect(secIds).not.toContain(i);
          }
        }
      }
    });

    it(`treats a cursor forged from a SEC issue like any other key and id for ${who}`, async () => {
      const expected = await expectedOrder(teams());
      // SEC's issues in creation order: estimates 9, 6, 4, 3, 0 and none.
      for (const [key, secId] of [
        [4, secIds[2] ?? ''],
        [3, secIds[3] ?? ''],
        [0, secIds[4] ?? ''],
        [null, secIds[5] ?? ''],
      ] as const) {
        const pages = await walk(actor(), 2, cursorOf(key, secId));
        const ids = pages.flatMap((p) => p.nodes.map((n) => n.id));
        // It only filters visible rows: those after (key, id) in the order, and none of SEC's.
        const after = expected.filter((r) => {
          if (key === null) return r.estimate === null && r.id > secId;
          if (r.estimate === null) return true;
          return r.estimate < key || (r.estimate === key && r.id > secId);
        });
        expect(ids).toEqual(after.map((r) => r.id));
      }
    });
  }
});
