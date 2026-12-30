// SPEC-040 AC-5, AC-10, E-9 (PLAN-040 S4): the Inbox actions touch only the actor's own rows. The
// SQL is checked as Drizzle builds it on a recording connection.
import { bindPredicates, type Actor } from '@surface/domain';
import {
  notificationDelete,
  notificationDeleteRead,
  notificationList,
  notificationMarkAllRead,
  notificationMarkRead,
  notificationSnooze,
  notificationUpdateSettings,
  type OptimisticStore,
  type StoreRow,
} from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import deleteHandler from '../src/handlers/notifications/delete.js';
import markAllRead from '../src/handlers/notifications/mark-all-read.js';
import markRead from '../src/handlers/notifications/mark-read.js';
import snooze from '../src/handlers/notifications/snooze.js';
import { recordingDb } from './support/scripted-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const BOB = '0192f0c1-7e5a-7b3c-9d4e-0000000000b0';
const ROW = '01930000-0000-7000-8000-000000000b01';

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`],
  publicTeams: [],
  memberOf: [],
};
const KEY: Actor = narrowToKeyTeams({
  ...MEMBER,
  kind: 'api',
  apiKey: { id: 'k1', permissions: ['write'], teamIds: [TEAM], allowDestructive: true },
});

/** A context whose database holds the given ids as the actor's matching rows. */
function context(actor: Actor, ids: string[] = []) {
  const { db, statements } = recordingDb(() => ids.map((id) => [id]));
  const writes: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      writes.push([name, ...args.slice(0, 3)]);
      return Promise.resolve([]);
    };
  const ctx = {
    actor,
    tx: db,
    now: () => NOW,
    repo: {
      update: record('update'),
      updateWhere: record('updateWhere'),
      deleteWhere: record('deleteWhere'),
    },
  } as unknown as HandlerContext;
  return { ctx, statements, writes };
}

describe('notification actions', () => {
  it('select only the actor’s rows, locked, and write nothing when none match', async () => {
    const { ctx, statements, writes } = context(MEMBER);
    await markRead.run(ctx, notificationMarkRead.input.parse({ notifications: [ROW] }));
    await deleteHandler.run(ctx, notificationDelete.input.parse({ notifications: [ROW] }));
    expect(writes).toEqual([]);
    for (const { text, params } of statements) {
      expect(text).toContain('"notifications"."user_id" = $');
      expect(text).toMatch(/for update$/);
      expect(params).toContain(ADA);
    }
  });

  it('limits a key to rows whose record its teams let it see (AC-10)', async () => {
    const { ctx, statements } = context(KEY);
    await markRead.run(ctx, notificationMarkRead.input.parse({ notifications: [ROW] }));
    expect(statements[0]?.text).toContain('exists (select 1 from "issues"');
    expect(statements[0]?.params).toContain(TEAM);
  });

  it('marks all unsnoozed unread rows read and counts them', async () => {
    const { ctx, statements, writes } = context(MEMBER, [ROW]);
    await expect(markAllRead.run(ctx, {})).resolves.toEqual({ count: 1 });
    expect(statements[0]?.text).toContain('"notifications"."snoozed_until" IS NULL OR');
    expect(writes).toEqual([['updateWhere', 'Notification', [ROW], { readAt: NOW }]]);
  });

  it('snoozes as unread, and answers a row it can’t find with NOT_FOUND', async () => {
    const until = '2026-12-31T09:00:00.000Z';
    const input = notificationSnooze.input.parse({ notification: ROW, until });
    const found = context(MEMBER, [ROW]);
    await snooze.run(found.ctx, input);
    expect(found.writes).toEqual([
      ['update', 'Notification', ROW, { snoozedUntil: new Date(until), readAt: null }],
    ]);
    await expect(snooze.run(context(MEMBER).ctx, input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('refuses a time that has passed or is over a year ahead', async () => {
    for (const [until, message] of [
      ['2026-12-30T11:00:00.000Z', 'Pick a time in the future.'],
      ['2028-01-01T00:00:00.000Z', 'Pick a time within a year.'],
    ] as const) {
      const input = notificationSnooze.input.parse({ notification: ROW, until });
      await expect(snooze.run(context(MEMBER, [ROW]).ctx, input)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message,
      });
    }
  });

  it('keeps the whole-inbox actions from a key limited to some teams', () => {
    const { p } = bindPredicates(KEY);
    expect(notificationMarkAllRead.permission(p, {}, {})).toBe(false);
    expect(notificationDeleteRead.permission(bindPredicates(KEY).p, {}, {})).toBe(false);
    expect(notificationUpdateSettings.permission(bindPredicates(KEY).p, {}, {})).toBe(false);
  });

  it('refuses the list’s filter and order, which the inbox does not have', () => {
    expect(notificationList.input.safeParse({ unread: true }).success).toBe(true);
    expect(notificationList.input.safeParse({ includeArchived: true }).success).toBe(false);
    expect(notificationList.input.safeParse({ orderBy: { field: 'createdAt' } }).success).toBe(
      false,
    );
  });
});

/** A store with the two rows of two users. */
function store(rows: StoreRow[]) {
  const table = new Map(rows.map((row) => [String(row['id']), { ...row }]));
  const fake = {
    now: NOW,
    get: (model: string, ref: string) =>
      model === 'User' ? (ref === 'me' ? { id: ADA } : undefined) : table.get(ref),
    find: (_model: string, fields: StoreRow) =>
      [...table.values()].filter((row) => row['userId'] === fields['userId']),
    patch: (_model: string, ref: string, changes: StoreRow) =>
      void table.set(ref, { ...table.get(ref), ...changes }),
    remove: (_model: string, ref: string) => void table.delete(ref),
  } as unknown as OptimisticStore;
  return { fake, table };
}

describe('notification predictions', () => {
  const rows = () => [
    { id: 'unread', userId: ADA, readAt: null, snoozedUntil: null },
    { id: 'read', userId: ADA, readAt: NOW.toISOString(), snoozedUntil: null },
    { id: 'snoozed', userId: ADA, readAt: null, snoozedUntil: '2027-01-01T00:00:00.000Z' },
    { id: 'theirs', userId: BOB, readAt: null, snoozedUntil: null },
  ];

  it('marks all read, leaving snoozed rows and other people’s', () => {
    const { fake, table } = store(rows());
    notificationMarkAllRead.optimistic?.(fake, {});
    expect(table.get('unread')?.['readAt']).toBe(NOW.toISOString());
    expect(table.get('snoozed')?.['readAt']).toBeNull();
    expect(table.get('theirs')?.['readAt']).toBeNull();
  });

  it('deletes the read rows only', () => {
    const { fake, table } = store(rows());
    notificationDeleteRead.optimistic?.(fake, {});
    expect([...table.keys()]).toEqual(['unread', 'snoozed', 'theirs']);
  });
});
