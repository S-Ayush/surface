// SPEC-040 E-7 (§5.2; PLAN-040 S3): the fan-out queue holds event ids only, 100 to a job, and the
// worker runs each event on its own.
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { Executor } from '../src/executor/execute.js';
import { notificationFanOutHandler } from '../src/jobs/notification-fanout.js';
import { NOTIFICATION_QUEUE, notificationOutbox } from '../src/jobs/notification-queue.js';

const eventId = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

describe('the notification-fanout producer', () => {
  it('queues ids only, at most 100 per job, on the caller’s connection', async () => {
    const insert = vi.fn().mockResolvedValue(null);
    const query = vi.fn(() => Promise.resolve({ rows: [] }));
    const ids = Array.from({ length: 250 }, (_, n) => eventId(n));
    await notificationOutbox(() => ({ insert, send: vi.fn() })).enqueue(
      { query } as unknown as PoolClient,
      ids,
    );

    const [name, jobs, options] = insert.mock.calls[0] as [
      string,
      { data: { events: string[] } }[],
      { db: { executeSql(text: string, values: unknown[]): unknown } },
    ];
    expect(name).toBe(NOTIFICATION_QUEUE.name);
    expect(jobs.map((job) => job.data.events.length)).toEqual([100, 100, 50]);
    expect(jobs.flatMap((job) => job.data.events)).toEqual(ids);
    expect(jobs.map((job) => Object.keys(job.data))).toEqual([['events'], ['events'], ['events']]);
    await options.db.executeSql('INSERT …', [1]);
    expect(query).toHaveBeenCalledWith('INSERT …', [1]);
  });

  it('queues nothing for no events, and fails loudly before the queue started', async () => {
    const outbox = notificationOutbox(() => undefined);
    const client = {} as PoolClient;
    await expect(outbox.enqueue(client, [])).resolves.toBeUndefined();
    await expect(outbox.enqueue(client, [eventId(1)])).rejects.toThrow('has not started');
  });
});

describe('the notification-fanout worker', () => {
  it('runs the rest of a batch when one event throws', async () => {
    const execute = vi.fn((_op: string, input: unknown) =>
      (input as { event: string }).event === eventId(1)
        ? Promise.reject(new Error('connection lost'))
        : Promise.resolve({ ok: true as const, result: { notified: 1 } }),
    );
    const handle = notificationFanOutHandler({
      executor: { execute } as unknown as Executor,
      log: { warn: vi.fn() },
    });

    await expect(
      handle([{ data: { events: [eventId(1)] } }, { data: { events: [eventId(2)] } }]),
    ).rejects.toThrow('1 of 2');
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('runs every event, then fails the job when one failed', async () => {
    const execute = vi.fn((_op: string, input: unknown) =>
      Promise.resolve(
        (input as { event: string }).event === eventId(1)
          ? { ok: false as const, error: { code: 'CONFLICT' } }
          : { ok: true as const, result: { notified: 1 } },
      ),
    );
    const handle = notificationFanOutHandler({
      executor: { execute } as unknown as Executor,
      log: { warn: vi.fn() },
    });

    await expect(handle([{ data: { events: [eventId(1), eventId(2)] } }])).rejects.toThrow(
      'CONFLICT',
    );
    expect(execute.mock.calls.map(([op, input]) => [op, input])).toEqual([
      ['notification.fanOut', { event: eventId(1) }],
      ['notification.fanOut', { event: eventId(2) }],
    ]);
  });
});
