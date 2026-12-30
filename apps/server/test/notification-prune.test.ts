// SPEC-040 AC-15 (§5.2; PLAN-040 S3): the daily run prunes each due user once. Which rows go is
// `notificationsToPrune`, checked here at its limits; which users are due is Postgres's.
import { notificationsToPrune, NOTIFICATION_ROW_LIMIT } from '@surface/domain';
import { describe, expect, it, vi } from 'vitest';
import { notificationPruneJob } from '../src/jobs/notification-prune.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

describe('notification pruning', () => {
  it('deletes rows read more than 90 days ago and keeps older unread ones', () => {
    const rows = [
      { id: 'old-read', readAt: daysAgo(91), lastEventAt: daysAgo(200) },
      { id: 'new-read', readAt: daysAgo(89), lastEventAt: daysAgo(200) },
      { id: 'old-unread', readAt: null, lastEventAt: daysAgo(200) },
    ];
    expect(notificationsToPrune(rows, NOW)).toEqual(['old-read']);
  });

  it('keeps 2,000 rows, removing the oldest read ones before unread ones', () => {
    const unread = Array.from({ length: NOTIFICATION_ROW_LIMIT }, (_, n) => ({
      id: `u${n}`,
      readAt: null,
      lastEventAt: daysAgo(100),
    }));
    const read = [{ id: 'read', readAt: daysAgo(1), lastEventAt: daysAgo(2) }];
    expect(notificationsToPrune([...unread, ...read], NOW)).toEqual(['read']);
  });

  it('runs notification.prune for each due user, and a failure does not stop the rest', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL' } })
      .mockResolvedValue({ ok: true, result: { deleted: 1 } });
    const job = notificationPruneJob(
      { name: 'notification-prune', cron: '7 4 * * *' },
      {
        db: { due: (_now, after) => Promise.resolve(after === undefined ? ['ada', 'bo'] : []) },
        executor: { execute },
        clock: () => NOW,
        log: { warn: vi.fn() },
      },
    );

    await expect(job.run()).resolves.toEqual({ done: 1, skipped: 0, failed: 1 });
    expect(execute.mock.calls.map((call: unknown[]) => call.slice(0, 2))).toEqual([
      ['notification.prune', { user: 'ada' }],
      ['notification.prune', { user: 'bo' }],
    ]);
  });
});
