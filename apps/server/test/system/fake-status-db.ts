/** The pool behind `createSystemService`, answering each of its queries from plain facts. */
import type { Pool } from '../../src/db/pool.js';

/** The workspace `fakeDb` backs up. */
export const WORKSPACE = '01930000-0000-7000-8000-000000000001';

export interface StatusFacts {
  email?: unknown;
  success?: { at: Date; kind: string; file_name: string; bytes: string; skipped: number };
  failure?: { at: Date; error_code: string | null };
  locked?: boolean;
  createdAt?: Date;
  /** A query holding this text fails. */
  broken?: string;
}

export function statusPool(facts: StatusFacts = {}) {
  const queries: string[] = [];
  const answer = (text: string): unknown[] => {
    if (text.includes('SAVEPOINT')) return [];
    if (text.includes('FROM schema_migrations')) return [{ tag: '0028_wakeful_backup' }];
    if (text.includes('pg_database_size')) return [{ bytes: '2048' }];
    if (text.includes("'server_version'")) return [{ version: '17.2 (Debian 17.2-1)' }];
    if (text.includes('FROM system_status')) return facts.email ? [{ value: facts.email }] : [];
    if (text.includes('FROM workspace')) {
      return facts.createdAt ? [{ id: WORKSPACE, created_at: facts.createdAt }] : [];
    }
    if (text.includes("status = 'succeeded'")) return facts.success ? [facts.success] : [];
    if (text.includes("status = 'failed'")) return facts.failure ? [facts.failure] : [];
    if (text.includes('pg_locks')) return facts.locked ? [{}] : [];
    if (text.includes('FROM files')) return [{ bytes: '300', count: '2' }];
    throw new Error(`Unexpected query: ${text}`);
  };
  const pool = {
    query: (text: string) => {
      queries.push(text);
      if (facts.broken && text.includes(facts.broken)) return Promise.reject(new Error('boom'));
      return Promise.resolve({ rows: answer(text) });
    },
  } as unknown as Pool;
  return { pool, queries };
}
