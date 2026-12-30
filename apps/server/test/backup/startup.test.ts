// SPEC-072 §4.5 and §4.6: what a start of the server does about backups and after a restore.
// Nothing here may hold up or stop the start, or delete more than was asked.
import type { PoolClient } from 'pg';
import pg from 'pg';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { connectionEnv, pgTools, ToolError } from '../../src/backup/pg-tools.js';
import { pgBackupDb } from '../../src/backup/store.js';
import { nextDailyRun } from '../../src/cli/restore.js';
import { LOCKS } from '../../src/db/locks.js';
import { withoutApplicationName, type Pool } from '../../src/db/pool.js';
import { memoryBlobStore } from '../../src/files/blob-store.js';
import type { BackupQueue } from '../../src/jobs/backup.js';
import {
  QUEUES,
  registerBackups,
  registerJobs,
  startJobs,
  type JobQueue,
} from '../../src/jobs/index.js';
import { deps, fakeDb, workspace } from './fixtures.js';

// Keeps what `startJobs` gives pg-boss, and stops there: nothing connects.
const bossOptions = vi.hoisted((): { connectionString?: string }[] => []);
vi.mock('pg-boss', () => ({
  PgBoss: class {
    constructor(options: { connectionString?: string }) {
      bossOptions.push(options);
    }
    on() {}
    start() {
      return Promise.reject(new Error('stop here'));
    }
  },
}));

const log = pino({ level: 'silent' });
const now = new Date('2026-12-30T12:00:00Z');

function backupQueue() {
  const workers: ((jobs: { signal?: AbortSignal }[]) => Promise<unknown>)[] = [];
  const send = vi.fn(() => Promise.resolve('job-1'));
  const queue = {
    createQueue: () => Promise.resolve(),
    getSchedules: () => Promise.resolve([]),
    schedule: () => Promise.resolve(),
    unschedule: () => Promise.resolve(),
    work: (_: string, __: unknown, handler: (typeof workers)[number]) => {
      workers.push(handler);
      return Promise.resolve('worker');
    },
    send,
  } as unknown as BackupQueue;
  return { queue, workers, send };
}

/** Answers `backupHistory`: one old success, and a workspace if `setUp`. */
const historyPool = (setUp: boolean) =>
  ({
    query: (text: string) =>
      Promise.resolve({
        rows: text.includes('FROM workspace')
          ? setUp
            ? [{ created_at: new Date('2026-01-01T00:00:00Z') }]
            : []
          : [],
      }),
  }) as unknown as Pool;

const brokenPool = { query: () => Promise.reject(new Error('down')) } as unknown as Pool;

async function start(pool: Pool, db = fakeDb().db) {
  const at = workspace();
  const made = backupQueue();
  const lock = vi.spyOn(db, 'lock');
  await registerBackups(
    made.queue,
    {
      pool,
      backup: { ...deps(at, { db }), schedule: ['02:00'] },
      clock: () => now,
      log,
    } as unknown as Parameters<typeof registerBackups>[1],
    new AbortController().signal,
  );
  return { ...made, lock };
}

describe('registering the scheduled backup', () => {
  it('never waits for a lock, and survives a database that cannot clean up', async () => {
    const busy = await start(
      historyPool(true),
      fakeDb({ lockRuns: () => Promise.resolve(undefined) }).db,
    );
    expect(busy.lock).not.toHaveBeenCalled();
    await expect(
      start(historyPool(true), fakeDb({ lockRuns: () => Promise.reject(new Error('down')) }).db),
    ).resolves.toBeDefined();
  });

  it('does not catch up when past backups cannot be read', async () => {
    expect((await start(brokenPool)).send).not.toHaveBeenCalled();
  });

  it('runs nothing before the workspace is set up', async () => {
    const db = fakeDb({ lockRuns: () => Promise.resolve(undefined) }).db;
    const { workers, send, lock } = await start(historyPool(false), db);
    expect(send).not.toHaveBeenCalled();
    await workers[0]?.([{}]);
    expect(lock).not.toHaveBeenCalled();
  });
});

describe('the jobs that unlink uploads', () => {
  it('do nothing while a backup holds its lock', async () => {
    const queries: string[] = [];
    const client = {
      on: () => client,
      off: () => client,
      query: (text: string) => {
        queries.push(text);
        return Promise.resolve({ rows: [{ locked: false }] });
      },
      release: () => {},
    };
    const workers = new Map<string, () => Promise<unknown>>();
    const queue = {
      createQueue: () => Promise.resolve(),
      schedule: () => Promise.resolve(),
      work: (name: string, _: unknown, handler: () => Promise<unknown>) => {
        workers.set(name, handler);
        return Promise.resolve(name);
      },
      offWork: () => Promise.resolve(),
      send: () => Promise.resolve('job'),
      findJobs: () => Promise.resolve([]),
    } as unknown as JobQueue;
    // Any query of the job itself would go through the pool, which answers nothing.
    const pool = { connect: () => Promise.resolve(client as unknown as PoolClient) } as Pool;
    await registerJobs(queue, {
      pool,
      blobs: memoryBlobStore(),
      executor: { execute: () => Promise.reject(new Error('none')) },
      log,
      clock: () => now,
    });
    await workers.get(QUEUES.filesCleanup.name)?.();
    await workers.get(QUEUES.filesSweep.name)?.();
    expect(queries.filter((q) => q.includes('pg_try_advisory_lock_shared'))).toHaveLength(2);
  });

  it('are locked out by a backup, which takes their lock exclusively', async () => {
    const queries: [string, unknown[] | undefined][] = [];
    const client = {
      on: () => client,
      off: () => client,
      query: (text: string, values?: unknown[]) => {
        queries.push([text, values]);
        return Promise.resolve({ rows: [{ locked: true }] });
      },
      release: () => {},
    };
    const pool = { connect: () => Promise.resolve(client as unknown as PoolClient) } as Pool;
    await (await pgBackupDb(pool).lock())?.release();
    expect(queries).toContainEqual([
      'SELECT pg_try_advisory_lock($1) AS locked',
      [LOCKS.backupFiles],
    ]);
  });
});

describe('after a restore', () => {
  async function sentAtStart(restoredAt: Date | undefined) {
    const sent: string[] = [];
    const queue = {
      createQueue: () => Promise.resolve(),
      schedule: () => Promise.resolve(),
      work: () => Promise.resolve('worker'),
      offWork: () => Promise.resolve(),
      send: (name: string) => {
        sent.push(name);
        return Promise.resolve('job');
      },
      findJobs: () => Promise.resolve([]),
    } as unknown as JobQueue;
    await registerJobs(queue, {
      pool: {} as Pool,
      blobs: memoryBlobStore(),
      executor: { execute: () => Promise.reject(new Error('none')) },
      log,
      clock: () => now,
      restoredAt,
    });
    return sent;
  }

  it('leaves the daily jobs, the trash purge among them, to their schedule', async () => {
    expect(await sentAtStart(undefined)).toContain(QUEUES.trashPurge.name);
    // The audit log's prune waits too: the restored entries may be what someone came to read.
    expect(await sentAtStart(undefined)).toContain(QUEUES.auditPrune.name);
    expect(await sentAtStart(new Date('2026-12-30T11:00:00Z'))).toEqual([]);
    // Long after, a queue without a completed run is overdue again.
    expect(await sentAtStart(new Date('2026-12-01T00:00:00Z'))).toContain(QUEUES.trashPurge.name);
  });

  it('says when trash is next purged', () => {
    expect(nextDailyRun(QUEUES.trashPurge.cron, now).toISOString()).toBe(
      '2026-12-31T03:53:00.000Z',
    );
    expect(
      nextDailyRun(QUEUES.trashPurge.cron, new Date('2026-12-30T01:00:00Z')).toISOString(),
    ).toBe('2026-12-30T03:53:00.000Z');
  });
});

describe('a database URL', () => {
  it('cannot rename the job queue’s connections either', async () => {
    await expect(
      startJobs({
        databaseUrl: 'postgres://u:p@h/db?application_name=mine',
        log,
      } as unknown as Parameters<typeof startJobs>[0]),
    ).rejects.toThrow('stop here');
    expect(bossOptions.at(-1)?.connectionString).toBe('postgres://u:p@h/db');
  });

  it('is read as the server reads it, percent signs in the password included', () => {
    expect(connectionEnv('postgres://surface:50%_off@db:5433/surface?sslmode=require')).toEqual({
      PGHOST: 'db',
      PGPORT: '5433',
      PGUSER: 'surface',
      PGPASSWORD: '50%_off',
      PGDATABASE: 'surface',
      PGSSLMODE: 'require',
    });
  });

  it('fails a backup, not the start, when the tools cannot use it', async () => {
    const tools = pgTools({ databaseUrl: 'postgres://u:p@[bad/db', toolPath: '/usr/bin:/bin' });
    await expect(tools.major()).rejects.toThrow(ToolError);
  });

  it('cannot hide a running server by naming the connections itself', () => {
    const url = 'postgres://u:p@h/db?application_name=mine&sslmode=disable';
    const client = new pg.Client({
      connectionString: withoutApplicationName(url),
      application_name: 'surface-server',
    });
    const { connectionParameters } = client as unknown as {
      connectionParameters: { application_name: string };
    };
    expect(connectionParameters.application_name).toBe('surface-server');
    expect(withoutApplicationName(url)).toBe('postgres://u:p@h/db?sslmode=disable');
    expect(withoutApplicationName('postgres://u:p@h/db')).toBe('postgres://u:p@h/db');
  });
});

describe('waiting for the file jobs', () => {
  /** The uploads lock is free after `busy` tries. */
  function held(busy: number) {
    const queries: string[] = [];
    const release = vi.fn();
    let tries = 0;
    const client = {
      on: () => client,
      query: (text: string, values?: unknown[]) => {
        queries.push(text);
        const files = values?.[0] === LOCKS.backupFiles;
        return Promise.resolve({ rows: [{ locked: !files || ++tries > busy }] });
      },
      release,
    };
    const pool = { connect: () => Promise.resolve(client as unknown as PoolClient) } as Pool;
    return { queries, release, db: pgBackupDb(pool, { pollMs: 1 }) };
  }

  it('asks again until the lock is free, and never queues on the server', async () => {
    const { queries, db } = held(3);
    await expect(db.lock()).resolves.toBeDefined();
    expect(queries.filter((q) => q.includes('pg_try_advisory_lock'))).toHaveLength(5);
    expect(queries.some((q) => q.includes('SELECT pg_advisory_lock('))).toBe(false);
  });

  it('holds nothing on the server once the wait is aborted', async () => {
    const { queries, release, db } = held(Infinity);
    const stop = new AbortController();
    const waiting = db.lock(stop.signal);
    await vi.waitFor(() => expect(queries.length).toBeGreaterThan(2));
    stop.abort(new Error('stopping'));
    await expect(waiting).rejects.toThrow('stopping');
    expect(queries.at(-1)).toContain('pg_advisory_unlock_all');
    expect(release).toHaveBeenCalledWith(true);
  });
});
