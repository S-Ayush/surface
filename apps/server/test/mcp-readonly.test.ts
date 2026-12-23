// PLAN-061 S2, SPEC-061 §4.8 (AC-23, E18): through `/mcp/readonly` no mutation starts, whatever
// the key, the operation, the input or the headers say, and the catalog and suggestions show only
// queries. The mark comes from the address (`ApiKeyScope.readOnly`), checked at executor step 3.
// The executor runs against a connection that fails the test if anything opens it.
import { propertyParameters } from '@surface/config/properties';
import {
  KEY_PERMISSIONS,
  READ_ONLY_MESSAGE,
  keyOperationProblem,
  userActor,
  type ApiKeyScope,
} from '@surface/domain';
import { registry } from '@surface/operations';
import fc from 'fast-check';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { createExecutor } from '../src/executor/execute.js';
import { HANDLERS } from '../src/handlers/index.js';
import { keyApp } from './key-app.js';

const connections: string[] = [];
const pool = {
  connect: () => {
    connections.push('connect');
    return Promise.reject(new Error('no database'));
  },
} as unknown as Pool;
const run = createExecutor({
  pool,
  registry,
  handlers: HANDLERS,
  log: pino({ level: 'silent' }),
  allowInternal: false,
  syncedModels: [],
});

const operations = registry.list();
// Internal (debug) and system-only operations are unknown to every key (SPEC-003 §6 step 2).
const mutations = operations.filter(
  (op) => op.kind === 'mutation' && op.internal !== true && op.systemOnly !== true,
);
const mutationNames = new Set(mutations.map((op) => op.name));

function actor(
  role: 'admin' | 'member',
  key: Omit<ApiKeyScope, 'id' | 'readOnly'>,
  readOnly: boolean,
) {
  return userActor({
    userId: 'u1',
    role,
    memberships: [],
    via: { kind: 'mcp', apiKey: { id: 'k1', ...key, ...(readOnly ? { readOnly: true } : {}) } },
  });
}

const keys = fc.record({
  permissions: fc.oneof(fc.constant(null), fc.subarray([...KEY_PERMISSIONS], { minLength: 0 })),
  teamIds: fc.oneof(fc.constant(null), fc.constant(['t1']), fc.constant([] as string[])),
  allowDestructive: fc.boolean(),
});
const roles = fc.constantFrom('admin', 'member');

describe('the read-only address (AC-23)', () => {
  it('starts no mutation, for any key, role and operation, and says why', async () => {
    connections.length = 0;
    await fc.assert(
      fc.asyncProperty(
        keys,
        roles,
        fc.constantFrom(...mutations),
        fc.jsonValue(),
        async (key, role, op, input) => {
          const outcome = await run.execute(op.name, input, actor(role, key, true));
          expect(outcome.ok).toBe(false);
          if (outcome.ok) return;
          expect(outcome.error.code).toBe('FORBIDDEN');
          // Session-only operations keep their own message; every other mutation gets this one.
          if (op.sessionOnly !== true) expect(outcome.error.message).toBe(READ_ONLY_MESSAGE);
        },
      ),
      propertyParameters({ seed: 61023, numRuns: 400 }, { full: true }),
    );
    expect(connections).toEqual([]);
  });

  it('refuses a full-access key every mutation, with any input, even an admin one (E18)', async () => {
    const full = actor('admin', { permissions: null, teamIds: null, allowDestructive: true }, true);
    for (const op of mutations) {
      for (const input of [{}, { anything: 1 }, null, 'x']) {
        const outcome = await run.execute(op.name, input, full);
        expect(outcome, op.name).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      }
    }
    expect(connections).toEqual([]);
  });

  it('shows only queries in the catalog, never more than /mcp shows', () => {
    fc.assert(
      fc.property(keys, roles, (key, role) => {
        const readOnly = run.operations(actor(role, key, true));
        const normal = run.operations(actor(role, key, false));
        expect(readOnly.every((op) => op.kind === 'query')).toBe(true);
        const normalNames = new Set(normal.map((op) => op.name));
        for (const op of readOnly) expect(normalNames.has(op.name)).toBe(true);
        // Nothing but the mutations is taken away.
        expect(readOnly.map((op) => op.name)).toEqual(
          normal.filter((op) => op.kind === 'query').map((op) => op.name),
        );
      }),
      propertyParameters({ seed: 61024, numRuns: 400 }, { full: true }),
    );
  });

  it('never gives a key more rights than /mcp does, operation by operation', () => {
    fc.assert(
      fc.property(keys, roles, fc.constantFrom(...operations), (key, role, op) => {
        const readOnly = keyOperationProblem(op, actor(role, key, true));
        const normal = keyOperationProblem(op, actor(role, key, false));
        if (normal !== undefined) expect(readOnly).toBeDefined();
        // A query is judged exactly as on /mcp.
        if (op.kind === 'query') expect(readOnly).toBe(normal);
      }),
      propertyParameters({ seed: 61025, numRuns: 600 }, { full: true }),
    );
  });

  it('leaves mutations out of "did you mean" suggestions', async () => {
    const typos = mutations.map((op) => op.name.slice(0, -1));
    await fc.assert(
      fc.asyncProperty(keys, roles, fc.constantFrom(...typos), async (key, role, typo) => {
        const outcome = await run.execute(typo, {}, actor(role, key, true));
        expect(outcome.ok).toBe(false);
        if (outcome.ok) return;
        const text = JSON.stringify(outcome.error);
        for (const name of mutationNames) {
          // A query can't be named like a mutation, so any mutation name here is a leak.
          expect(
            text.includes(`"${name}"`) || text.includes(` ${name}?`) || text.includes(`${name},`),
            name,
          ).toBe(false);
        }
      }),
      propertyParameters({ seed: 61026, numRuns: 300 }, { full: true }),
    );
  });

  it('finds nothing for a key that can only create (E19)', () => {
    const createOnly = actor(
      'member',
      { permissions: ['create_issues', 'create_comments'], teamIds: null, allowDestructive: false },
      true,
    );
    expect(run.operations(createOnly)).toEqual([]);
  });
});

describe('the address makes the actor read-only, never the request (E18)', () => {
  it('marks /mcp/readonly requests and no other', async () => {
    const k = await keyApp();
    try {
      const { token } = k.keys.add();
      const seen: { path: string; readOnly: boolean | undefined; kind: string }[] = [];
      // The executor stub of `keyApp` echoes who called; read the actor from the credential instead.
      for (const path of ['/mcp', '/mcp/readonly']) {
        const request = {
          headers: { authorization: `Bearer ${token}` },
          method: 'POST',
          routeOptions: { url: path },
        };
        const { credentialFor } = await import('../src/auth/credential.js');
        const credential = credentialFor(request);
        expect(credential.use).toBe('key');
        const caller = await k.credentials.caller(request as never);
        if (caller === undefined || 'invalidKey' in caller) throw new Error('expected a caller');
        seen.push({ path, readOnly: caller.actor.apiKey?.readOnly, kind: caller.actor.kind });
      }
      expect(seen).toEqual([
        { path: '/mcp', readOnly: undefined, kind: 'mcp' },
        { path: '/mcp/readonly', readOnly: true, kind: 'mcp' },
      ]);
      // The same key on the operations API is an `api` actor and not read-only.
      const ops = await k.credentials.caller({
        headers: { authorization: `Bearer ${token}` },
        method: 'POST',
        routeOptions: { url: '/api/ops/:name' },
      } as never);
      if (ops === undefined || 'invalidKey' in ops) throw new Error('expected a caller');
      expect({ kind: ops.actor.kind, readOnly: ops.actor.apiKey?.readOnly }).toEqual({
        kind: 'api',
        readOnly: undefined,
      });
    } finally {
      await k.close();
    }
  });
});
