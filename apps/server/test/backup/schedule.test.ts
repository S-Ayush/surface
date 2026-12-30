// SPEC-072 §4.5: AC-1, E-3, E-13, against a fake clock and a fake pg-boss.
import { describe, expect, it, vi } from 'vitest';
import { BackupError } from '../../src/backup/create.js';
import {
  cronOf,
  isOverdue,
  lastSlot,
  longestGapMs,
  needsCatchUp,
} from '../../src/backup/schedule.js';
import { registerBackupJob, type BackupJobDeps, type BackupQueue } from '../../src/jobs/backup.js';
import { quietLog, workspace } from './fixtures.js';

const at = (iso: string) => new Date(iso);
const HOUR = 60 * 60 * 1000;
const installed = at('2026-12-01T10:00:00Z');
const history = (lastSuccess?: string, created: Date | undefined = installed) => ({
  readable: true,
  lastSkipped: 0,
  lastSuccess: lastSuccess === undefined ? undefined : at(lastSuccess),
  workspaceCreatedAt: created,
});

describe('when backups are due', () => {
  it('finds the last scheduled time and the longest gap', () => {
    expect(lastSlot(['02:00'], at('2026-12-30T01:59:00Z'))).toEqual(at('2026-12-29T02:00:00Z'));
    expect(lastSlot(['02:00', '14:00'], at('2026-12-30T14:00:00Z'))).toEqual(
      at('2026-12-30T14:00:00Z'),
    );
    expect(longestGapMs(['02:00'])).toBe(24 * HOUR);
    expect(longestGapMs(['02:00', '08:00'])).toBe(18 * HOUR);
    expect(cronOf('02:05')).toBe('5 2 * * *');
  });

  it('catches up a time that passed with no backup since', () => {
    const now = at('2026-12-30T09:00:00Z');
    expect(needsCatchUp(['02:00'], history('2026-12-29T02:00:05Z'), now)).toBe(true);
    expect(needsCatchUp(['02:00'], history('2026-12-30T02:00:05Z'), now)).toBe(false);
    expect(needsCatchUp(['02:00'], history(undefined), now)).toBe(true);
    // Before setup there is nothing to back up.
    expect(
      needsCatchUp(
        ['02:00'],
        { readable: true, lastSkipped: 0, lastSuccess: undefined, workspaceCreatedAt: undefined },
        now,
      ),
    ).toBe(false);
  });

  it('is overdue 26 hours after the last success by default', () => {
    const last = history('2026-12-29T02:00:00Z');
    expect(isOverdue(['02:00'], last, at('2026-12-30T04:00:00Z'))).toBe(false);
    expect(isOverdue(['02:00'], last, at('2026-12-30T04:00:01Z'))).toBe(true);
  });

  it('is not overdue on a new install, and never when off', () => {
    expect(isOverdue(['02:00'], history(undefined), at('2026-12-02T02:30:00Z'))).toBe(false);
    expect(isOverdue(null, history('2026-01-01T02:00:00Z'), at('2026-12-30T00:00:00Z'))).toBe(
      false,
    );
    expect(needsCatchUp(null, history(undefined), at('2026-12-30T00:00:00Z'))).toBe(false);
  });
});

type Worker = (jobs: { signal: AbortSignal }[]) => Promise<unknown>;

async function register(overrides: Partial<BackupJobDeps> = {}, existing: string[] = []) {
  let worker: Worker | undefined;
  const queue = {
    createQueue: vi.fn(() => Promise.resolve()),
    schedule: vi.fn(() => Promise.resolve()),
    unschedule: vi.fn(() => Promise.resolve()),
    getSchedules: vi.fn(() => Promise.resolve(existing.map((key) => ({ key })))),
    work: vi.fn((_: string, __: object, handler: Worker) => {
      worker = handler;
      return Promise.resolve('worker');
    }),
    send: vi.fn(() => Promise.resolve('job')),
  };
  await registerBackupJob(
    queue as unknown as BackupQueue,
    {
      times: ['02:00'],
      dir: workspace().dir,
      run: () => Promise.resolve(),
      history: () => Promise.resolve(history('2026-12-29T02:00:05Z')),
      recover: () => Promise.resolve(),
      clock: () => at('2026-12-30T09:00:00Z'),
      log: quietLog,
      ...overrides,
    },
    { pollingIntervalSeconds: 1 },
  );
  return { queue, run: () => worker?.([{ signal: new AbortController().signal }]) };
}

describe('the backup job', () => {
  it('runs one at a time, retries once, and catches up a missed run', async () => {
    const { queue } = await register();
    expect(queue.createQueue).toHaveBeenCalledWith('backup', {
      policy: 'exclusive',
      expireInSeconds: 7200,
    });
    const send = { singletonKey: 'backup', retryLimit: 1, retryDelay: 900 };
    expect(queue.schedule).toHaveBeenCalledWith('backup', '0 2 * * *', null, {
      ...send,
      key: '02-00',
    });
    expect(queue.send).toHaveBeenCalledWith('backup', null, send);
  });

  it('removes every schedule when backups are off, and times that were taken out', async () => {
    const off = await register({ times: null }, ['02-00']);
    expect(off.queue.unschedule).toHaveBeenCalledWith('backup', '02-00');
    expect(off.queue.schedule).not.toHaveBeenCalled();
    expect(off.queue.send).not.toHaveBeenCalled();
    const changed = await register({ times: ['03:00'] }, ['02-00', '03-00']);
    expect(changed.queue.unschedule.mock.calls).toEqual([['backup', '02-00']]);
  });

  it('does not count another backup running as a failure', async () => {
    const running = await register({
      run: () => Promise.reject(new BackupError('BACKUP_RUNNING', 'busy')),
    });
    await expect(running.run()).resolves.toBeUndefined();
    const failing = await register({
      run: () => Promise.reject(new BackupError('NO_SPACE', 'full')),
    });
    await expect(failing.run()).rejects.toThrow('full');
  });
});
