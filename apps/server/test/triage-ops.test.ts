// PLAN-042 S3, SPEC-042 AC-2, AC-5, E-1, E-6: accept, decline and snooze, on the in-memory
// workspace. The handlers around them (locks, comment, output) need Postgres.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createIssue } from '../src/handlers/issues/core.js';
import {
  acceptStatus,
  declineStatus,
  leaveTriage,
  snoozeIssue,
  type TriageTarget,
} from '../src/handlers/triage/core.js';
import {
  ADA_ACTOR,
  ADA_ID,
  memoryIssues,
  NOW,
  type MemoryIssues,
} from './support/memory-issues.js';

async function world(member = true) {
  const m = memoryIssues();
  m.setEstimates(m.eng, { triageEnabled: true });
  const issue = await createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
  m.as({ ...ADA_ACTOR, role: 'member', memberOf: member ? [m.eng.id] : [] });
  m.events.length = 0;
  m.writes.length = 0;
  const target: TriageTarget = { issueId: issue.id, teamId: m.eng.id, teamKey: 'ENG' };
  return { m, issue, target };
}

const accept = async (m: MemoryIssues, target: TriageTarget, status?: string) =>
  leaveTriage(m.ctx, target, await acceptStatus(m.ctx, target, status));

const hour = new Date(NOW.getTime() + 3_600_000);

describe('triage.accept and decline', () => {
  it('accepts into the default status, or the status given', async () => {
    const first = await world();
    await expect(accept(first.m, first.target)).resolves.toMatchObject({
      row: { statusId: first.m.eng.defaultStatusId, triagedAt: NOW },
    });
    const second = await world();
    const todo = second.m.status(second.m.eng, 'Todo').id;
    await expect(accept(second.m, second.target, todo)).resolves.toMatchObject({
      row: { statusId: todo },
    });
  });

  it.each(['Canceled', 'Triage', 'Duplicate'])('refuses to accept into %s', async (name) => {
    const { m, target } = await world();
    await expect(accept(m, target, m.status(m.eng, name).id)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Pick a status that keeps the issue open or done.',
    });
  });

  it('declines into the Canceled status', async () => {
    const { m, target } = await world();
    const { row } = await leaveTriage(m.ctx, target, await declineStatus(m.ctx, target));
    expect(row.statusId).toBe(m.status(m.eng, 'Canceled').id);
    expect(m.events.at(-1)).toMatchObject({ data: { outcome: 'declined' } });
  });

  it('answers the second of two reviewers that it is no longer in triage (E-1)', async () => {
    const { m, target } = await world();
    await accept(m, target);
    m.writes.length = 0;
    await expect(accept(m, target)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This issue is no longer in triage.',
    });
    expect(m.writes).toEqual([]);
  });

  it('refuses someone who is not a member, before reading anything', async () => {
    const { m, target } = await world(false);
    m.calls.length = 0;
    await expect(accept(m, target)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(declineStatus(m.ctx, target)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(snoozeIssue(m.ctx, target, hour)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(m.calls).toEqual([]);
  });
});

describe('triage.snooze', () => {
  it('sets and ends the snooze with no event, and writes nothing when unchanged', async () => {
    const { m, issue, target } = await world();
    await expect(snoozeIssue(m.ctx, target, hour)).resolves.toMatchObject({ snoozedUntil: hour });
    expect(m.writes).toMatchObject([
      { action: 'updateWhere', ids: [issue.id], touchUpdatedAt: false },
    ]);
    expect(m.events).toEqual([]);
  });

  it('refuses a time in the past, or more than a year away', async () => {
    const { m, target } = await world();
    await expect(snoozeIssue(m.ctx, target, NOW)).rejects.toMatchObject({
      message: 'Pick a time in the future.',
    });
    const far = new Date('2028-01-01T00:00:00.000Z');
    await expect(snoozeIssue(m.ctx, target, far)).rejects.toMatchObject({
      message: 'Pick a time within a year.',
    });
  });

  it('refuses an issue that left triage', async () => {
    const { m, target } = await world();
    await accept(m, target);
    await expect(snoozeIssue(m.ctx, target, hour)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
