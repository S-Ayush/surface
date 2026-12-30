// SPEC-040 AC-8, AC-9, AC-10, E-1, E-11, E-12, E-14 and AC-16's invisible case (permissions §5;
// PLAN-040 S1–S4). Sam and Pat are in private SEC; Ana is not. Through the real operations and
// fan-out, on Postgres:
// - fan-out writes only for people who can see the issue when it runs, in either commit order;
// - leaving SEC, or an issue moving into SEC, removes the rows in the same transaction, and
//   rejoining brings no notification back;
// - `sync_log` holds Notification and Subscription rows under their owner's `user:` group only,
//   with no title or comment text;
// - another user's notification id answers like an unknown one, and `issue.lookup` leaves an
//   invisible issue out like an unknown one.
import { randomUUID } from 'node:crypto';
import { systemActor, userGroup, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { notificationsAfterOperation } from '../src/notifications/after-operation.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let anaActor: Actor;
let samActor: Actor;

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
  executor = testExecutor(h.pool, { checks: [notificationsAfterOperation] }).executor;
});
afterAll(async () => {
  await h?.close();
});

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
