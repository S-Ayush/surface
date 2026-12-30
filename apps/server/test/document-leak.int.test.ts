// PLAN-043 S3, SPEC-043 §5.4 items 1, 2, 4 and 6: canary titles, bodies and addresses in a private
// team and in a private project, asked for by a non-member and by a key limited to another team.
// Favorites (item 5) and search (item 3) join with S6 and S7.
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
/** The private project's files: one a document of it claims, one its overview owns. */
const projectFile = uuidv7();
const overviewFile = uuidv7();
/** Rows of the public team, for a key limited to another one. */
const inPublic = { document: uuidv7(), link: uuidv7(), file: uuidv7() };
/** Rows of a public project of that team: a key reaches them only through `project_teams`. */
const inPublicProject = { document: uuidv7(), link: uuidv7(), file: uuidv7() };
/** A second private project, which the last test makes public. */
const goingPublic = { document: uuidv7(), link: uuidv7(), file: uuidv7() };
const ownerId = randomUUID();
const outsiderId = randomUUID();

let h: ExecutorHarness;
let executor: Executor;
let owner: Actor;
let outsider: Actor;
let outsideAdmin: Actor;
let key: Actor;
let otherKey: Actor;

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
  otherKey = actorFor(
    { id: ownerId, memberships, publicTeams: [h.teams.eng] },
    {
      kind: 'api',
      apiKey: {
        id: randomUUID(),
        permissions: null,
        teamIds: [h.teams.sec],
        allowDestructive: true,
      } satisfies ApiKeyScope,
    },
  );
  // Uploads nobody owns yet: the documents below claim them.
  const files = [fileId, projectFile, overviewFile, inPublic.file, goingPublic.file];
  files.push(inPublicProject.file);
  for (const [n, id] of files.entries()) {
    await h.pool.query(
      `INSERT INTO files (id, storage_key, purpose, name, mime_type, size, uploader_id)
       VALUES ($1, $2, 'inline', $3, 'image/png', 1, $4)`,
      [id, `sha256/aa/bb/aabb${String(n).repeat(60)}`, `${CANARY}.png`, ownerId],
    );
  }
  const image = (id: string) => `![x](/files/${id})`;
  await ok('project.create', { name: `${CANARY} project`, team: 'SEC' }, owner);
  // No operation claims a file for an overview yet (PLAN-045 S5).
  await h.pool.query(
    `UPDATE files SET project_id = (SELECT id FROM projects WHERE name = $2) WHERE id = $1`,
    [overviewFile, `${CANARY} project`],
  );
  for (const [at, scope, file] of [
    [inTeam, { team: 'SEC' }, fileId],
    [inProject, { project: `${CANARY} project` }, projectFile],
  ] as const) {
    await ok(
      'document.create',
      {
        id: at.document,
        ...scope,
        title: `${CANARY} title`,
        body: `${CANARY} body ${image(file)}`,
      },
      owner,
    );
    await ok(
      'resourceLink.create',
      { id: at.link, ...scope, url: `https://example.com/${CANARY}` },
      owner,
    );
  }
  await ok('project.create', { name: 'Opening later', team: 'SEC' }, owner);
  await ok('project.create', { name: 'Open work', team: 'ENG' }, owner);
  for (const [at, scope] of [
    [inPublic, { team: 'ENG' }],
    [goingPublic, { project: 'Opening later' }],
    [inPublicProject, { project: 'Open work' }],
  ] as const) {
    await ok(
      'document.create',
      { id: at.document, ...scope, title: `Notes ${at.document}`, body: image(at.file) },
      owner,
    );
    await ok(
      'resourceLink.create',
      { id: at.link, ...scope, url: 'https://example.com/open' },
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

async function served(actor: Actor, file: string): Promise<boolean> {
  const reader = fileReaderOf(actor);
  return reader !== undefined && (await visibleFile(h.pool, file, reader)) !== undefined;
}

const secretIds = [inTeam.document, inTeam.link, inProject.document, inProject.link];

it('shows the member everything, so the absences below mean something', async () => {
  for (const at of [inTeam, inProject]) {
    expect(JSON.stringify(await ok('document.get', { document: at.document }, owner))).toContain(
      CANARY,
    );
  }
  for (const streamed of [await bootstrapped(owner), await logged(owner)]) {
    for (const id of secretIds) expect(streamed).toContain(id);
  }
  expect(await content(owner)).toContain(`${CANARY} body`);
  for (const file of [fileId, projectFile, overviewFile]) {
    expect(await served(owner, file)).toBe(true);
  }
  const access = presenceAccess(h.pool, syncRegistry({ includeFixtures: false }));
  for (const subject of parents()) expect(await access([ownerId], subject)).toEqual([ownerId]);
});

describe.each([
  ['a non-member', () => outsider],
  ['an Admin who is not a member', () => outsideAdmin],
])('sync, presence and files for %s (SPEC-043 §5.4 items 1 and 4)', (_who, actor) => {
  it.each([
    ['bootstrap', bootstrapped],
    ['content', content],
    ['sync_log', logged],
  ])('streams nothing of theirs in %s', async (_path, read) => {
    const streamed = await read(actor());
    expect(streamed).not.toContain(CANARY);
    for (const id of secretIds) expect(streamed).not.toContain(id);
  });

  it('names them present on none of the documents', async () => {
    const access = presenceAccess(h.pool, syncRegistry({ includeFixtures: false }));
    for (const subject of parents()) expect(await access([outsiderId], subject)).toEqual([]);
  });

  it.each([
    ['team document', fileId],
    ['project document', projectFile],
    ['project overview', overviewFile],
  ])('serves no file of a %s, and lets no document name it', async (_owner, file) => {
    expect(await served(actor(), file)).toBe(false);
    const result = await executor.execute(
      'document.create',
      { title: 'mine', body: `![x](/files/${file})` },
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

  it('words the refusal as it does for an id that doesn’t exist', async () => {
    const refusal = async (operation: string, input: Record<string, unknown>) => {
      const result = await executor.execute(operation, input, actor());
      if (result.ok) throw new Error(`${operation} was let through`);
      const id = String(input['document'] ?? input['link']);
      const { correlationId: _each, ...error } = result.error as unknown as Record<string, unknown>;
      return JSON.stringify(error).replaceAll(id, '<id>');
    };
    for (const [operation, input] of [
      ['document.get', { document: inTeam.document }],
      ['document.update', { document: inProject.document, title: 'x' }],
      ['resourceLink.update', { link: inTeam.link, title: 'x' }],
      ['resourceLink.delete', { link: inProject.link }],
    ] as const) {
      const field = 'document' in input ? 'document' : 'link';
      expect(await refusal(operation, input), operation).toBe(
        await refusal(operation, { ...input, [field]: uuidv7() }),
      );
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

describe('a key limited to another team, against a public team’s rows (SPEC-043 §5.3)', () => {
  it('finds, changes, lists and is served none of them', async () => {
    for (const [operation, input] of [
      ['document.get', { document: inPublic.document }],
      ['document.get', { document: `Notes ${inPublic.document}` }],
      ['document.update', { document: inPublic.document, title: 'x' }],
      ['document.delete', { document: inPublic.document }],
      ['resourceLink.update', { link: inPublic.link, title: 'x' }],
      ['resourceLink.delete', { link: inPublic.link }],
    ] as const) {
      const result = await executor.execute(operation, input, otherKey);
      expect(result, operation).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    }
    expect(JSON.stringify(await ok('document.list', {}, otherKey))).not.toContain(
      inPublic.document,
    );
    expect(await served(otherKey, inPublic.file)).toBe(false);
    // The same rows are the workspace's for the person whose key it is.
    expect(JSON.stringify(await ok('document.list', {}, owner))).toContain(inPublic.document);
    expect(await served(owner, inPublic.file)).toBe(true);
    // And the key is not simply blind: it reads its own team's file.
    expect(await served(otherKey, fileId)).toBe(true);
  });

  it('reaches a public project’s document only when its team takes part in the project', async () => {
    const { document, link, file } = inPublicProject;
    for (const [operation, input] of [
      ['document.get', { document }],
      ['document.get', { document: `Notes ${document}` }],
      ['document.update', { document, title: 'x' }],
      ['document.delete', { document }],
      ['resourceLink.update', { link, title: 'x' }],
      ['resourceLink.delete', { link }],
    ] as const) {
      const result = await executor.execute(operation, input, otherKey);
      expect(result, operation).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    }
    expect(JSON.stringify(await ok('document.list', {}, otherKey))).not.toContain(document);
    expect(await served(otherKey, file)).toBe(false);
    // `key` is limited to ENG, the project's team.
    await ok('document.get', { document }, key);
    await ok('document.get', { document: `Notes ${document}` }, key);
    expect(JSON.stringify(await ok('document.list', {}, key))).toContain(document);
    expect(await served(key, file)).toBe(true);
  });
});

describe('making a private project public (SPEC-043 §5.1, AC-4)', () => {
  it('shows its documents, links and files to everyone, none of them marked as edited', async () => {
    const stamps = async () =>
      (
        await h.pool.query<{ at: string }>(
          `SELECT updated_at::text AS at FROM documents WHERE id = $1
           UNION ALL SELECT updated_at::text FROM document_content WHERE id = $1
           UNION ALL SELECT updated_at::text FROM resource_links WHERE id = $2`,
          [goingPublic.document, goingPublic.link],
        )
      ).rows.map((row) => row.at);
    const ids = [goingPublic.document, goingPublic.link];
    const hidden = async (read: (actor: Actor) => Promise<string>) => {
      const streamed = await read(outsider);
      return ids.every((id) => !streamed.includes(id));
    };
    expect(await hidden(bootstrapped)).toBe(true);
    expect(await hidden(logged)).toBe(true);
    expect(await served(outsider, goingPublic.file)).toBe(false);
    const before = await stamps();
    expect(before).toHaveLength(3);

    const admin = actorFor({
      id: ownerId,
      role: 'admin',
      memberships: [{ teamId: h.teams.sec, private: true }],
      publicTeams: [h.teams.eng],
    });
    await ok(
      'project.addTeam',
      { project: 'Opening later', team: 'ENG', confirmPublic: true },
      admin,
    );

    for (const read of [bootstrapped, logged]) {
      const streamed = await read(outsider);
      for (const id of ids) expect(streamed).toContain(id);
    }
    await ok('document.get', { document: goingPublic.document }, outsider);
    expect(await served(outsider, goingPublic.file)).toBe(true);
    expect(await stamps()).toEqual(before);
  });
});
