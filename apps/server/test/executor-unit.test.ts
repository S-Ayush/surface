// Executor building blocks that need no database: suggestions, ids, retry detection, errors,
// and who may call a `systemOnly` operation (against a connection that answers nothing).
import { systemActor, userActor, type Actor, type ApiKeyScope } from '@surface/domain';
import { createRegistry, defineOperation, registry, toOpenApi } from '@surface/operations';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Pool } from '../src/db/pool.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { handler } from '../src/executor/context.js';
import { ERROR_CODES, HTTP_STATUS } from '../src/executor/errors.js';
import { createExecutor, missingHandlers } from '../src/executor/execute.js';
import { editDistance, nearestNames } from '../src/executor/suggest.js';
import { isRetryable } from '../src/executor/transaction.js';
import { HANDLERS } from '../src/handlers/index.js';
import { ROUTE_ERROR_STATUS } from '../src/http/errors.js';

describe('nearestNames', () => {
  const names = ['team.update', 'team.create', 'team.list', 'user.setRole', 'issue.update'];

  it('suggests only close names when there are some', () => {
    expect(nearestNames('team.updte', names)).toEqual(['team.update']);
    expect(nearestNames('Team.Update', names)).toEqual(['team.update']);
  });

  it('falls back to names in the same domain', () => {
    expect(nearestNames('team.rename', names)).toEqual(['team.create', 'team.update', 'team.list']);
  });

  it('suggests nothing for a name unlike any operation', () => {
    expect(nearestNames('completely.different', names)).toEqual([]);
  });

  it('skips the search for absurdly long names', () => {
    expect(nearestNames(`team.${'x'.repeat(10_000)}`, names)).toEqual([]);
  });

  it('computes edit distance', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('', 'abc')).toBe(3);
  });
});

describe('uuidv7', () => {
  it('is a version 7, RFC 9562 variant UUID carrying the current time', () => {
    const before = Date.now();
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const ms = parseInt(id.replaceAll('-', '').slice(0, 12), 16);
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(Date.now() + 1);
  });

  it('keeps creation order for ids made in the same millisecond', () => {
    const ids = Array.from({ length: 5000 }, () => uuidv7());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('isRetryable (E5)', () => {
  it('retries serialization failures and deadlocks, also when wrapped', () => {
    expect(isRetryable(Object.assign(new Error('x'), { code: '40001' }))).toBe(true);
    expect(isRetryable(new Error('wrapped', { cause: { code: '40P01' } }))).toBe(true);
    expect(isRetryable(Object.assign(new Error('x'), { code: '23505' }))).toBe(false);
    expect(isRetryable('40001')).toBe(false);
  });
});

describe('error codes', () => {
  it('map to the SPEC-003 §9 HTTP statuses', () => {
    expect(ERROR_CODES.map((code) => [code, HTTP_STATUS[code]])).toEqual([
      ['INVALID_INPUT', 400],
      ['UNAUTHENTICATED', 401],
      ['UNKNOWN_OPERATION', 404],
      ['NOT_FOUND', 404],
      ['FORBIDDEN', 403],
      ['CONFLICT', 409],
      ['RATE_LIMITED', 429],
      ['CLIENT_OUTDATED', 426],
      ['INTERNAL', 500],
    ]);
  });

  it('are all listed with their statuses in the OpenAPI Error response, the routes’ own too', () => {
    const doc = toOpenApi(registry.list(), { version: '0.0.0' });
    const { description } = (doc.components as { responses: { Error: { description: string } } })
      .responses.Error;
    const listed = [...description.matchAll(/\b([A-Z][A-Z_]+) (\d{3})\b/g)].map(
      ([, code, status]) => `${code} ${status}`,
    );
    const answered = [
      ...ERROR_CODES.map((code) => `${code} ${HTTP_STATUS[code]}`),
      ...Object.entries(ROUTE_ERROR_STATUS).map(([code, status]) => `${code} ${status}`),
    ];
    expect(listed.sort()).toEqual(answered.sort());
  });
});

describe('handlers', () => {
  it('exist for every operation in the registry', () => {
    expect(missingHandlers(registry, HANDLERS)).toEqual([]);
  });
});

describe('a systemOnly operation (SPEC-003 §6 step 2)', () => {
  const sweep = defineOperation({
    name: 'issue.sweepFixture',
    kind: 'mutation',
    domain: 'issue',
    summary: 'Sweep issues (fixture)',
    description: 'Test fixture: a job-only operation that does nothing.',
    keywords: ['sweep issues', 'job fixture'],
    input: z.object({}),
    output: z.object({ ran: z.boolean() }),
    permission: () => true,
    destructive: false,
    examples: [{}],
    systemOnly: true,
  });
  // Answers nothing, except the sync client's ledger row: registered to u1, nothing sent yet.
  const client = {
    query: (text: string) =>
      Promise.resolve(
        text.includes('FROM client_mutations WHERE client_id')
          ? { rows: [{ user_id: 'u1', last_seq: '0', stored: null }], rowCount: 1 }
          : { rows: [], rowCount: 0 },
      ),
    release() {},
  };
  // Only `connect`, `query` and `release` are used; pg's overloads are more than a stand-in can match.
  const pool = { connect: () => Promise.resolve(client) } as unknown as Pool;
  const executor = (allowInternal: boolean) =>
    createExecutor({
      pool,
      registry: createRegistry([sweep]),
      handlers: [handler(sweep, () => Promise.resolve({ ran: true }))],
      log: pino({ level: 'silent' }),
      allowInternal,
      syncedModels: [],
    });
  const apiKey = { id: 'k1', permissions: null, teamIds: null, allowDestructive: true } as const;
  const admin = { userId: 'u1', role: 'admin', memberships: [] } as const;
  const people: [string, Actor][] = [
    ['user', userActor(admin)],
    ['api', userActor({ ...admin, via: { kind: 'api', apiKey } })],
    ['mcp', userActor({ ...admin, via: { kind: 'mcp', apiKey } })],
  ];

  it.each(people)(
    'is UNKNOWN_OPERATION for a %s actor, in production and outside it',
    async (_, actor) => {
      for (const allowInternal of [false, true]) {
        const run = executor(allowInternal);
        const outcome = await run.execute('issue.sweepFixture', {}, actor);
        expect(outcome).toMatchObject({
          ok: false,
          error: { code: 'UNKNOWN_OPERATION', message: 'Unknown operation "issue.sweepFixture".' },
        });
        // A near miss gets no "Did you mean": the suggestions never name it either.
        const near = await run.execute('issue.sweepFixtur', {}, actor);
        expect(near).toMatchObject({
          ok: false,
          error: { code: 'UNKNOWN_OPERATION', message: 'Unknown operation "issue.sweepFixtur".' },
        });
        expect(run.operations(actor)).toEqual([]);
      }
    },
  );

  it('is rejected as UNKNOWN_OPERATION when a user sends it over sync, in production and outside it', async () => {
    for (const allowInternal of [false, true]) {
      const outcome = await executor(allowInternal).executeSynced(
        'issue.sweepFixture',
        {},
        userActor(admin),
        { clientId: 'c1', seq: 1 },
      );
      // Recorded as the seq's rejected result, so the client's queue moves on (SPEC-002 §4.4).
      expect(outcome).toEqual({
        kind: 'result',
        result: {
          seq: 1,
          status: 'error',
          error: { code: 'UNKNOWN_OPERATION', message: 'Unknown operation "issue.sweepFixture".' },
        },
      });
    }
  });

  it('runs for the system actor, and is never listed, even for it', async () => {
    for (const allowInternal of [false, true]) {
      const outcome = await executor(allowInternal).execute(
        'issue.sweepFixture',
        {},
        systemActor(),
      );
      expect(outcome).toMatchObject({ ok: true, result: { ran: true } });
      expect(executor(allowInternal).operations(systemActor())).toEqual([]);
    }
  });
});

// SPEC-060 §5.2 and §5.6, AC-6: the key check runs at step 3, before the input is read, and the
// catalog and the "did you mean" suggestions use the same check. The connection answers nothing,
// so reaching it would fail these tests.
describe('what an API key can run, see and be told about (SPEC-060 §5.2)', () => {
  const pool = { connect: () => Promise.reject(new Error('no database')) } as unknown as Pool;
  const run = createExecutor({
    pool,
    registry,
    handlers: HANDLERS,
    log: pino({ level: 'silent' }),
    allowInternal: false,
    syncedModels: [],
  });
  const owner = { userId: 'u1', role: 'admin', memberships: [] } as const;
  const keyActor = (permissions: ApiKeyScope['permissions'], kind: 'api' | 'mcp' = 'api') =>
    userActor({
      ...owner,
      via: {
        kind,
        apiKey: { id: 'k1', permissions, teamIds: null, allowDestructive: true },
      },
    });
  const sessionOnlyNames = registry
    .list()
    .filter((op) => op.sessionOnly === true)
    .map((op) => op.name);

  it.each(['api', 'mcp'] as const)(
    'refuses a session-only operation to a %s key with FORBIDDEN, before reading its input',
    async (kind) => {
      expect(sessionOnlyNames.length).toBeGreaterThan(0);
      for (const name of sessionOnlyNames) {
        // `{}` is invalid input for each of them: INVALID_INPUT would mean the input was read.
        const outcome = await run.execute(name, {}, keyActor(null, kind));
        expect(outcome, name).toMatchObject({
          ok: false,
          error: {
            code: 'FORBIDDEN',
            message: `${name} can't be run with an API key. Sign in to Surface to do this.`,
          },
        });
      }
    },
  );

  it('names the missing permission before reading the input', async () => {
    const outcome = await run.execute('issue.update', {}, keyActor(['read']));
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: 'This API key needs the Write permission to run issue.update.',
      },
    });
  });

  it('leaves session-only operations, and anything the permissions refuse, out of a key’s catalog', () => {
    const full = run.operations(keyActor(null)).map((op) => op.name);
    for (const name of sessionOnlyNames) expect(full, name).not.toContain(name);
    expect(full).toContain('issue.update');
    expect(full).toContain('workspace.update');

    const read = run.operations(keyActor(['read']));
    expect(read.length).toBeGreaterThan(0);
    expect(read.every((op) => op.kind === 'query' && op.keyPermission !== 'admin')).toBe(true);

    expect(run.operations(keyActor([])).map((op) => op.name)).toEqual([]);
    expect(run.operations(keyActor(['create_issues'])).map((op) => op.name)).toEqual([
      'issue.create',
    ]);

    // A browser session still sees them: they are for people.
    const session = run.operations(userActor(owner)).map((op) => op.name);
    for (const name of sessionOnlyNames) expect(session, name).toContain(name);
  });

  // SPEC-060 §5.6: a Member who owns a full-access key can't run Admin operations, so the key is
  // neither allowed them at step 3 nor told they exist. The 'admin' operation's own p.admin() stays.
  it('refuses an Admin operation to a full-access key with a Member owner at step 3, and hides it', async () => {
    const adminOps = registry
      .list()
      .filter((op) => op.keyPermission === 'admin' && op.sessionOnly !== true);
    expect(adminOps.map((op) => op.name).sort()).toEqual([
      'audit.list',
      'invite.list',
      'invite.revoke',
      'issue.purge',
      'workspace.update',
    ]);
    const memberKey = (permissions: ApiKeyScope['permissions']) =>
      userActor({
        userId: 'u2',
        role: 'member',
        memberships: [],
        via: {
          kind: 'api',
          apiKey: { id: 'k2', permissions, teamIds: null, allowDestructive: true },
        },
      });
    const adminNames = adminOps.map((op) => op.name);
    for (const name of adminNames) {
      const outcome = await run.execute(name, {}, memberKey(null));
      expect(outcome, name).toMatchObject({
        ok: false,
        error: {
          code: 'FORBIDDEN',
          message: `${name} needs an Admin. This API key's owner isn't one.`,
        },
      });
    }
    const memberCatalog = run.operations(memberKey(null)).map((op) => op.name);
    for (const name of adminNames) expect(memberCatalog, name).not.toContain(name);
    expect(memberCatalog).toContain('issue.update');
    // An Admin owner sees them, with full access or the Admin permission.
    for (const permissions of [null, ['admin' as const]]) {
      const names = run.operations(keyActor(permissions)).map((op) => op.name);
      for (const name of adminNames) expect(names, name).toContain(name);
    }
    // And is not told about them by a suggestion either.
    const hint = await run.execute('workspace.updat', {}, memberKey(null));
    expect(hint.ok ? '' : hint.error.message).not.toContain('workspace.update');
    const adminHint = await run.execute('workspace.updat', {}, keyActor(null));
    expect(adminHint.ok ? '' : adminHint.error.message).toContain('workspace.update');
  });

  it.each(['api', 'mcp'] as const)(
    'refuses every operation to an %s actor with no key details, and lists and suggests none',
    async (kind) => {
      const bare: Actor = { ...userActor(owner), kind };
      expect(bare.apiKey).toBeUndefined();
      const outcome = await run.execute('issue.get', {}, bare);
      expect(outcome).toMatchObject({
        ok: false,
        error: {
          code: 'FORBIDDEN',
          message:
            "This request has no API key permissions, so it can't run issue.get. Use a valid API key.",
        },
      });
      const session = await run.execute(sessionOnlyNames[0] ?? '', {}, bare);
      expect(session.ok ? '' : session.error.message).toMatch(/can't be run with an API key/);
      expect(run.operations(bare)).toEqual([]);
      const typo = await run.execute('issue.ge', {}, bare);
      expect(typo.ok ? '' : typo.error.message).not.toContain('issue.get');
    },
  );

  it('never suggests an operation the key could not run, but does for a session', async () => {
    // One letter off a session-only name, and a name in the same domain as one.
    for (const typo of ['user.setRol', 'invite.creat', 'session.revokeOther', 'team.addMembe']) {
      const forKey = await run.execute(typo, {}, keyActor(null));
      expect(forKey).toMatchObject({ ok: false, error: { code: 'UNKNOWN_OPERATION' } });
      // Only the suggestions: the message repeats the name the caller typed.
      const hint = (forKey.ok ? '' : forKey.error.message).split('Did you mean')[1] ?? '';
      for (const name of sessionOnlyNames) expect(hint, `${typo} → ${name}`).not.toContain(name);
    }
    const forSession = await run.execute('user.setRol', {}, userActor(owner));
    expect(forSession.ok ? '' : forSession.error.message).toContain('user.setRole');

    // A Read key is not told the names of mutations either.
    const readKey = await run.execute('issue.updat', {}, keyActor(['read']));
    expect(readKey.ok ? '' : readKey.error.message).not.toContain('issue.update');
  });
});
