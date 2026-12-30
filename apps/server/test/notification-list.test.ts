// SPEC-040 §6, §5.3, AC-10 (PLAN-040 S4): `notification.list`, and the conditions of the other
// Inbox statements that act on many rows. The recording connection applies no `where`, so each test
// reads the one Drizzle built: a dropped or changed condition shows.
import { type Actor } from '@surface/domain';
import {
  notificationDeleteRead,
  notificationList,
  notificationPrune,
  notificationUpdateSettings,
} from '@surface/operations';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import deleteRead from '../src/handlers/notifications/delete-read.js';
import list from '../src/handlers/notifications/list.js';
import prune from '../src/handlers/notifications/prune.js';
import updateSettings from '../src/handlers/notifications/update-settings.js';
import { notificationDb } from './support/notification-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const row = (n: number, at: string) => ({
  id: `01930000-0000-7000-8000-00000000000${n}`,
  userId: ADA,
  type: 'commented',
  actorId: null,
  issueId: null,
  projectId: null,
  entries: [],
  eventCount: 1,
  lastEventAt: at,
  readAt: null,
  snoozedUntil: null,
});

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`],
  publicTeams: [],
  memberOf: [],
};
const KEY = narrowToKeyTeams({
  ...MEMBER,
  kind: 'api',
  apiKey: { id: 'k1', permissions: ['write'], teamIds: [TEAM], allowDestructive: true },
});

function context(actor: Actor, tables: Parameters<typeof notificationDb>[0] = {}) {
  const m = notificationDb(tables);
  const ctx = {
    actor,
    tx: m.db,
    repo: m.repo,
    now: () => NOW,
    query: { get: vi.fn().mockResolvedValue({ id: ADA, values: {} }) },
  } as unknown as HandlerContext;
  return { ctx, ...m };
}

const whereOf = (text: string | undefined) => text?.slice(text.indexOf(' where ') + 1) ?? '';

async function listed(input: object, actor: Actor = MEMBER, rows: ReturnType<typeof row>[] = []) {
  const m = context(actor, { notifications: rows });
  const output = await list.run(m.ctx, notificationList.input.parse(input));
  const [statement] = m.statements;
  return { output, where: whereOf(statement?.text), params: statement?.params ?? [] };
}

describe('notification.list', () => {
  it('asks for the actor’s rows whose record is live and visible, leaving snoozed ones', async () => {
    const { where, params } = await listed({});

    expect(where).toMatch(/^where \("notifications"\."user_id" = \$\d+ and \(exists /);
    expect(where).toContain('"issues"."id" = "notifications"."issue_id"');
    expect(where).toContain('"issues"."deleted_at" is null');
    expect(where).toContain('"issues"."sync_groups" &&');
    expect(where).toContain('"projects"."id" = "notifications"."project_id"');
    expect(where).toContain('"projects"."deleted_at" is null');
    expect(where).toContain('"notifications"."snoozed_until" IS NULL OR');
    expect(where).not.toContain('"notifications"."read_at" is null');
    expect(params).toContain(ADA);
  });

  it('adds only what is asked: unread, named rows, snoozed ones', async () => {
    expect((await listed({ unread: true })).where).toContain('"notifications"."read_at" is null');
    expect((await listed({ includeSnoozed: true })).where).not.toContain('snoozed_until" IS NULL');
    const named = await listed({ notifications: [row(1, '').id] });
    expect(named.where).toContain('"notifications"."id" in (');
    expect(named.where).not.toContain('snoozed_until" IS NULL');
    expect(named.params).toContain(row(1, '').id);
  });

  it('limits a key to records of its teams', async () => {
    expect((await listed({}, KEY)).params).toContain(TEAM);
    expect((await listed({})).params).not.toContain(TEAM);
  });

  it('pages by a cursor of the last row, and refuses one that is not its own', async () => {
    const rows = [row(1, '2026-12-30T11:00:00.000Z'), row(2, '2026-12-30T10:00:00.000Z')];
    const first = await listed({ limit: 1 }, MEMBER, rows);
    expect(first.output.nodes.map((node) => node.id)).toEqual([row(1, '').id]);
    expect(first.output.pageInfo.hasNextPage).toBe(true);

    const next = await listed({ cursor: first.output.pageInfo.endCursor });
    expect(next.params).toEqual(
      expect.arrayContaining(['2026-12-30T11:00:00.000Z', row(1, '').id]),
    );
    expect(next.where).toMatch(/END\) < \$\d+::timestamptz or \(.*"notifications"\."id" > \$\d+/s);

    await expect(listed({ cursor: 'nonsense' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('the conditions of the other bulk statements', () => {
  it('deleteRead takes the actor’s read, unsnoozed rows', async () => {
    const m = context(MEMBER);
    await deleteRead.run(m.ctx, notificationDeleteRead.input.parse({}));

    expect(whereOf(m.statements[0]?.text).replace(/\s+/g, ' ')).toBe(
      'where ("notifications"."user_id" = $1 and ("notifications"."read_at" is not null and ("notifications"."snoozed_until" IS NULL OR "notifications"."snoozed_until" <= $2::timestamptz))) order by "notifications"."id" for update',
    );
    expect(m.statements[0]?.params).toEqual([ADA, NOW.toISOString()]);
  });

  it('prune reads and deletes one user’s rows', async () => {
    const old = { ...row(3, '2026-01-01T00:00:00.000Z'), readAt: '2026-01-02T00:00:00.000Z' };
    const m = context(MEMBER, { notifications: [old] });
    await prune.run(m.ctx, notificationPrune.input.parse({ user: ADA }));

    expect(whereOf(m.statements[0]?.text)).toBe(
      'where "notifications"."user_id" = $1 order by "notifications"."id" asc for update',
    );
    expect(m.statements[0]?.params).toEqual([ADA]);
    expect(m.writes).toEqual([['deleteWhere', 'Notification', 'id', [old.id]]]);
  });

  it('updateSettings locks and writes the actor’s own row', async () => {
    const m = context(MEMBER);
    await updateSettings.run(
      m.ctx,
      notificationUpdateSettings.input.parse({ inbox: { comments: false } }),
    );

    expect(whereOf(m.statements[0]?.text)).toBe('where "users"."id" = $1 for no key update');
    expect(m.statements[0]?.params).toEqual([ADA]);
    expect(m.writes[0]?.slice(0, 3)).toEqual(['update', 'UserPreferences', ADA]);
  });
});
