// SPEC-072 §6: what `system.get` returns (AC-11), and who may call it (AC-13).
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bindPredicates, userActor } from '@surface/domain';
import { systemGet, systemSendTestEmail, SystemStatusSchema } from '@surface/operations';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBackup } from '../../src/backup/create.js';
import { needsCatchUp } from '../../src/backup/schedule.js';
import { withFiles } from '../../src/backup/store.js';
import get from '../../src/handlers/system/get.js';
import { createSystemService, type SystemServiceDeps } from '../../src/handlers/system/service.js';
import type { HandlerContext } from '../../src/executor/context.js';
import { HANDLERS } from '../../src/handlers/index.js';
import { deps, fakeDb } from '../backup/fixtures.js';
import { statusPool, WORKSPACE, type StatusFacts } from './fake-status-db.js';

const OTHER_WORKSPACE = '01930000-0000-7000-8000-000000000002';
const NOW = new Date('2026-12-30T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

let dataDir: string;
beforeEach(async () => (dataDir = await mkdtemp(path.join(tmpdir(), 'surface-system-'))));
afterEach(() => rm(dataDir, { recursive: true, force: true }));

function service(facts: StatusFacts = {}, over: Partial<SystemServiceDeps['config']> = {}) {
  let now = NOW.getTime();
  const warned: object[] = [];
  const db = statusPool({ createdAt: hoursAgo(1000), ...facts });
  const created = createSystemService({
    config: {
      smtp: { url: 'smtp://u:p@mail.example.com', from: 'Surface <surface@example.com>' },
      backup: { schedule: ['02:00'], retention: 14 },
      dataDir,
      ...over,
    },
    build: { version: '1.2.0', commit: 'abc1234' },
    startedAt: hoursAgo(5),
    log: { warn: (object) => warned.push(object) },
    now: () => new Date(now),
    freeBytes: () => Promise.resolve(5_000_000_000),
  });
  return { ...db, service: created.on(db.pool), warned, pass: (ms: number) => (now += ms) };
}

const success = (hours: number, skipped = 0) => ({
  at: hoursAgo(hours),
  kind: 'auto',
  file_name: 'surface-auto-20261230T020000Z-v1.2.0.tar',
  bytes: '4096',
  skipped,
});

describe('system.get', () => {
  it('returns every part, in the shape the operation promises (AC-11)', async () => {
    const { service: system } = service({
      success: success(10),
      email: { lastSuccessAt: hoursAgo(2).toISOString() },
    });
    const ctx = { system } as unknown as HandlerContext;

    const status = SystemStatusSchema.parse(await get.run(ctx, {}));

    expect(status).toMatchObject({
      version: '1.2.0',
      commit: 'abc1234',
      schema: '0028_wakeful_backup',
      startedAt: hoursAgo(5).toISOString(),
      database: { ok: true, version: '17.2', bytes: 2048 },
      email: {
        configured: true,
        host: 'mail.example.com',
        port: 587,
        from: 'Surface <surface@example.com>',
        lastSuccessAt: hoursAgo(2).toISOString(),
        lastFailureAt: null,
        lastErrorCode: null,
      },
      backup: {
        schedule: ['02:00'],
        retention: 14,
        overdue: false,
        running: false,
        lastSuccess: { at: hoursAgo(10).toISOString(), bytes: 4096, skipped: 0 },
        lastFailure: null,
      },
      storage: { uploadsBytes: 300, uploadsCount: 2, backupsBytes: 0, freeBytes: 5_000_000_000 },
    });
  });

  it('says never backed up, failed, running and overdue', async () => {
    const never = await service({ createdAt: hoursAgo(1) }).service.read();
    expect(never.backup).toMatchObject({ lastSuccess: null, overdue: false });

    const late = await service({
      success: success(40),
      failure: { at: hoursAgo(1), error_code: 'NO_SPACE' },
      locked: true,
    }).service.read();
    expect(late.backup).toMatchObject({
      overdue: true,
      running: true,
      lastFailure: { at: hoursAgo(1).toISOString(), errorCode: 'NO_SPACE' },
    });
  });

  it('is never overdue with backups off', async () => {
    const off = await service({}, { backup: { schedule: null, retention: 14 } }).service.read();
    expect(off.backup).toMatchObject({ schedule: null, overdue: false });
  });

  /** A backup file as `surface backup` writes it, taken at `at` by `workspaceId`. */
  async function backupFile(at: string, workspaceId = WORKSPACE) {
    const dir = path.join(dataDir, 'backups');
    const uploads = path.join(dataDir, 'uploads');
    await mkdir(dir, { recursive: true });
    await mkdir(uploads, { recursive: true });
    const { db } = fakeDb({ workspaceId: () => Promise.resolve(workspaceId) });
    return createBackup(deps({ dir, uploads }, { db, now: () => new Date(at) }), 'auto');
  }

  it('counts a backup file no run records, as after a restore', async () => {
    const file = await backupFile('2026-12-30T09:00:00Z');

    const status = await service().service.read();

    expect(status.backup).toMatchObject({
      overdue: false,
      lastSuccess: { at: '2026-12-30T09:00:00.000Z', kind: 'auto', bytes: file.bytes },
    });
    expect(status.storage?.backupsBytes).toBe(file.bytes);
  });

  it.each([
    [
      'another workspace’s',
      async () => void (await backupFile('2026-12-30T09:00:00Z', OTHER_WORKSPACE)),
    ],
    [
      'a damaged one',
      async () => {
        const dir = path.join(dataDir, 'backups');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'surface-auto-20261230T090000Z-v1.2.0.tar'), 'garbage');
      },
    ],
    [
      'a truncated one',
      async () => {
        const file = await backupFile('2026-12-30T09:00:00Z');
        await truncate(file.path, 700);
      },
    ],
  ])('takes no backup file that is %s for a success', async (_name, make) => {
    await make();

    const status = await service().service.read();
    expect(status.backup).toMatchObject({ lastSuccess: null, overdue: true });

    // Neither does the catch-up at start: the run that is due still happens.
    const history = await withFiles(
      {
        readable: true,
        lastSkipped: 0,
        lastSuccess: undefined,
        workspaceCreatedAt: hoursAgo(1000),
        workspaceId: WORKSPACE,
      },
      path.join(dataDir, 'backups'),
      NOW,
    );
    expect(needsCatchUp(['02:00'], history, NOW)).toBe(true);
  });

  it('reads once for calls that arrive together', async () => {
    const { service: system, queries } = service();

    const [a, b, c] = await Promise.all([system.read(), system.read(), system.read()]);

    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(queries.filter((q) => q.includes('schema_migrations'))).toHaveLength(1);
  });

  it.each([
    ['schema', 'schema_migrations'],
    ['database', 'pg_database_size'],
    ['email', 'FROM system_status'],
    ['backup', 'pg_locks'],
    ['storage', 'FROM files'],
  ] as const)('returns %s as null when it fails, and the rest', async (part, broken) => {
    const { service: system, warned } = service({ broken });

    const status = SystemStatusSchema.parse(await system.read());

    expect(status[part]).toBeNull();
    const others = ['schema', 'database', 'email', 'backup', 'storage'] as const;
    for (const other of others.filter((name) => name !== part)) {
      expect(status[other], other).not.toBeNull();
    }
    expect(warned).toHaveLength(1);
  });

  it('reads sizes at most once a minute', async () => {
    const { service: system, queries, pass } = service();
    const sizes = () =>
      queries.filter((q) => q.includes('pg_database_size') || q.includes('FROM files')).length;

    await system.read();
    await system.read();
    expect(sizes()).toBe(2);
    pass(60_000);
    await system.read();
    expect(sizes()).toBe(4);
  });

  it('shows no email server without SMTP', async () => {
    const status = await service({}, { smtp: null }).service.read();
    expect(status.email).toMatchObject({ configured: false, host: null, port: null, from: null });
  });
});

describe('who may call system.* (AC-13)', () => {
  it.each([systemGet, systemSendTestEmail])('$name is for Admins, from a browser', (op) => {
    const can = (role: 'admin' | 'member') =>
      op.permission(bindPredicates(userActor({ userId: 'u', role, memberships: [] })).p, {}, {});
    expect(can('admin')).toBe(true);
    expect(can('member')).toBe(false);
    expect(op.sessionOnly).toBe(true);
    expect(HANDLERS.some((h) => h.op.name === op.name)).toBe(true);
  });
});
