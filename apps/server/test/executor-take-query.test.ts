// PLAN-061 S3, SPEC-061 §4.4 (AC-17): `Executor.takeQuery` takes from the same query bucket a
// query operation uses, and nothing else. Sessions and the system actor are never limited here.
import { systemActor, userActor, type Actor } from '@surface/domain';
import { registry } from '@surface/operations';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { createExecutor } from '../src/executor/execute.js';
import { tokenBucket } from '../src/executor/rate-limit.js';
import { HANDLERS } from '../src/handlers/index.js';

const key = (id: string): Actor =>
  userActor({
    userId: 'u1',
    role: 'admin',
    memberships: [],
    via: { kind: 'mcp', apiKey: { id, permissions: null, teamIds: null, allowDestructive: false } },
  });

function executorWith(queriesPerMinute: number, mutationsPerMinute = 100) {
  return createExecutor({
    pool: { connect: () => Promise.reject(new Error('no database')) } as unknown as Pool,
    registry,
    handlers: HANDLERS,
    log: pino({ level: 'silent' }),
    allowInternal: false,
    syncedModels: [],
    rateLimiter: tokenBucket({ queriesPerMinute, mutationsPerMinute }, () => 0),
  });
}

describe('Executor.takeQuery', () => {
  it('denies a key once its query allowance is used, with the seconds to wait', () => {
    const executor = executorWith(2);
    const actor = key('k1');
    expect(executor.takeQuery(actor)).toEqual({ allowed: true });
    expect(executor.takeQuery(actor)).toEqual({ allowed: true });
    const third = executor.takeQuery(actor);
    expect(third.allowed).toBe(false);
    if (!third.allowed) expect(third.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('counts each key on its own', () => {
    const executor = executorWith(1);
    expect(executor.takeQuery(key('a')).allowed).toBe(true);
    expect(executor.takeQuery(key('b')).allowed).toBe(true);
    expect(executor.takeQuery(key('a')).allowed).toBe(false);
  });

  it('draws from the query bucket, not the mutation one', () => {
    const executor = executorWith(1, 100);
    expect(executor.takeQuery(key('k1')).allowed).toBe(true);
    expect(executor.takeQuery(key('k1')).allowed).toBe(false);
  });

  it('never limits a signed-in session or the system actor', () => {
    const executor = executorWith(1);
    const session = userActor({ userId: 'u2', role: 'member', memberships: [] });
    for (let i = 0; i < 5; i += 1) {
      expect(executor.takeQuery(session).allowed).toBe(true);
      expect(executor.takeQuery(systemActor()).allowed).toBe(true);
    }
  });

  it('shares the allowance with the queries the executor runs', async () => {
    const executor = executorWith(1);
    const actor = key('k1');
    // The query is refused by the second call whatever happens inside it: the bucket is the same.
    expect(executor.takeQuery(actor).allowed).toBe(true);
    const run = await executor.execute('issue.get', { issue: 'ENG-1' }, actor);
    expect(run).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
  });
});
