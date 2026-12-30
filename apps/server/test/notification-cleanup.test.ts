// SPEC-040 E-8, AC-8 (§5.1; PLAN-040 S2): every operation that can shrink who sees a record emits
// an event the check removes rows for. What Postgres selects is the leak test's to show.
import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '../src/executor/context.js';
import { notificationsAfterOperation } from '../src/notifications/after-operation.js';
import { notificationDb } from './support/notification-db.js';

const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';

async function run(event: DomainEvent, privateTeam = true) {
  const m = notificationDb({
    teams: [{ private: privateTeam }],
    notifications: [{ id: 'n1' }],
    subscriptions: [{ id: 's1' }],
    projects: [{ teamId: TEAM, private: privateTeam }],
  });
  await notificationsAfterOperation({
    tx: m.db,
    repo: m.repo,
    events: [event],
    changes: [],
  } as unknown as Parameters<typeof notificationsAfterOperation>[0]);
  return { deleted: m.writes.map(([, model]) => model), statements: m.statements };
}

const issue = { type: 'issue', id: ISSUE };

/** By the operation that emits it (`issue.bulkDelete` and the sub-issue cascade emit one each). */
const SHRINKING: [string, DomainEvent, string[]][] = [
  [
    'team.removeMember and team.leave',
    { type: 'team.member_removed', subject: { type: 'team', id: TEAM }, data: { userId: ADA } },
    ['Notification', 'Subscription'],
  ],
  [
    'issue.moveTeam',
    { type: 'issue.updated', subject: issue, changes: { team: { from: {}, to: { id: TEAM } } } },
    ['Notification', 'Subscription'],
  ],
  ['issue.delete', { type: 'issue.deleted', subject: issue }, ['Notification']],
  [
    'project.delete',
    { type: 'project.deleted', subject: { type: 'project', id: ISSUE } },
    ['Notification'],
  ],
  [
    'document.delete',
    { type: 'document.deleted', subject: { type: 'document', id: ISSUE } },
    ['Notification'],
  ],
  [
    'project.update',
    { type: 'project.updated', subject: { type: 'project', id: ISSUE } },
    ['Notification'],
  ],
];

describe('cleanup after an operation', () => {
  it.each(SHRINKING)('removes what %s takes away', async (_op, event, models) => {
    await expect(run(event)).resolves.toMatchObject({ deleted: models });
  });

  it('keeps everything when the team is public', async () => {
    for (const [, event] of SHRINKING.filter(([op]) => !op.endsWith('.delete'))) {
      await expect(run(event, false)).resolves.toMatchObject({ deleted: [] });
    }
  });

  it.each([
    ['project.delete', 'project.deleted'],
    ['project.update', 'project.updated'],
  ])('takes the project’s documents’ rows too on %s (SPEC-040 §5.1)', async (_op, type) => {
    const { statements } = await run({ type, subject: { type: 'project', id: ISSUE } });
    const picked = statements.filter((s) => s.text.includes('from "notifications"'));
    expect(
      picked.some(
        (s) =>
          s.text.includes('"notifications"."document_id" in (select "id" from "documents"') &&
          s.text.includes('"documents"."project_id"'),
      ),
    ).toBe(true);
  });

  it('takes the rows of a deleted document (document.delete)', async () => {
    const event = { type: 'document.deleted', subject: { type: 'document', id: ISSUE } };
    const { statements } = await run(event);
    expect(statements.at(-1)?.text).toContain('"notifications"."document_id" in');
    expect(statements.at(-1)?.params).toContain(ISSUE);
  });

  it('keeps the members of the team an issue moves into', async () => {
    const { statements } = await run(SHRINKING[1]![1]);
    expect(statements.some((s) => s.text.includes('not in (select "user_id"'))).toBe(true);
  });
});
