// SPEC-040 AC-12, AC-13 (§6.1; PLAN-040 S8): when a digest is due, what it may hold, and that a
// row is emailed once. `recordingDb` answers each select from the tables here and applies no
// `where`: conditions that are SQL are read from the statements.
import type { NotificationEntry, NotificationType } from '@surface/domain';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import sendDigest from '../src/handlers/notifications/send-digest.js';
import { notificationDigestRun } from '../src/jobs/notification-digest.js';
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
}

async function run(world: World) {
  const lastDigestAt = world.lastDigestAt === undefined ? ago(24 * 60) : world.lastDigestAt;
  const tables: Record<string, Record<string, unknown>[]> = {
    // The same table answers the recipient and the actors' names.
    users: [
      { email: 'ada@example.com', active: world.active ?? true, id: LEO, displayName: 'leo' },
    ],
    user_preferences: world.values === undefined ? [] : [{ values: world.values }],
    notification_email_state: lastDigestAt === null ? [] : [{ lastDigestAt }],
    notifications: world.rows,
    event_outbox: world.outbox ?? [],
    team_memberships: world.member === false ? [] : [{ teamId: TEAM }],
    teams: [{ id: TEAM, key: 'ENG', private: world.privateTeam ?? false }],
    issues: [
      { id: ISSUE, teamId: TEAM, number: 42, title: 'Login fails', priority: world.priority ?? 3 },
    ],
    projects: [{ id: PROJECT, name: 'Launch', syncGroups: world.projectGroups ?? ['workspace'] }],
    workflow_statuses: [],
    workspace: [{ name: 'Acme' }],
  };
  const { db, statements } = recordingDb((text) => {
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
  const [email] = sent;
  if (email !== undefined && email.template !== 'digest') throw new Error('not a digest');
  const update = statements.find((s) => s.text.startsWith('update "notification_email_state"'));
  return { result, email, sent, statements, marked: update?.params[0] };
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

describe('the digest job', () => {
  it('runs notification.sendDigest for each due user, and a failure does not stop the rest', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL' } })
      .mockResolvedValue({ ok: true, result: { notifications: 1 } });
    const run = notificationDigestRun({
      db: { due: (after) => Promise.resolve(after === undefined ? ['ada', 'bo'] : []) },
      executor: { execute },
      log: { warn: vi.fn() },
    });
    await expect(run()).resolves.toEqual({ done: 1, skipped: 0, failed: 1 });
    expect(execute.mock.calls.map((call: unknown[]) => call.slice(0, 2))).toEqual([
      ['notification.sendDigest', { user: 'ada' }],
      ['notification.sendDigest', { user: 'bo' }],
    ]);
  });
});
