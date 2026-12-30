// SPEC-071 §4.2: the `backup.restored` entry, as `pgRestoreDb` writes it into the restored database.
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { pgRestoreDb } from '../../src/backup/restore-db.js';
import type { Pool } from '../../src/db/pool.js';

const WORKSPACE = '01930000-0000-7000-8000-0000000000f1';

describe('auditRestore', () => {
  it('writes the workspace’s entry with the time of the backup, by the system', async () => {
    const statements: { text: string; values: unknown[] }[] = [];
    const pool = {
      query: (query: string | { text: string }, values: unknown[] = []) => {
        const text = typeof query === 'string' ? query : query.text;
        statements.push({ text, values });
        const rows = text.includes('FROM workspace') ? [{ id: WORKSPACE }] : [];
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    } as unknown as Pool;
    const db = pgRestoreDb(pool, {
      log: pino({ level: 'silent' }),
      appVersion: '1.0.0',
      migrations: [],
    });
    await db.auditRestore('2026-12-29T03:00:00.000Z');
    const insert = statements.find((s) => s.text.startsWith('insert into "audit_log"'));
    expect(insert?.values).toEqual(
      expect.arrayContaining(['backup.restored', 'system', 'workspace', WORKSPACE]),
    );
    expect(JSON.stringify(insert?.values)).toContain('2026-12-29T03:00:00.000Z');
  });
});
