/**
 * `notification.fanOut` over `notificationDb`'s recording connection: one outbox event about one
 * issue. The connection applies no `where`, so the tables here are what Postgres would return.
 */
import type { HandlerContext } from '../../src/executor/context.js';
import fanOut from '../../src/handlers/notifications/fan-out.js';
import { notificationDb } from './notification-db.js';

export const EVENT = '0192f0c1-7e5a-7b3c-9d4e-000000000e01';
export const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
export const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
export const userId = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

export interface World {
  readonly privateTeam: boolean;
  readonly active: readonly string[];
  readonly members: readonly string[];
  readonly subscribers: readonly string[];
  readonly creatorId: string;
  readonly event?: Record<string, unknown>;
  readonly assigneeId?: string;
  /** Rows of `user_preferences` and `workflow_statuses`, as the database would answer. */
  readonly preferences?: readonly { id: string; values: unknown }[];
  readonly statuses?: readonly { id: string; category: string }[];
  /** The issue's `deletedAt`. */
  readonly deletedAt?: string;
}

export async function runFanOut(world: World) {
  const m = notificationDb({
    event_outbox: [
      {
        id: EVENT,
        type: 'comment.created',
        occurredAt: '2026-12-30T12:00:00.000Z',
        actor: { kind: 'user', userId: userId(99) },
        subject: { type: 'comment', id: userId(500) },
        data: { issueId: ISSUE },
        ...world.event,
      },
    ],
    teams: [{ private: world.privateTeam }],
    issues: [
      {
        teamId: TEAM,
        creatorId: world.creatorId,
        assigneeId: world.assigneeId ?? null,
        deletedAt: world.deletedAt ?? null,
      },
    ],
    comments: [{ deletedAt: null }],
    subscriptions: world.subscribers.map((id) => ({ userId: id, active: true })),
    users: world.active.map((id) => ({ id })),
    user_preferences: [...(world.preferences ?? [])],
    workflow_statuses: [...(world.statuses ?? [])],
    team_memberships: world.members.map((id) => ({ userId: id })),
  });
  const result = await fanOut.run(
    {
      tx: m.db,
      repo: m.repo,
      now: () => new Date('2026-12-30T12:00:01.000Z'),
    } as unknown as HandlerContext,
    { event: EVENT },
  );
  const written = m.writes
    .filter(([action, model]) => action === 'insert' && model === 'Notification')
    .map(([, , values]) => values as { userId: string; type: string });
  return { result, written, statements: m.statements };
}
