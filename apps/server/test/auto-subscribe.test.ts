// SPEC-040 AC-1, E-5 (§4.2; PLAN-040 S2): creating, being assigned, commenting and being mentioned
// subscribe; a row that exists, unsubscribed ones included, is never touched.
import { subscriptionId } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '../src/executor/context.js';
import { notificationsAfterOperation } from '../src/notifications/after-operation.js';
import { notificationDb } from './support/notification-db.js';

const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const BOB = '0192f0c1-7e5a-7b3c-9d4e-0000000000b0';
const CARA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ca';

const created: DomainEvent = {
  type: 'issue.created',
  subject: { type: 'issue', id: ISSUE },
  data: { assigneeId: BOB },
};
const mention: DomainEvent = {
  type: 'comment.updated',
  subject: { type: 'comment', id: 'c1' },
  data: { issueId: ISSUE, mentioned: [CARA] },
};

async function run(events: DomainEvent[], tables: Record<string, Record<string, unknown>[]>) {
  const m = notificationDb(tables);
  await notificationsAfterOperation({
    tx: m.db,
    repo: m.repo,
    events,
    changes: [],
  } as unknown as Parameters<typeof notificationsAfterOperation>[0]);
  return m.writes.map(([action, model, row]) => [action, model, row]);
}

/** The one `issues` table answers both the creator read and the team read. */
const tables = (over: Record<string, Record<string, unknown>[]> = {}) => ({
  issues: [{ id: ISSUE, creatorId: ADA, teamId: TEAM, private: false }],
  users: [{ id: ADA }, { id: BOB }, { id: CARA }],
  ...over,
});

const row = (userId: string, reason: string) => [
  'insert',
  'Subscription',
  { id: subscriptionId(ISSUE, userId), userId, issueId: ISSUE, reason, active: true },
];

describe('auto-subscribe', () => {
  it('subscribes the creator, the assignee and the mentioned', async () => {
    await expect(run([created, mention], tables())).resolves.toEqual([
      row(ADA, 'creator'),
      row(BOB, 'assignee'),
      row(CARA, 'mention'),
    ]);
  });

  it('never re-subscribes someone who has a row', async () => {
    const have = tables({ subscriptions: [{ userId: BOB, issueId: ISSUE }] });
    await expect(run([created], have)).resolves.toEqual([row(ADA, 'creator')]);
  });

  it('skips inactive users', async () => {
    await expect(run([created], tables({ users: [{ id: BOB }] }))).resolves.toEqual([
      row(BOB, 'assignee'),
    ]);
  });

  it('skips people who can’t see a private team’s issue', async () => {
    const hidden = tables({
      issues: [{ id: ISSUE, creatorId: ADA, teamId: TEAM, private: true }],
      team_memberships: [{ teamId: TEAM, userId: ADA }],
    });
    await expect(run([created, mention], hidden)).resolves.toEqual([row(ADA, 'creator')]);
  });
});
