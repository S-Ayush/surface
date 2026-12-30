// A stand-in for the pool `pgBackupDb` uses: a live state, and a copy of it for a client that
// opened a repeatable-read transaction, as Postgres's snapshot would be.
import type { Pool } from '../../src/db/pool.js';
import { MIGRATIONS } from './fixtures.js';

export interface State {
  /** Storage keys of the `files` rows. */
  files: string[];
  /** The workspace's id, or none. */
  workspace: string | undefined;
  syncPosition: number;
}

export const WORKSPACE = '01930000-0000-7000-8000-000000000001';

export function fakePg(initial: Partial<State> = {}) {
  const live: State = { files: [], workspace: WORKSPACE, syncPosition: 7, ...initial };
  const queries: string[] = [];
  const runs = new Map<string, unknown[]>();

  function answer(state: State, text: string, values: unknown[]) {
    queries.push(text);
    if (text.includes('advisory')) return [{ locked: true }];
    if (text.includes('pg_export_snapshot')) return [{ id: '00000003-000001B3-1' }];
    if (text.includes('pg_database_size')) return [{ database: '1000', uploads: '1000' }];
    if (text.includes('server_version_num')) return [{ num: '170000' }];
    if (text.includes('FROM schema_migrations')) return MIGRATIONS.map((tag) => ({ tag }));
    if (text.includes('FROM sync_state')) return [{ v: String(state.syncPosition) }];
    if (text.includes('FROM files')) return state.files.map((key) => ({ storage_key: key }));
    if (text.includes('FROM workspace')) {
      return state.workspace
        ? [{ id: state.workspace, created_at: new Date('2026-01-01T00:00:00Z') }]
        : [];
    }
    if (text.includes('backup_runs')) {
      if (text.startsWith('INSERT') || text.includes("status = 'succeeded'")) {
        runs.set(String(values[0]), values);
      }
    }
    return [];
  }

  const query =
    (state: () => State) =>
    (text: string, values: unknown[] = []) =>
      Promise.resolve({ rows: answer(state(), text, values) });

  const pool = {
    query: query(() => live),
    connect: () => {
      let snapshot: State | undefined;
      const read = query(() => snapshot ?? live);
      const client = {
        on: () => client,
        off: () => client,
        release: () => {},
        query: (text: string, values?: unknown[]) => {
          if (text.includes('REPEATABLE READ')) snapshot = structuredClone(live);
          if (/^(COMMIT|ROLLBACK)/.test(text)) snapshot = undefined;
          return read(text, values);
        },
      };
      return Promise.resolve(client);
    },
  };
  return { pool: pool as unknown as Pool, live, queries, runs };
}
