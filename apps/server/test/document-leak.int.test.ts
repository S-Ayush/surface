// PLAN-043 S3, SPEC-043 §5.4 items 1, 2, 4 and 6: canary titles, bodies and addresses in a private
// team and in a private project, asked for by a non-member and by a key limited to another team.
// The migration is pending (PLAN-043 S1 As built), so `pnpm test:int` cannot pass until it lands.
// Run 2026-12-30 against a probe database with the tables added by hand. Favorites (item 5) and
// search (item 3) join with S6 and S7.
import { randomUUID } from 'node:crypto';
import { visibleGroups, type Actor, type ApiKeyScope } from '@surface/domain';
import { contentParent } from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { fileReaderOf, visibleFile } from '../src/files/store.js';
import { notificationsAfterOperation } from '../src/notifications/after-operation.js';
import { bootstrapFrames } from '../src/sync/bootstrap.js';
import { contentFrames } from '../src/sync/content.js';
import { presenceAccess } from '../src/sync/presence.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

const CANARY = 'canary-7f3a';
const inTeam = { document: uuidv7(), link: uuidv7() };
const inProject = { document: uuidv7(), link: uuidv7() };
const fileId = uuidv7();
const ownerId = randomUUID();
const outsiderId = randomUUID();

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
  // The harness has ENG (public) and SEC (private). The owner is in SEC, the outsider is not.
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ownerId, 'ana'],
      [outsiderId, 'bob'],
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
    await repo.insert('TeamMembership', {
      id: randomUUID(),
      teamId: h.teams.sec,
      userId: ownerId,
      syncGroups: [],
    });
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  // The server's post-handler check, which drops the notifications of what someone loses.
  executor = testExecutor(h.pool, { checks: [notificationsAfterOperation] }).executor;
  const memberships = [{ teamId: h.teams.sec, private: true }];
  owner = actorFor({ id: ownerId, memberships, publicTeams: [h.teams.eng] });
  outsider = actorFor({ id: outsiderId, publicTeams: [h.teams.eng] });
  outsideAdmin = actorFor({ id: outsiderId, role: 'admin', publicTeams: [h.teams.eng] });
  key = actorFor(
    { id: ownerId, memberships },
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
  // An image of a private document: claimed by the team document below.
  await h.pool.query(
    `INSERT INTO files (id, storage_key, purpose, name, mime_type, size, uploader_id)
     VALUES ($1, $2, 'inline', $3, 'image/png', 1, $4)`,
    [fileId, `sha256/aa/bb/aabb${'0'.repeat(60)}`, `${CANARY}.png`, ownerId],
  );
  await ok('project.create', { name: `${CANARY} project`, team: 'SEC' }, owner);
  for (const [at, scope] of [
    [inTeam, { team: 'SEC' }],
    [inProject, { project: `${CANARY} project` }],
  ] as const) {
    await ok(
      'document.create',
      {
        id: at.document,
        ...scope,
        title: `${CANARY} title`,
        body: at === inTeam ? `${CANARY} body ![x](/files/${fileId})` : `${CANARY} body`,
      },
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

const parents = () => [inTeam, inProject].map((at) => contentParent('document', at.document));

/** Every synced row a full bootstrap streams to someone with these groups. */
async function bootstrapped(actor: Actor): Promise<string> {
  const frames: unknown[] = [];
  for await (const frame of bootstrapFrames({
    pool: h.pool,
    registry: syncRegistry({ includeFixtures: false }),
    groups: visibleGroups(actor),
    now: () => new Date(),
  })) {
    frames.push(frame);
  }
  return JSON.stringify(frames);
}

const content = async (actor: Actor) =>
  JSON.stringify(
    await contentFrames({
      pool: h.pool,
      registry: syncRegistry({ includeFixtures: false }),
      actor,
      parents: parents(),
    }),
  );

/** The `sync_log` entries a socket or a catch-up of these groups would be sent. */
async function logged(actor: Actor): Promise<string> {
  const { rows } = await h.pool.query(
    `SELECT model, model_id, data FROM sync_log WHERE groups && $1::text[]`,
    [visibleGroups(actor)],
  );
  return JSON.stringify(rows);
}

const secretIds = [inTeam.document, inTeam.link, inProject.document, inProject.link];

it('shows the member everything, so the absences below mean something', async () => {
  for (const at of [inTeam, inProject]) {
    expect(JSON.stringify(await ok('document.get', { document: at.document }, owner))).toContain(
      CANARY,
    );
  }
  const streamed = (await bootstrapped(owner)) + (await logged(owner));
  for (const id of secretIds) expect(streamed).toContain(id);
  expect(await content(owner)).toContain(`${CANARY} body`);
  const reader = fileReaderOf(owner);
  expect(reader && (await visibleFile(h.pool, fileId, reader))).toBeDefined();
  const access = presenceAccess(h.pool, syncRegistry({ includeFixtures: false }));
  for (const subject of parents()) expect(await access([ownerId], subject)).toEqual([ownerId]);
});

describe.each([
  ['a non-member', () => outsider],
  ['an Admin who is not a member', () => outsideAdmin],
])('sync, presence and files for %s (SPEC-043 §5.4 items 1 and 4)', (_who, actor) => {
  it('streams no row, body or log entry of theirs', async () => {
    const streamed =
      (await bootstrapped(actor())) + (await content(actor())) + (await logged(actor()));
    expect(streamed).not.toContain(CANARY);
    for (const id of secretIds) expect(streamed).not.toContain(id);
  });

  it('names them present on none of the documents', async () => {
    const access = presenceAccess(h.pool, syncRegistry({ includeFixtures: false }));
    for (const subject of parents()) expect(await access([outsiderId], subject)).toEqual([]);
  });

  it('serves no file of theirs, and lets no document name it', async () => {
    const reader = fileReaderOf(actor());
    expect(reader && (await visibleFile(h.pool, fileId, reader))).toBeUndefined();
    const result = await executor.execute(
      'document.create',
      { title: 'mine', body: `![x](/files/${fileId})` },
      actor(),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });
});

describe.each([
  ['a non-member', () => outsider],
  ['an Admin who is not a member', () => outsideAdmin],
  ['a key limited to another team', () => key],
])('the operations for %s (SPEC-043 §5.4 item 2)', (_who, actor) => {
  const cases = (): (readonly [string, object])[] => [
    ...[inTeam, inProject].flatMap((at) => [
      ['document.get', { document: at.document }] as const,
      ['document.update', { document: at.document, title: 'x' }] as const,
      ['document.updateBody', { document: at.document, baseVersion: 1, body: 'x' }] as const,
      ['document.delete', { document: at.document }] as const,
      ['document.restore', { document: at.document }] as const,
      ['resourceLink.update', { link: at.link, title: 'x' }] as const,
      ['resourceLink.delete', { link: at.link }] as const,
    ]),
    ['document.get', { document: `${CANARY} title` }],
    ['document.list', { team: 'SEC' }],
    ['document.list', { project: `${CANARY} project` }],
    ['document.create', { team: 'SEC' }],
    ['document.create', { project: `${CANARY} project` }],
    ['resourceLink.create', { team: 'SEC', url: 'https://example.com' }],
    ['resourceLink.create', { project: `${CANARY} project`, url: 'https://example.com' }],
    ['project.get', { project: `${CANARY} project` }],
  ];

  it('gets NOT_FOUND from every operation, by id and by title', async () => {
    for (const [operation, input] of cases()) {
      const result = await executor.execute(operation, input, actor());
      expect(result, operation).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    }
  });

  it('lists nothing of theirs', async () => {
    for (const input of [{}, { deleted: true }]) {
      expect(JSON.stringify(await ok('document.list', input, actor()))).not.toContain(CANARY);
    }
  });
});

it('keeps titles, bodies and addresses out of the events (§5.4 item 6)', async () => {
  const { rows } = await h.pool.query(
    `SELECT * FROM event_outbox WHERE type LIKE 'document.%' OR type LIKE 'resource_link.%'`,
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(JSON.stringify(rows)).not.toContain(CANARY);
});

describe('the inbox and a private document (SPEC-043 §6.1, SPEC-040)', () => {
  const formerId = randomUUID();

  /** Writes rows the way the repo does, so they are logged and grouped. */
  async function write(work: (repo: ReturnType<typeof syncRepo>) => Promise<unknown>) {
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
      await work(repo);
      await repo.flush({});
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }

  const notify = (userId: string) =>
    write((repo) =>
      repo.insert('Notification', {
        id: uuidv7(),
        userId,
        groupKey: `document:${inTeam.document}`,
        issueId: null,
        projectId: null,
        documentId: inTeam.document,
        type: 'mentioned',
        actorId: ownerId,
        commentId: null,
        entries: [],
        eventCount: 1,
        lastEventAt: new Date(),
        readAt: null,
        snoozedUntil: null,
      }),
    );

  const rowsOf = async (userId: string) =>
    (await h.pool.query('SELECT 1 FROM notifications WHERE user_id = $1', [userId])).rowCount;

  it('names no document to someone who can’t see it, even with a row left over', async () => {
    await notify(outsiderId);
    expect(await ok('notification.list', {}, outsider)).toMatchObject({ nodes: [] });
  });

  it('drops the row of a member who is removed from the team', async () => {
    await write(async (repo) => {
      await repo.insert('User', {
        id: formerId,
        email: 'cat@example.com',
        name: 'cat',
        displayName: 'cat',
        role: 'member',
        syncGroups: [],
      });
      await repo.insert('TeamMembership', {
        id: randomUUID(),
        teamId: h.teams.sec,
        userId: formerId,
        syncGroups: [],
      });
    });
    await notify(formerId);
    const memberships = [{ teamId: h.teams.sec, private: true }];
    const former = actorFor({ id: formerId, memberships, publicTeams: [h.teams.eng] });
    expect(JSON.stringify(await ok('notification.list', {}, former))).toContain(CANARY);
    const admin = actorFor({
      id: ownerId,
      role: 'admin',
      memberships,
      publicTeams: [h.teams.eng],
    });
    await ok('team.removeMember', { team: 'SEC', user: 'cat@example.com' }, admin);
    expect(await rowsOf(formerId)).toBe(0);
  });
});
