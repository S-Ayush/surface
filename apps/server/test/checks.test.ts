// SPEC-023 D34 / SPEC-004 §8 step 3: the UTF8 check runs before any migration.
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { checkServerEncoding } from '../src/db/checks.js';
import type { Pool, Queryable } from '../src/db/pool.js';
import { StartupError } from '../src/startup-error.js';

/** A fake query result: the one row `current_setting('server_encoding')` would return. */
function fakeQueryable(encoding: string | undefined): Queryable {
  return {
    query: () =>
      Promise.resolve({ rows: encoding === undefined ? [] : [{ encoding }], rowCount: 1 }),
  } as unknown as Queryable;
}

describe('checkServerEncoding', () => {
  it('passes a UTF8 database', async () => {
    await expect(checkServerEncoding(fakeQueryable('UTF8'))).resolves.toBeUndefined();
  });

  it.each(['SQL_ASCII', 'LATIN1'])(
    'throws a StartupError that names %s and says how to fix it',
    async (encoding) => {
      const error = await checkServerEncoding(fakeQueryable(encoding)).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StartupError);
      expect((error as StartupError).message).toBe(
        `The PostgreSQL database uses the ${encoding} encoding, but Surface needs UTF8 for search. Create the database with ENCODING 'UTF8' (the bundled postgres:17 image does), then restore your data into it with pg_dump and pg_restore.`,
      );
    },
  );

  it('fails when the server gives no encoding', async () => {
    await expect(checkServerEncoding(fakeQueryable(undefined))).rejects.toThrow(StartupError);
  });
});

describe('prepareDatabase order', () => {
  it('checks the encoding after the collations and before any migration', async () => {
    vi.resetModules();
    const order: string[] = [];
    vi.doMock('../src/db/checks.js', () => ({
      checkPostgresVersion: () => {
        order.push('version');
        return Promise.resolve('17.0');
      },
      checkCollations: () => {
        order.push('collations');
        return Promise.resolve();
      },
      checkServerEncoding: () => {
        order.push('encoding');
        return Promise.reject(new StartupError('not utf8'));
      },
      ensureExtensions: () => {
        order.push('extensions');
        return Promise.resolve();
      },
    }));
    const migrate = vi.fn(() => Promise.resolve({ applied: [] }));
    vi.doMock('../src/db/migrate.js', () => ({ migrate }));
    const { prepareDatabase } = await import('../src/db/prepare.js');

    await expect(
      prepareDatabase({} as Pool, { log: {} as Logger, appVersion: '0.0.0' }),
    ).rejects.toThrow('not utf8');
    expect(order).toEqual(['version', 'collations', 'encoding']);
    expect(migrate).not.toHaveBeenCalled();
    vi.doUnmock('../src/db/checks.js');
    vi.doUnmock('../src/db/migrate.js');
  });
});
