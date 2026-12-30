// SPEC-071 AC-2, AC-3, E-1, E-2, §4.4: the executor writes entries inside the operation's
// transaction. Fake connection and repo: no database (the Postgres version is held).
import { userActor, type Actor } from '@surface/domain';
import { createRegistry, defineOperation } from '@surface/operations';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AuditEntry } from '../src/audit/store.js';
import type { Pool } from '../src/db/pool.js';
import createResetLink from '../src/handlers/account/create-reset-link.js';
import { handler, type HandlerContext } from '../src/executor/context.js';
import { createExecutor } from '../src/executor/execute.js';
import type { RowChange, TransactionRepo } from '../src/sync/repo.js';

const act = defineOperation({
  name: 'debug.act',
  kind: 'mutation',
  domain: 'debug',
  summary: 'Act (test only)',
  description: 'Test fixture: runs a handler written by the test.',
  keywords: ['test', 'audit'],
  input: z.object({}),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}],
});

const read = defineOperation({
  name: 'debug.read',
  kind: 'query',
  domain: 'debug',
  summary: 'Read (test only)',
  description: 'Test fixture: a query that runs a handler written by the test.',
  keywords: ['test', 'audit'],
  input: z.object({}),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}],
});

const exporting = (ctx: HandlerContext) =>
  ctx.audit('issues.exported', { count: 3, kind: 'csv' }, 'issues exported');

const ID = '01930000-0000-7000-8000-000000000001';
const ADA = '01930000-0000-7000-8000-000000000002';
const KEY = {
  id: '01930000-0000-7000-8000-000000000a01',
  permissions: null,
  teamIds: null,
  allowDestructive: false,
};
const PERSON = userActor({ userId: ADA, role: 'admin', memberships: [] });
const MCP: Actor = userActor({
  userId: ADA,
  role: 'admin',
  memberships: [],
  via: { kind: 'mcp', apiKey: KEY },
});
const CHANGE: RowChange = { action: 'U', model: 'Issue', id: ID, groups: [], row: {} };

function setup(
  run: (ctx: HandlerContext) => void | Promise<void>,
  {
    changes = [] as RowChange[],
    failWrite = false,
    failAlone = false,
    kind = 'mutation',
    /** What the transaction answers when asked which teams the changed content belongs to. */
    found = [] as object[],
  } = {},
) {
  const statements: string[] = [];
  const written: AuditEntry[] = [];
  const refused: AuditEntry[] = [];
  const client = {
    query: (query: string | { text: string }) => {
      const text = typeof query === 'string' ? query : query.text;
      statements.push(text.split(' ')[0] ?? '');
      return Promise.resolve({ rows: text.includes('UNION') ? found : [], rowCount: 0 });
    },
    release: () => undefined,
  };
  const repo = {
    changes: () => changes,
    flush: () => Promise.resolve({}),
    unloggedDeletes: () => [],
  } as unknown as TransactionRepo;
  const executor = createExecutor({
    pool: { connect: () => Promise.resolve(client) } as unknown as Pool,
    registry: createRegistry([act, read]),
    handlers: [
      handler(kind === 'query' ? read : act, async (ctx) => {
        await run(ctx);
        return {};
      }),
    ],
    log: pino({ level: 'silent' }),
    allowInternal: false,
    repoFactory: () => repo,
    writeAudit: (_tx, entries) => {
      statements.push('AUDIT');
      if (failWrite) return Promise.reject(new Error('relation does not exist'));
      written.push(...entries);
      return Promise.resolve();
    },
    writeAlone: (entries) => {
      statements.push('REFUSAL');
      if (failAlone) return Promise.reject(new Error('relation does not exist'));
      refused.push(...entries);
      return Promise.resolve();
    },
  });
  return { executor, statements, written, refused };
}

const roleChange = (ctx: HandlerContext) =>
  ctx.audit('user.role_changed', { userId: ID, from: 'member', to: 'admin' }, 'role changed');

describe('audit entries in the executor', () => {
  it('writes the entry before the commit, with the caller and address (AC-3)', async () => {
    const t = setup(roleChange);
    const result = await t.executor.execute('debug.act', {}, PERSON, { ip: '10.0.0.7' });
    expect(result.ok).toBe(true);
    expect(t.statements).toEqual(['BEGIN', 'AUDIT', 'COMMIT']);
    expect(t.written).toMatchObject([
      { action: 'user.role_changed', actorKind: 'user', actorId: ADA, ip: '10.0.0.7' },
    ]);
  });

  it('rolls the operation back when the insert fails (AC-3, D4)', async () => {
    const t = setup(roleChange, { failWrite: true });
    const result = await t.executor.execute('debug.act', {}, PERSON);
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
    expect(t.statements).toEqual(['BEGIN', 'AUDIT', 'ROLLBACK']);
  });

  it('adds nothing to an operation that is not audited', async () => {
    const t = setup(() => undefined, { changes: [CHANGE] });
    await t.executor.execute('debug.act', {}, PERSON);
    expect(t.statements).toEqual(['BEGIN', 'COMMIT']);
  });

  it('writes nothing when the handler refuses (E-1)', async () => {
    const t = setup((ctx) => {
      roleChange(ctx);
      throw new Error('no');
    });
    await t.executor.execute('debug.act', {}, PERSON);
    expect(t.statements).toEqual(['BEGIN', 'ROLLBACK']);
  });

  it('stores a refusal after the rollback, but not one during a lockout', async () => {
    const t = setup((ctx) => {
      ctx.storeRefusal?.('auth.login_failed', { userId: ADA, reason: 'incorrect' }, 'refused');
      ctx.storeRefusal?.('auth.login_failed', { userId: ADA, reason: 'locked' }, 'refused');
      throw new Error('no');
    });
    await t.executor.execute('debug.act', {}, PERSON);
    expect(t.statements).toEqual(['BEGIN', 'ROLLBACK', 'REFUSAL']);
    expect(t.refused).toMatchObject([
      { action: 'auth.login_failed', data: { reason: 'incorrect' } },
    ]);
  });
});

describe('operation.executed through the executor (AC-2)', () => {
  it('is written for an MCP change with no event of its own, and not for a web user', async () => {
    const web = setup(() => undefined, { changes: [CHANGE] });
    await web.executor.execute('debug.act', {}, PERSON);
    expect(web.written).toEqual([]);

    const mcp = setup(() => undefined, { changes: [CHANGE] });
    await mcp.executor.execute('debug.act', {}, MCP, { ip: '10.0.0.8' });
    expect(mcp.written).toMatchObject([
      {
        action: 'operation.executed',
        actorKind: 'mcp',
        apiKeyId: KEY.id,
        targetType: 'issue',
        targetId: ID,
        data: { operation: 'debug.act', count: 1 },
      },
    ]);
    expect(mcp.statements).toEqual(['BEGIN', 'AUDIT', 'COMMIT']);
  });
});

describe('the teams of an entry (§5)', () => {
  it('stores the team of the content a changed row points at, though the row has none', async () => {
    const favorite: RowChange = {
      action: 'I',
      model: 'Favorite',
      id: ID,
      groups: [`user:${ADA}`],
      row: { issueId: ID },
    };
    const team = '01930000-0000-7000-8000-0000000000e1';
    const t = setup(() => undefined, { changes: [favorite], found: [{ id: team }] });
    await t.executor.execute('debug.act', {}, MCP);
    expect(t.written).toMatchObject([{ action: 'operation.executed', teamIds: [team] }]);
  });
});

describe('a query that audits (SPEC-062 §6.1)', () => {
  it('stores its entry after the query’s own transaction', async () => {
    const { executor, statements, refused } = setup(exporting, { kind: 'query' });
    const result = await executor.execute('debug.read', {}, PERSON, { ip: '127.0.0.1' });
    expect(result.ok).toBe(true);
    expect(refused).toMatchObject([{ action: 'issues.exported', actorId: ADA, ip: '127.0.0.1' }]);
    expect(statements.indexOf('REFUSAL')).toBeGreaterThan(statements.indexOf('COMMIT'));
  });

  it('refuses the query when the entry can’t be stored', async () => {
    const { executor } = setup(exporting, { kind: 'query', failAlone: true });
    const result = await executor.execute('debug.read', {}, PERSON);
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });
});

describe('an Admin’s reset link (user.createResetLink)', () => {
  const ZOE = '01930000-0000-7000-8000-000000000003';
  const URL_WITH_TOKEN = 'https://surface.test/reset?token=s3cret-token';
  const createsLink = async (ctx: HandlerContext) => {
    const links = {
      passwordReset: () => Promise.resolve({ url: URL_WITH_TOKEN, expiresAt: new Date() }),
    };
    const refs = { user: { id: ZOE } };
    await createResetLink.run({ ...ctx, refs, links } as unknown as HandlerContext, {} as never);
  };

  it.each([
    ['the web app', PERSON, { actorKind: 'user' }],
    ['an API key', MCP, { actorKind: 'mcp', apiKeyId: KEY.id }],
  ])('records who made it and for whom, from %s, never the link', async (_from, actor, via) => {
    const t = setup(createsLink);
    const result = await t.executor.execute('debug.act', {}, actor, { ip: '10.0.0.9' });
    expect(result.ok).toBe(true);
    expect(t.written).toMatchObject([
      {
        action: 'auth.reset_link_created',
        actorId: ADA,
        targetType: 'user',
        targetId: ZOE,
        ip: '10.0.0.9',
        ...via,
      },
    ]);
    expect(t.written).toHaveLength(1);
    expect(JSON.stringify(t.written)).not.toContain('s3cret');
  });
});
