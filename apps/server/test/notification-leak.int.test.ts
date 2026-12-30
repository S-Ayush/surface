// SPEC-040 AC-8, AC-9, AC-10, E-1, E-11, E-12, E-14 and AC-16's invisible case (permissions §5;
// PLAN-040 S1–S4). Sam and Pat are in private SEC; Ana is not. Through the real operations and
// fan-out, on Postgres:
// - fan-out writes only for people who can see the issue when it runs, in either commit order;
// - leaving SEC, or an issue moving into SEC, removes the rows in the same transaction, and
//   rejoining brings no notification back;
// - `sync_log` holds Notification and Subscription rows under their owner's `user:` group only,
//   with no title or comment text;
// - another user's notification id answers like an unknown one, and `issue.lookup` leaves an
//   invisible issue out like an unknown one;
// - `notification.list` returns and pages over only the actor's own rows of records they see, a
//   limited key's included, and bootstrap and catch-up carry nobody else's;
// - a private project notifies only its members, and deleting an issue removes its rows;
// - the email digest reads access when it sends (§6.1): a row left over from a team the person is
//   no longer in is not mailed, one already queued included.
import { randomUUID } from 'node:crypto';
import { systemActor, userGroup, type Actor } from '@surface/domain';
import { decodeBootstrapFrame, NdjsonDecoder, type BootstrapFrame } from '@surface/sync-protocol';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { notifications } from '../src/db/schema/index.js';
import type { Executor } from '../src/executor/execute.js';
import { arrivedSince, digestComposer } from '../src/handlers/notifications/digest-content.js';
import type { EmailJob } from '../src/mail/job.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { notificationsAfterOperation } from '../src/notifications/after-operation.js';
import { pgSyncLogSource } from '../src/sync/hub-source.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, headerActor, testConfig } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let anaActor: Actor;
let samActor: Actor;
let patActor: Actor;
let app: FastifyInstance;
const actors: Record<string, Actor> = {};
const digests: EmailJob[] = [];

const ana = randomUUID(); // ENG only
const sam = randomUUID(); // SEC
const pat = randomUUID(); // SEC
const SECRET = 'Leaked signing key report';

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result;
}

/** Runs the fan-out for every event not yet handled, oldest first, as the job would. */
async function fanOut(): Promise<void> {
  const { rows } = await h.pool.query<{ id: string }>(
    'SELECT id FROM event_outbox WHERE notified_at IS NULL ORDER BY id',
  );
  for (const { id } of rows) await ok('notification.fanOut', { event: id }, systemActor());
}

async function rowsOf(table: 'notifications' | 'subscriptions', userId: string, issue: string) {
  const { rows } = await h.pool.query<{ id: string }>(
    `SELECT id FROM ${table} WHERE user_id = $1 AND issue_id = $2`,
    [userId, issue],
  );
  return rows.length;
}

/** A SEC issue Ana created nothing on, assigned to Pat, with Sam's comment on it. */
async function secIssue(): Promise<string> {
  const id = uuidv7();
  await ok('issue.create', { id, team: 'SEC', title: SECRET, assignee: pat }, samActor);
  await ok('comment.create', { issue: id, body: `${SECRET}: rotate it` }, samActor);
  return id;
}

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [ana, 'ana'],
      [sam, 'sam'],
      [pat, 'pat'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        // Sam is an Admin, so he may change SEC's members.
        role: name === 'sam' ? 'admin' : 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, ana],
      [h.teams.eng, sam],
      [h.teams.sec, sam],
      [h.teams.sec, pat],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const publicTeams = [h.teams.eng];
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    role: 'admin',
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams,
  });
  patActor = actorFor({
    id: pat,
    memberships: [{ teamId: h.teams.sec, private: true }],
    publicTeams,
  });
  Object.assign(actors, { ana: anaActor, pat: patActor });
  executor = testExecutor(h.pool, {
    checks: [notificationsAfterOperation],
    email: {
      enabled: true,
      enqueue: (_client, email) => {
        digests.push(email);
        return Promise.resolve(true);
      },
    },
  }).executor;

  const config = testConfig();
  const lifecycle = new Lifecycle();
  app = await buildApp({
    config,
    lifecycle,
    logger: createLogger(config, captureLogs().stream),
    sync: {
      pool: h.pool,
      registry: syncRegistry({ includeFixtures: true }),
      resolveActor: headerActor(actors),
    },
  });
  lifecycle.markReady();
});
afterAll(async () => {
  await app?.close();
  await h?.close();
});

interface Listed {
  nodes: {
    id: string;
    issue: { id: string; title: string } | null;
    project: { id: string; name: string } | null;
  }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

const list = async (actor: Actor, input: object = {}): Promise<Listed> =>
  (await ok('notification.list', { limit: 100, ...input }, actor)) as Listed;

/** Every page of one, so a hidden row that is paged over shows as a short or empty page. */
async function pages(actor: Actor): Promise<string[][]> {
  const out: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = await list(actor, { limit: 1, ...(cursor === undefined ? {} : { cursor }) });
    out.push(page.nodes.map((node) => node.id));
    cursor = page.pageInfo.hasNextPage ? (page.pageInfo.endCursor ?? undefined) : undefined;
  } while (cursor !== undefined);
  return out;
}

/** A row the fan-out would never write: what the queries must still keep from its owner. */
async function forge(userId: string, record: { issue?: string; project?: string }) {
  const id = uuidv7();
  const key = record.issue === undefined ? `project:${record.project}` : `issue:${record.issue}`;
  await h.pool.query(
    `INSERT INTO notifications (id, user_id, group_key, issue_id, project_id, type, entries,
       event_count, last_event_at, sync_groups)
     VALUES ($1, $2, $3, $4, $5, 'mentioned', '[]', 1, now(), ARRAY[$6])`,
    [id, userId, key, record.issue ?? null, record.project ?? null, userGroup(userId)],
  );
  return id;
}

const clearInboxes = () => h.pool.query('DELETE FROM notifications');

const head = async (): Promise<number> => {
  const { rows } = await h.pool.query<{ head: string }>(
    'SELECT last_sync_id AS head FROM sync_state',
  );
  return Number(rows[0]?.head);
};

async function bootstrapped(name: 'ana' | 'pat'): Promise<{ m: string; userId: unknown }[]> {
  const res = await app.inject({
    url: `/sync/bootstrap?userId=${actors[name]?.userId ?? ''}`,
    headers: { 'x-test-actor': name },
  });
  expect(res.statusCode).toBe(200);
  const decoder = new NdjsonDecoder();
  return [...decoder.push(new Uint8Array(res.rawPayload)), ...decoder.end()]
    .map(decodeBootstrapFrame)
    .filter((f): f is Extract<BootstrapFrame, { t: 'row' }> => f.t === 'row')
    .filter((f) => f.m === 'Notification' || f.m === 'Subscription')
    .map((f) => ({ m: f.m, userId: f.d.userId }));
}

async function caughtUp(actor: Actor, since: number) {
  const source = pgSyncLogSource({
    pool: h.pool,
    listenClient: () => new pg.Client({ connectionString: h.db.url }),
  });
  const out: { model: string; data: unknown }[] = [];
  const request = { since, upTo: await head(), groups: actor.groups };
  for await (const event of source.catchUp({ ...request, clientId: uuidv7(), pageSize: 500 })) {
    if (event.t !== 'rows') throw new Error(`catch-up answered ${event.t}`);
    for (const row of event.rows) out.push({ model: row.model, data: row.data });
  }
  return out.filter((row) => row.model === 'Notification' || row.model === 'Subscription');
}

describe('notifications of a private team', () => {
  it('writes nothing for someone outside, even with a stale subscription row (E-14)', async () => {
    const issue = await secIssue();
    await h.pool.query(
      `INSERT INTO subscriptions (id, user_id, issue_id, reason, active, sync_groups)
       VALUES ($1, $2, $3, 'mention', true, ARRAY[$4])`,
      [uuidv7(), ana, issue, userGroup(ana)],
    );
    await fanOut();

    expect(await rowsOf('notifications', pat, issue)).toBe(1);
    expect(await rowsOf('notifications', ana, issue)).toBe(0);
    await expect(ok('issue.lookup', { issues: [issue, uuidv7()] }, anaActor)).resolves.toEqual({
      issues: [],
    });
    const unknown = await executor.execute(
      'subscription.set',
      { issue: uuidv7(), subscribed: true },
      anaActor,
    );
    const hidden = await executor.execute(
      'subscription.set',
      { issue, subscribed: true },
      anaActor,
    );
    expect(hidden.ok).toBe(false);
    expect(unknown.ok).toBe(false);
    if (!hidden.ok && !unknown.ok) expect(hidden.error.code).toBe(unknown.error.code);
  });

  // From the operation through the fan-out: the mention itself must be what finds nobody outside
  // (SPEC-041 AC-4, SPEC-040 §4.2, §5.2). Pat has no other part in the issue, so the rows he gets
  // are the mention's.
  it.each<[string, (issue: string) => Promise<unknown>]>([
    [
      'comment.create',
      (issue) => ok('comment.create', { issue, body: 'ask @ana and @pat' }, samActor),
    ],
    [
      'issue.updateDescription',
      (issue) =>
        ok(
          'issue.updateDescription',
          { issue, baseVersion: 1, description: 'ask @ana and @pat' },
          samActor,
        ),
    ],
  ])('subscribes and notifies only the member a %s mentions', async (operation, mention) => {
    const issue = uuidv7();
    await ok('issue.create', { id: issue, team: 'SEC', title: SECRET }, samActor);
    await fanOut();
    expect(await rowsOf('subscriptions', pat, issue)).toBe(0);

    await mention(issue);
    // Both were read as mentions, so Ana's absence below is the visibility check's doing.
    const events = await h.pool.query<{ mentioned: string[] }>(
      `SELECT data -> 'mentioned' AS mentioned FROM event_outbox
        WHERE data ? 'mentioned' AND notified_at IS NULL`,
    );
    expect(events.rows.map((row) => [...row.mentioned].sort())).toEqual([[ana, pat].sort()]);
    await fanOut();

    const of = async (userId: string) => ({
      subscriptions: (
        await h.pool.query<{ reason: string }>(
          'SELECT reason FROM subscriptions WHERE user_id = $1 AND issue_id = $2',
          [userId, issue],
        )
      ).rows.map((row) => row.reason),
      notifications: (
        await h.pool.query<{ type: string }>(
          'SELECT type FROM notifications WHERE user_id = $1 AND issue_id = $2',
          [userId, issue],
        )
      ).rows.map((row) => row.type),
    });
    expect(await of(ana), operation).toEqual({ subscriptions: [], notifications: [] });
    expect(await of(pat), operation).toEqual({
      subscriptions: ['mention'],
      notifications: ['mentioned'],
    });
  });

  it.each(['removal first', 'fan-out first'])(
    'leaves a removed member nothing: %s (E-1, AC-8, E-11)',
    async (order) => {
      const issue = await secIssue();
      if (order === 'fan-out first') await fanOut();
      await ok('team.removeMember', { team: 'SEC', user: pat }, samActor);
      await fanOut();

      expect(await rowsOf('notifications', pat, issue)).toBe(0);
      expect(await rowsOf('subscriptions', pat, issue)).toBe(0);

      await ok('team.addMember', { team: 'SEC', user: pat }, samActor);
      expect(await rowsOf('notifications', pat, issue)).toBe(0);
    },
  );

  it('leaves a removed member nothing when the removal and the fan-out run together (E-1)', async () => {
    for (let round = 0; round < 8; round += 1) {
      const issue = await secIssue();
      const { rows } = await h.pool.query<{ id: string }>(
        'SELECT id FROM event_outbox WHERE notified_at IS NULL ORDER BY id',
      );
      await Promise.all([
        ...rows.map(({ id }) => ok('notification.fanOut', { event: id }, systemActor())),
        ok('team.removeMember', { team: 'SEC', user: pat }, samActor),
      ]);

      expect(await rowsOf('notifications', pat, issue)).toBe(0);
      expect(await rowsOf('subscriptions', pat, issue)).toBe(0);
      await ok('team.addMember', { team: 'SEC', user: pat }, samActor);
    }
  });

  it('removes the rows of people outside when an issue moves in (E-12)', async () => {
    const issue = uuidv7();
    await ok('issue.create', { id: issue, team: 'ENG', title: SECRET, assignee: ana }, samActor);
    await fanOut();
    expect(await rowsOf('notifications', ana, issue)).toBe(1);

    await ok('issue.moveTeam', { issue, team: 'SEC' }, samActor);

    expect(await rowsOf('notifications', ana, issue)).toBe(0);
    expect(await rowsOf('subscriptions', ana, issue)).toBe(0);
  });

  it('logs every row to its owner only, with no text (AC-9)', async () => {
    await secIssue();
    await fanOut();
    const { rows } = await h.pool.query<{
      action: string;
      data: { userId?: string } | null;
      groups: string[];
    }>(`SELECT action, data, groups FROM sync_log WHERE model IN ('Notification', 'Subscription')`);

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.groups).toHaveLength(1);
      expect(row.groups[0]).toMatch(/^user:/);
      if (row.data !== null) expect(row.groups).toEqual([userGroup(row.data.userId ?? '')]);
      expect(JSON.stringify(row.data)).not.toContain(SECRET);
    }
  });

  it('answers another user’s notification id like an unknown one (AC-10)', async () => {
    const issue = await secIssue();
    await fanOut();
    const { rows } = await h.pool.query<{ id: string }>(
      'SELECT id FROM notifications WHERE user_id = $1 AND issue_id = $2',
      [pat, issue],
    );
    const theirs = rows[0]?.id;
    expect(theirs).toBeDefined();
    for (const operation of ['notification.markRead', 'notification.delete']) {
      const extra = operation === 'notification.markRead' ? { read: true } : {};
      const hidden = await executor.execute(
        operation,
        { notifications: [theirs], ...extra },
        anaActor,
      );
      const unknown = await executor.execute(
        operation,
        { notifications: [uuidv7()], ...extra },
        anaActor,
      );
      expect(hidden).toEqual(unknown);
    }
    expect(await rowsOf('notifications', pat, issue)).toBe(1);
  });
});

describe('reading notifications', () => {
  it('lists and pages only the actor’s own rows of records they see', async () => {
    await clearInboxes();
    const issue = await secIssue();
    await fanOut();
    const forged = await forge(ana, { issue });
    const open = uuidv7();
    await ok('issue.create', { id: open, team: 'ENG', title: 'Open', assignee: ana }, samActor);
    await fanOut();

    const mine = await list(anaActor, { includeSnoozed: true });
    expect(mine.nodes.map((node) => node.issue?.id)).toEqual([open]);
    expect(JSON.stringify(mine)).not.toContain(SECRET);
    await expect(list(anaActor, { notifications: [forged] })).resolves.toMatchObject({ nodes: [] });
    expect((await pages(anaActor)).map((page) => page.length)).toEqual([1]);

    const theirs = await list(patActor);
    expect(theirs.nodes.map((node) => node.issue?.title)).toEqual([SECRET]);
  });

  it('keeps a key limited to some teams to their records', async () => {
    await clearInboxes();
    await secIssue();
    const open = uuidv7();
    await ok('issue.create', { id: open, team: 'ENG', title: 'Open', assignee: pat }, samActor);
    await fanOut();
    const key: Actor = {
      ...patActor,
      kind: 'api',
      apiKey: {
        id: uuidv7(),
        permissions: ['read', 'write'],
        teamIds: [h.teams.eng],
        allowDestructive: false,
      },
    };

    expect((await list(patActor)).nodes).toHaveLength(2);
    const limited = await list(key);
    expect(limited.nodes.map((node) => node.issue?.id)).toEqual([open]);
    expect(JSON.stringify(limited)).not.toContain(SECRET);
    expect((await pages(key)).map((page) => page.length)).toEqual([1]);
  });

  it('carries nobody else’s rows in bootstrap or catch-up', async () => {
    await clearInboxes();
    const since = await head();
    await secIssue();
    await fanOut();

    const theirs = await bootstrapped('pat');
    expect(theirs.map((row) => row.m)).toContain('Notification');
    expect(theirs.every((row) => row.userId === pat)).toBe(true);
    expect((await bootstrapped('ana')).every((row) => row.userId === ana)).toBe(true);

    expect((await caughtUp(patActor, since)).map((row) => row.model)).toContain('Notification');
    for (const row of await caughtUp(anaActor, since)) {
      expect(row.data).toMatchObject({ userId: ana });
    }
  });

  it('notifies only the members of a private project', async () => {
    await clearInboxes();
    const project = uuidv7();
    await ok('project.create', { id: project, team: 'SEC', name: SECRET }, samActor);
    await fanOut();
    // No operation mentions people on a project yet (SPEC-043), so the event is written here.
    await h.pool.query(
      `INSERT INTO event_outbox (id, type, occurred_at, actor, subject, data)
       VALUES ($1, 'project.updated', now(), $2, $3, $4)`,
      [
        uuidv7(),
        JSON.stringify({ kind: 'user', userId: sam }),
        JSON.stringify({ type: 'project', id: project }),
        JSON.stringify({ mentioned: [ana, pat] }),
      ],
    );
    await fanOut();

    const { rows } = await h.pool.query<{ user_id: string }>(
      'SELECT user_id FROM notifications WHERE project_id = $1',
      [project],
    );
    expect(rows.map((row) => row.user_id)).toEqual([pat]);
    expect((await list(patActor)).nodes.map((node) => node.project?.name)).toEqual([SECRET]);
    await forge(ana, { project });
    await expect(list(anaActor, { includeSnoozed: true })).resolves.toMatchObject({ nodes: [] });
  });

  it('removes a deleted issue’s rows', async () => {
    await clearInboxes();
    const issue = await secIssue();
    await fanOut();
    expect(await rowsOf('notifications', pat, issue)).toBe(1);

    await ok('issue.delete', { issue }, samActor);
    await fanOut();

    expect(await rowsOf('notifications', pat, issue)).toBe(0);
    expect((await list(patActor)).nodes).toEqual([]);
  });

  it('emails nothing about a team the person is no longer in', async () => {
    await clearInboxes();
    const issue = await secIssue();
    await fanOut();
    // The late-event lookup, on Postgres: the event that made the row was handled just now.
    // Before the entries are rewritten below.
    const db = drizzle({ client: h.pool, casing: 'snake_case' });
    const found = await db.select().from(notifications).where(eq(notifications.userId, pat));
    const candidates = found.flatMap((row) => {
      const entry = row.entries.at(-1);
      return entry === undefined ? [] : [{ row, entry, effective: row.lastEventAt.getTime() }];
    });
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    await expect(arrivedSince(db, candidates, ago(5), new Date())).resolves.toEqual(
      new Set(candidates.map((one) => one.row.id)),
    );
    await expect(arrivedSince(db, candidates, new Date(), new Date())).resolves.toEqual(new Set());
    await forge(ana, { issue });
    await h.pool.query(`UPDATE notifications SET entries = $1 WHERE issue_id = $2`, [
      JSON.stringify([
        {
          type: 'mentioned',
          actorId: sam,
          commentId: null,
          statusId: null,
          outcome: null,
          at: new Date().toISOString(),
        },
      ]),
      issue,
    ]);
    // Both clocks started a day ago, and the rows are two hours old.
    await h.pool.query(`UPDATE notifications SET last_event_at = now() - interval '2 hours'`);
    await h.pool.query(
      `INSERT INTO notification_email_state (user_id, last_digest_at)
       SELECT id, now() - interval '1 day' FROM users
       ON CONFLICT (user_id) DO UPDATE SET last_digest_at = excluded.last_digest_at`,
    );

    await expect(ok('notification.sendDigest', { user: ana }, systemActor())).resolves.toEqual({
      notifications: 0,
    });
    await expect(ok('notification.sendDigest', { user: pat }, systemActor())).resolves.toEqual({
      notifications: 1,
    });
    // The time is kept, so the same rows are not mailed again.
    await expect(ok('notification.sendDigest', { user: pat }, systemActor())).resolves.toEqual({
      notifications: 0,
    });
    const [queued, ...more] = digests;
    if (queued?.template !== 'digest') throw new Error('no digest was queued');
    expect(more).toEqual([]);
    expect(JSON.stringify(queued)).not.toContain(SECRET);

    // What is sent is read when it is sent (SPEC-040 §6.1).
    const compose = digestComposer(h.pool, () => new Date());
    await expect(compose(queued)).resolves.toMatchObject({
      to: 'pat@example.com',
      email: { total: 1, items: [{ title: SECRET }] },
    });
    // Pat leaves SEC after the digest was queued: nothing is left to send, even with the row there.
    await h.pool.query('DELETE FROM team_memberships WHERE user_id = $1 AND team_id = $2', [
      pat,
      h.teams.sec,
    ]);
    await expect(compose(queued)).resolves.toBeUndefined();
    await h.pool.query(
      `INSERT INTO team_memberships (id, user_id, team_id, sync_groups)
       VALUES ($1, $2, $3, '{}')`,
      [randomUUID(), pat, h.teams.sec],
    );
  });

  it('emails a reactivated user nothing from before', async () => {
    await clearInboxes();
    await secIssue();
    await fanOut();
    await h.pool.query(
      `UPDATE notifications SET last_event_at = now() - interval '2 hours' WHERE user_id = $1`,
      [pat],
    );
    await h.pool.query(
      `UPDATE notification_email_state SET last_digest_at = now() - interval '1 day'
        WHERE user_id = $1`,
      [pat],
    );
    // Deactivated (M7 has the operation; here the column), a digest tick, then back.
    await h.pool.query('UPDATE users SET active = false WHERE id = $1', [pat]);
    await expect(
      ok('notification.skipDigests', { inactiveOnly: true }, systemActor()),
    ).resolves.toEqual({ users: 1, pending: 0 });
    await h.pool.query('UPDATE users SET active = true WHERE id = $1', [pat]);

    await expect(ok('notification.sendDigest', { user: pat }, systemActor())).resolves.toEqual({
      notifications: 0,
    });
  });
});
