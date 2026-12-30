// SPEC-040 AC-12, AC-13 (§6.1; PLAN-040 S8): when a digest is due, what it may hold, and that a
// row is emailed once. `recordingDb` answers each select from the tables here and applies no
// `where`: conditions that are SQL are read from the statements.
import type { NotificationEntry, NotificationType } from '@surface/domain';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { composeDigest } from '../src/handlers/notifications/digest-content.js';
import sendDigest from '../src/handlers/notifications/send-digest.js';
import skipDigests from '../src/handlers/notifications/skip-digests.js';
import updateSettings from '../src/handlers/notifications/update-settings.js';
import { notificationDigestRun, skipDigestsRun } from '../src/jobs/notification-digest.js';
import type { EmailJob } from '../src/mail/job.js';
import { recordingDb } from './support/scripted-db.js';

const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;
const ME = id(1);
const LEO = id(2);
const TEAM = id(10);
const ISSUE = id(20);
const PROJECT = id(30);
const NOW = new Date('2026-12-30T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const entry = (at: string, type: NotificationType = 'commented'): NotificationEntry => ({
  type,
  actorId: LEO,
  commentId: null,
  statusId: null,
  outcome: null,
  at,
});

function row(n: number, minutes: number, over: Record<string, unknown> = {}) {
  return {
    id: id(100 + n),
    userId: ME,
    issueId: ISSUE,
    projectId: null,
    entries: [entry(ago(minutes))],
    eventCount: 1,
    lastEventAt: ago(minutes),
    readAt: null,
    snoozedUntil: null,
    ...over,
  };
}

interface World {
  readonly rows: Record<string, unknown>[];
  readonly lastDigestAt?: string | null;
  readonly active?: boolean;
  readonly privateTeam?: boolean;
  readonly member?: boolean;
  readonly priority?: number;
  readonly values?: unknown;
  readonly outbox?: { occurredAt: string; notifiedAt: string | null }[];
  readonly projectGroups?: string[];
  readonly smtp?: boolean;
  readonly statuses?: { id: string; name: string; teamId: string }[];
}

function database(world: World) {
  const lastDigestAt = world.lastDigestAt === undefined ? ago(24 * 60) : world.lastDigestAt;
  const tables: Record<string, Record<string, unknown>[]> = {
    // The same table answers the recipient and the actors' names.
    users: [
      { email: 'ada@example.com', active: world.active ?? true, id: LEO, displayName: 'leo' },
    ],
    user_preferences: world.values === undefined ? [] : [{ values: world.values }],
    notification_email_state: lastDigestAt === null ? [] : [{ lastDigestAt }],
    notifications: world.rows,
    event_outbox: (world.outbox ?? []).map((event) => ({ subject: { id: ISSUE }, ...event })),
    team_memberships: world.member === false ? [] : [{ teamId: TEAM }],
    teams: [{ id: TEAM, key: 'ENG', private: world.privateTeam ?? false }],
    issues: [
      { id: ISSUE, teamId: TEAM, number: 42, title: 'Login fails', priority: world.priority ?? 3 },
    ],
    projects: [{ id: PROJECT, name: 'Launch', syncGroups: world.projectGroups ?? ['workspace'] }],
    workflow_statuses: world.statuses ?? [],
    workspace: [{ name: 'Acme' }],
  };
  return recordingDb((text) => {
    if (text.startsWith('insert into "notification_email_state"')) {
      return lastDigestAt === null ? [[ME]] : [];
    }
    const match = /^select ([\s\S]+?) from "(\w+)"/.exec(text);
    if (match?.[1] === undefined || match[2] === undefined) return [];
    const columns = match[1].split(', ').map((column) => {
      const name = [...column.matchAll(/"(\w+)"/g)].at(-1)?.[1] ?? column;
      return name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
    });
    return (tables[match[2]] ?? []).map((found) => columns.map((column) => found[column] ?? null));
  });
}

/** The operation: what it queues. `send` then builds the email the worker would hand to SMTP. */
async function run(world: World) {
  const { db, statements } = database(world);
  const sent: EmailJob[] = [];
  const result = await sendDigest.run(
    {
      tx: db,
      now: () => new Date(NOW),
      publicUrl: 'https://surface.example.com',
      enqueueEmail: (job: EmailJob) => {
        sent.push(job);
        return Promise.resolve(world.smtp ?? true);
      },
    } as unknown as HandlerContext,
    { user: ME },
  );
  const [job] = sent;
  if (job !== undefined && job.template !== 'digest') throw new Error('not a digest');
  // What the database holds when the worker gets to it: the same, unless the test says otherwise.
  const sendStatements: string[] = [];
  const send = async (later: Partial<World> = {}) => {
    if (job === undefined) return undefined;
    const then = database({ ...world, ...later });
    const composed = await composeDigest(then.db, job, new Date(NOW));
    sendStatements.push(...then.statements.map((s) => s.text));
    return composed;
  };
  const composed = await send();
  const email = composed && { ...composed.email, to: composed.to };
  const update = statements.find((s) => s.text.startsWith('update "notification_email_state"'));
  return { result, job, email, send, sendStatements, sent, statements, marked: update?.params[0] };
}

describe('notification.sendDigest', () => {
  it('emails a row an hour old, with links on SURFACE_URL, and records the time', async () => {
    const { result, email, marked, statements } = await run({ rows: [row(1, 61)] });
    expect(result).toEqual({ notifications: 1 });
    expect(email).toEqual({
      template: 'digest',
      to: 'ada@example.com',
      workspaceName: 'Acme',
      link: 'https://surface.example.com/inbox',
      settingsLink: 'https://surface.example.com/settings/account/notifications',
      total: 1,
      items: [
        {
          identifier: 'ENG-42',
          title: 'Login fails',
          what: 'leo commented',
          link: 'https://surface.example.com/issue/ENG-42',
        },
      ],
    });
    expect(marked).toBe(NOW.toISOString());
    // The state row is locked before anything is read: two servers can't both send.
    const texts = statements.map((s) => s.text);
    const lock = texts.findIndex((t) => /"notification_email_state".* for update$/.test(t));
    const read = texts.findIndex((t) => t.includes('from "notifications"'));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(read).toBeGreaterThan(lock);
    // No comment or description text can reach it: neither is ever read.
    expect(texts.join(' ')).not.toMatch(/from "comments"|"description|"body/);
    // Read and snoozed rows are left out by the query.
    expect(texts[read]).toContain('"notifications"."read_at" is null');
    expect(texts[read]).toContain('"notifications"."snoozed_until" IS NULL OR');
  });

  it('starts the clock on the first run and sends nothing', async () => {
    const { result, sent } = await run({ rows: [row(1, 600)], lastDigestAt: null });
    expect(result).toEqual({ notifications: 0 });
    expect(sent).toEqual([]);
  });

  it('waits an hour, or five minutes for an Urgent issue', async () => {
    expect((await run({ rows: [row(1, 59)] })).sent).toEqual([]);
    expect((await run({ rows: [row(1, 4)], priority: 1 })).sent).toEqual([]);
    expect((await run({ rows: [row(1, 5)], priority: 1 })).sent).toHaveLength(1);
  });

  it('counts a busy row from its first event no digest has seen', async () => {
    const busy = row(1, 1, { entries: [entry(ago(70)), entry(ago(1))], eventCount: 2 });
    const { email } = await run({ rows: [busy] });
    expect(email?.items[0]?.what).toBe('leo commented and 1 more');
  });

  it('never sends a row twice', async () => {
    const covered = row(1, 120);
    const { sent } = await run({
      rows: [covered],
      lastDigestAt: ago(30),
      outbox: [{ occurredAt: ago(120), notifiedAt: ago(119) }],
    });
    expect(sent).toEqual([]);
  });

  // §4.4: a retried older event makes a read row unread again, holding that event alone, while the
  // row keeps the newer (read) event's time.
  describe('an event that arrives after a digest covered its time', () => {
    const late = row(1, 120, { entries: [entry(ago(180), 'mentioned')] });

    it('is emailed, saying what that event was', async () => {
      const { email, marked } = await run({
        rows: [late],
        lastDigestAt: ago(30),
        outbox: [{ occurredAt: ago(180), notifiedAt: ago(10) }],
      });
      expect(email?.items[0]?.what).toBe('leo mentioned you');
      expect(marked).toBe(NOW.toISOString());
    });

    it('is not emailed again once a digest came after it arrived', async () => {
      const { sent } = await run({
        rows: [late],
        lastDigestAt: ago(5),
        outbox: [{ occurredAt: ago(180), notifiedAt: ago(10) }],
      });
      expect(sent).toEqual([]);
    });

    it('is left when another event of the same moment was handled before the digest', async () => {
      const { sent } = await run({
        rows: [late],
        lastDigestAt: ago(30),
        outbox: [
          { occurredAt: ago(180), notifiedAt: ago(10) },
          { occurredAt: ago(180), notifiedAt: ago(170) },
        ],
      });
      expect(sent).toEqual([]);
    });
  });

  it('checks access when sending: a private team the person left is not mentioned', async () => {
    const gone = await run({ rows: [row(1, 90)], privateTeam: true, member: false });
    expect(gone.sent).toEqual([]);
    expect(gone.marked).toBeUndefined();
    expect((await run({ rows: [row(1, 90)], privateTeam: true })).sent).toHaveLength(1);
    expect((await run({ rows: [row(1, 90)], member: false })).sent).toHaveLength(1);
  });

  it('includes a project only for those who can see it, with no identifier', async () => {
    const rows = [row(1, 90, { issueId: null, projectId: PROJECT })];
    const hidden = await run({ rows, member: false, projectGroups: [`team:${TEAM}`] });
    expect(hidden.sent).toEqual([]);
    const seen = await run({ rows, projectGroups: [`team:${TEAM}`] });
    expect(seen.email?.items).toEqual([
      {
        title: 'Launch',
        what: 'leo commented',
        link: `https://surface.example.com/project/${PROJECT}`,
      },
    ]);
  });

  it('sends nothing to a deactivated person, or with email or the category off', async () => {
    expect((await run({ rows: [row(1, 90)], active: false })).sent).toEqual([]);
    const off = { notifications: { email: { enabled: false } } };
    expect((await run({ rows: [row(1, 90)], values: off })).sent).toEqual([]);
    const quiet = { notifications: { email: { comments: false } } };
    expect((await run({ rows: [row(1, 90)], values: quiet })).sent).toEqual([]);
  });

  it('lists the newest 20 and counts the rest', async () => {
    const rows = Array.from({ length: 25 }, (_, n) => row(n, 90 + n));
    const { email, result } = await run({ rows });
    expect(result).toEqual({ notifications: 25 });
    expect(email?.total).toBe(25);
    expect(email?.items).toHaveLength(20);
  });

  it('marks nothing as sent when there is no SMTP to queue with', async () => {
    const { result, marked } = await run({ rows: [row(1, 90)], smtp: false });
    expect(result).toEqual({ notifications: 0 });
    expect(marked).toBeUndefined();
  });
});

describe('what the queued digest holds (SPEC-040 §6.1)', () => {
  it('holds ids only: no address, title or name waits in the queue', async () => {
    const { job } = await run({ rows: [row(1, 61)] });
    expect(job).toEqual({
      template: 'digest',
      userId: ME,
      queuedAt: NOW.toISOString(),
      attempt: 0,
      link: 'https://surface.example.com/inbox',
      settingsLink: 'https://surface.example.com/settings/account/notifications',
      rows: [{ id: id(101), at: ago(61) }],
    });
    expect(JSON.stringify(job)).not.toMatch(/Login fails|ada@|leo/);
  });

  it.each<[string, Partial<World>]>([
    ['left the private team', { member: false }],
    ['was deactivated', { active: false }],
    ['turned email off', { values: { notifications: { email: { enabled: false } } } }],
    ['turned that kind off', { values: { notifications: { email: { comments: false } } } }],
    ['has read it, so the row is gone from the unread ones', { rows: [] }],
  ])('is dropped whole if, by the time it is sent, the person %s', async (_, later) => {
    const { send } = await run({ rows: [row(1, 61)], privateTeam: true });
    await expect(send()).resolves.toBeDefined();
    await expect(send(later)).resolves.toBeUndefined();
  });

  // `recordingDb` applies no `where`, so the conditions are read from the statement.
  it('leaves out rows read or snoozed since it was queued', async () => {
    const { sendStatements } = await run({ rows: [row(1, 61)] });
    const read = sendStatements.find((text) => text.includes('from "notifications"'));
    expect(read).toContain('"notifications"."read_at" is null');
    expect(read).toContain('"notifications"."snoozed_until" IS NULL OR');
  });

  it('asks for live issues and projects only, when choosing and when sending', async () => {
    const rows = [row(1, 61), row(2, 61, { issueId: null, projectId: PROJECT })];
    const { statements } = await run({ rows });
    const texts = statements.map((s) => s.text).join('\n');
    expect(texts).toContain('"issues"."deleted_at" is null');
    expect(texts).toContain('"projects"."deleted_at" is null');
  });

  it('names a status only if it is one of the issue’s current team', async () => {
    const status = id(40);
    const closed = row(1, 61, {
      entries: [{ ...entry(ago(61), 'status_changed'), statusId: status }],
    });
    const mine = await run({
      rows: [closed],
      statuses: [{ id: status, name: 'Shipped', teamId: TEAM }],
    });
    expect(mine.email?.items[0]?.what).toBe('leo marked it as Shipped');
    const theirs = await run({
      rows: [closed],
      statuses: [{ id: status, name: 'Secret codename', teamId: id(11) }],
    });
    expect(theirs.email?.items[0]?.what).toBe('leo closed it');
  });

  it('records the latest time it covers when a server’s clock is behind', async () => {
    const ahead = row(2, -3);
    const { marked } = await run({ rows: [row(1, 61), ahead] });
    expect(marked).toBe(ago(-3));
  });

  it('looks for a late event by id range and subject, not through the whole outbox', async () => {
    const { statements } = await run({
      rows: [row(1, 120)],
      lastDigestAt: ago(30),
    });
    const lookup = statements.find((s) => s.text.includes('from "event_outbox"'));
    expect(lookup?.text).toContain('"event_outbox"."id" between');
    expect(lookup?.text).toContain("->>'id'");
  });
});

describe('turning email back on (SPEC-040 §6.1)', () => {
  const since = (key: string, at: string) => ({
    notifications: { email: { since: { [key]: at } } },
  });

  it.each(['enabled', 'comments'])('sends nothing from before %s was turned on', async (key) => {
    const rows = [row(1, 90)];
    expect((await run({ rows, values: since(key, ago(70)) })).sent).toEqual([]);
    expect((await run({ rows, values: since(key, ago(100)) })).sent).toHaveLength(1);
  });

  it.each<[string, object, object, string]>([
    ['the digest', { enabled: false }, { enabled: true }, 'enabled'],
    ['a kind', { comments: false }, { comments: true }, 'comments'],
  ])('notes when %s was turned on', async (_, before, patch, key) => {
    const update = vi.fn(() => Promise.resolve());
    await updateSettings.run(
      {
        actor: { kind: 'user', userId: ME },
        tx: database({ rows: [] }).db,
        now: () => new Date(NOW),
        query: { get: () => Promise.resolve({ values: { notifications: { email: before } } }) },
        repo: { update },
      } as unknown as HandlerContext,
      { email: patch },
    );
    expect(update).toHaveBeenCalledWith('UserPreferences', ME, {
      values: {
        notifications: {
          inbox: {},
          email: { ...patch, since: { [key]: NOW.toISOString() } },
        },
      },
    });
  });

  it('warns when a server without SMTP moves past rows someone was still owed', async () => {
    const run = async (pending: number) => {
      const warn = vi.fn();
      await skipDigestsRun({
        executor: {
          execute: () => Promise.resolve({ ok: true as const, result: { users: 2, pending } }),
        },
        log: { warn },
      })();
      return warn.mock.calls;
    };
    await expect(run(0)).resolves.toEqual([]);
    await expect(run(2)).resolves.toEqual([[{ people: 2 }, expect.stringContaining('SMTP')]]);
  });

  it('moves every clock forward while there is no SMTP', async () => {
    const { db, statements } = database({ rows: [] });
    await skipDigests.run({ tx: db, now: () => new Date(NOW) } as unknown as HandlerContext, {});
    const [count, update] = statements;
    // First, who was still owed something.
    expect(count?.text).toContain('"notifications"."read_at" is null');
    expect(update?.text).toMatch(/^update "notification_email_state" set "last_digest_at" = \$1/);
    expect(update?.params).toEqual([NOW.toISOString()]);
  });
});

// SPEC-040 §6.1: there is no reactivate operation yet (M7), so the clock of a deactivated user
// is kept at now, however they come back.
describe('a deactivated user', () => {
  it('has their clock moved along, and only theirs', async () => {
    const { db, statements } = database({ rows: [] });
    await skipDigests.run({ tx: db, now: () => new Date(NOW) } as unknown as HandlerContext, {
      inactiveOnly: true,
    });
    expect(statements[0]?.text).toMatch(
      /^update "notification_email_state" set "last_digest_at" = \$1 where .*"user_id" in \(select "id" from "users" where "users"."active" = \$2\)/,
    );
    expect(statements[0]?.params).toEqual([NOW.toISOString(), false]);
  });
});

describe('the digest job', () => {
  it('runs notification.sendDigest for each due user, and a failure does not stop the rest', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, result: { users: 0 } })
      .mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL' } })
      .mockResolvedValue({ ok: true, result: { notifications: 1 } });
    const run = notificationDigestRun({
      db: { due: (after) => Promise.resolve(after === undefined ? ['ada', 'bo'] : []) },
      executor: { execute },
      log: { warn: vi.fn() },
    });
    await expect(run()).resolves.toEqual({ done: 1, skipped: 0, failed: 1 });
    expect(execute.mock.calls.shift()?.slice(0, 2)).toEqual([
      'notification.skipDigests',
      { inactiveOnly: true },
    ]);
    expect(execute.mock.calls.map((call: unknown[]) => call.slice(0, 2))).toEqual([
      ['notification.sendDigest', { user: 'ada' }],
      ['notification.sendDigest', { user: 'bo' }],
    ]);
  });
});
