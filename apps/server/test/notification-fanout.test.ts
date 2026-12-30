// SPEC-040 E-2, E-4 (§5.2; PLAN-040 S3): running an event twice writes once, and the locks are
// taken in the order that keeps cleanup and fan-out from missing each other.
import { describe, expect, it } from 'vitest';
import { ISSUE, runFanOut, userId, type World } from './support/fan-out-db.js';

const ada = userId(1);
const bo = userId(2);
const world: World = {
  privateTeam: false,
  active: [ada, bo],
  members: [],
  subscribers: [bo, ada],
  creatorId: ada,
};

describe('notification.fanOut', () => {
  it('writes one row per recipient, ascending by user id, and marks the event', async () => {
    const { result, written, statements } = await runFanOut(world);

    expect(result).toEqual({ notified: 2 });
    expect(written.map((row) => [row.userId, row.type])).toEqual([
      [ada, 'commented'],
      [bo, 'commented'],
    ]);
    const marked = statements.filter((s) => s.text.startsWith('update "event_outbox"'));
    expect(marked).toHaveLength(1);
    expect(marked[0]?.text).toContain('"notified_at"');
  });

  it('does nothing for an event already handled', async () => {
    const { result, written, statements } = await runFanOut({
      ...world,
      event: { notifiedAt: '2026-12-30T12:00:00.500Z' },
    });

    expect(result).toEqual({ notified: 0 });
    expect(written).toEqual([]);
    expect(statements).toHaveLength(1);
  });

  it('writes nothing for a deleted issue, and still marks the event', async () => {
    const { written, statements } = await runFanOut({
      ...world,
      deletedAt: '2026-12-30T11:00:00.000Z',
    });

    expect(written).toEqual([]);
    expect(statements.some((s) => s.text.startsWith('update "event_outbox"'))).toBe(true);
  });

  it('locks the event, then the team, then the issue, then the rows', async () => {
    const { statements } = await runFanOut(world);

    const locks = statements
      .map((s) => / from "(\w+)".* for (update|share|no key update)$/.exec(s.text))
      .filter((match) => match !== null)
      .map((match) => `${match[1]} ${match[2]}`);
    expect(locks).toEqual([
      'event_outbox update',
      'teams share',
      // One fan-out at a time per record: two would both try to insert the same row.
      'issues no key update',
      'notifications update',
    ]);
  });

  it('falls back to the next match when a category is off (§4.3 rules 3 and 4)', async () => {
    const { written } = await runFanOut({
      ...world,
      subscribers: [bo],
      assigneeId: bo,
      preferences: [{ id: bo, values: { notifications: { inbox: { assignments: false } } } }],
      statuses: [
        { id: userId(701), category: 'started' },
        { id: userId(702), category: 'completed' },
      ],
      event: {
        type: 'issue.updated',
        subject: { type: 'issue', id: ISSUE },
        data: {},
        changes: {
          assigneeId: { from: null, to: bo },
          statusId: { from: userId(701), to: userId(702) },
        },
      },
    });

    expect(written.map((row) => [row.userId, row.type])).toContainEqual([bo, 'status_changed']);
  });

  it('never notifies the actor', async () => {
    const actor = userId(99);
    const { written } = await runFanOut({
      ...world,
      active: [ada, actor],
      subscribers: [ada, actor],
    });

    expect(written.map((row) => row.userId)).toEqual([ada]);
  });
});
