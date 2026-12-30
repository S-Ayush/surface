// SPEC-071 §4.2, AC-1: each place that records an event does record it, and every entry point hands
// the client address on. Handlers run on stand-in contexts: no database.
import { readFileSync } from 'node:fs';
import { userActor } from '@surface/domain';
import { getTableName, type Table } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { PROJECT_HANDLERS } from '../src/handlers/projects/index.js';
import addMember from '../src/handlers/teams/add-member.js';
import removeMember from '../src/handlers/teams/remove-member.js';
import updateWorkspace from '../src/handlers/workspace/update.js';
import { buildApp } from '../src/app.js';
import { SessionAuth } from '../src/auth/sessions.js';
import type { WithTransaction } from '../src/executor/transaction.js';
import { Lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import type { EmailOutbox } from '../src/jobs/email.js';
import { FakeAttempts, FakeAuthStore } from './auth-fakes.js';
import { captureLogs, fakeWebDir, testConfig } from './helpers.js';
import { keyApp, type KeyApp } from './key-app.js';

const ADA = '01930000-0000-7000-8000-000000000001';
const ZOE = '01930000-0000-7000-8000-000000000002';
const TEAM = '01930000-0000-7000-8000-0000000000e1';
const PROJECT = '01930000-0000-7000-8000-000000000102';
const NOW = new Date('2026-12-30T10:00:00Z');
const stamps = { createdAt: NOW, updatedAt: NOW };

/** A transaction whose selects answer by table name, however they are filtered or locked. */
function tables(rows: Record<string, readonly object[]>) {
  const from = (table: Table) => {
    const found = Promise.resolve(rows[getTableName(table)] ?? []);
    const chain: object = new Proxy(found, {
      get: (target, key) => (key === 'then' ? target.then.bind(target) : () => chain),
    });
    return chain;
  };
  return { select: () => ({ from }) };
}

function context(rows: Record<string, readonly object[]>, extra: object = {}) {
  const audit = vi.fn();
  const ctx = {
    actor: userActor({ userId: ADA, role: 'admin', memberships: [] }),
    tx: tables(rows),
    repo: {
      insert: (_model: string, row: object) => Promise.resolve(row),
      update: (_model: string, _id: string, patch: object) =>
        Promise.resolve({ id: ADA, name: 'Acme', logoFileId: null, ...stamps, ...patch }),
      updateWhere: () => Promise.resolve(),
      deleteWhere: () => Promise.resolve(),
      purge: () => Promise.resolve(),
    },
    emit: () => undefined,
    now: () => NOW,
    audit,
    ...extra,
  } as unknown as HandlerContext;
  return { ctx, audit };
}

describe('the handlers that record', () => {
  it('workspace.updated: the names of the changed fields, never their values', async () => {
    const { ctx, audit } = context(
      { workspace: [{ id: ADA }] },
      {
        query: {
          get: () => Promise.resolve({ id: ADA, name: 'Old', logoFileId: null, ...stamps }),
        },
      },
    );
    await updateWorkspace.run(ctx, { name: 'Secret new name' });
    expect(audit.mock.calls).toEqual([
      ['workspace.updated', { workspaceId: ADA, changes: ['name'] }, 'workspace updated'],
    ]);
  });

  it.each([
    ['team.member_added', addMember, []],
    ['team.member_removed', removeMember, [{ id: 'm1', n: 2 }]],
  ] as const)('%s: for a private team only', async (event, run, memberships) => {
    for (const isPrivate of [true, false]) {
      const { ctx, audit } = context({ team_memberships: memberships, teams: [] });
      const refs = { team: { id: TEAM, key: 'SEC', private: isPrivate }, user: { id: ZOE } };
      await run.run({ ...ctx, refs }, {} as never);
      expect((audit.mock.calls as unknown[][]).map(([name, fields]) => [name, fields])).toEqual(
        isPrivate ? [[event, { teamId: TEAM, userId: ZOE, byAdmin: true }]] : [],
      );
    }
  });

  it('project.purged: with the project’s teams, read before their rows go', async () => {
    const expire = PROJECT_HANDLERS.find((h) => h.op.name === 'project.expire');
    const { ctx, audit } = context({
      projects: [{ id: PROJECT, leadTeamId: TEAM, deletedAt: new Date(0) }],
      project_teams: [{ id: 'pt1', teamId: TEAM }],
    });
    const refs = { project: { id: PROJECT } };
    await expire?.run({ ...ctx, refs }, {} as never);
    expect(audit).toHaveBeenCalledWith(
      'project.purged',
      { projectId: PROJECT, teamIds: [TEAM, TEAM] },
      'project purged',
    );
  });
});

describe('the client address reaches the executor (§4.4)', () => {
  let open: KeyApp | undefined;
  afterEach(async () => {
    await open?.app.close();
  });

  it('from POST /api/ops and from MCP', async () => {
    open = await keyApp();
    const { token } = open.keys.add({ userId: ADA });
    const headers = { authorization: `Bearer ${token}` };
    await open.app.inject({
      method: 'POST',
      url: '/api/ops/team.create',
      headers,
      payload: { input: { name: 'Design' } },
      remoteAddress: '192.0.2.9',
    });
    await open.app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'execute_operation',
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'execute_operation',
          arguments: { operation: 'team.create', input: { name: 'Design' } },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
            'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          },
        },
      },
      remoteAddress: '192.0.2.10',
    });
    expect(open.executions.map((e) => e.options?.ip)).toEqual(['192.0.2.9', '192.0.2.10']);
  });
});

describe('buildApp', () => {
  it('hands the recorder to the sign-in routes', async () => {
    const config = testConfig({ webDir: fakeWebDir() });
    const lifecycle = new Lifecycle();
    const record = vi.fn(() => Promise.resolve());
    const store = new FakeAuthStore();
    const app = await buildApp({
      config,
      lifecycle,
      logger: createLogger(config, captureLogs().stream),
      auth: { auth: new SessionAuth(store), store, attempts: new FakeAttempts(), record },
    });
    lifecycle.markReady();
    await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { origin: new URL(config.publicUrl).origin },
      payload: { email: 'nobody@example.com', password: 'wrong-password-here' },
      remoteAddress: '192.0.2.11',
    });
    await app.close();
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      'auth.login_failed',
      expect.objectContaining({ ip: '192.0.2.11' }),
      expect.any(String),
    );
  });
});

describe('buildApp and the account routes', () => {
  it('hands the recorder to the magic and reset link routes', async () => {
    const config = testConfig({ webDir: fakeWebDir() });
    const lifecycle = new Lifecycle();
    const record = vi.fn(() => Promise.resolve());
    const store = new FakeAuthStore();
    const client = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) };
    const app = await buildApp({
      config,
      lifecycle,
      logger: createLogger(config, captureLogs().stream),
      auth: {
        auth: new SessionAuth(store),
        store,
        attempts: new FakeAttempts(),
        record,
        // A link that matches nothing sends no email.
        email: {} as EmailOutbox,
        withTransaction: (run) => run(client as unknown as PoolClient),
      },
    });
    lifecycle.markReady();
    const answer = await app.inject({
      method: 'POST',
      url: '/auth/magic',
      headers: { origin: new URL(config.publicUrl).origin },
      payload: { token: 'a-link-that-is-not-there' },
    });
    await app.close();
    expect(answer.statusCode).toBeLessThan(500);
    expect(record).toHaveBeenCalledWith(
      expect.anything(),
      'auth.login_failed',
      expect.objectContaining({ method: 'magic_link', reason: 'invalid_link' }),
      expect.any(String),
    );
  });
});

describe('server.ts', () => {
  it('builds the recorder on the pool and hands it to setup and sign-in', () => {
    const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
    expect(server).toContain('const record = auditRecorder(poolAuditWriter(pool));');
    expect(server).toMatch(/setup: \{[^}]*\brecord\b[^}]*\}/);
    expect(server).toMatch(/auth: \{\n(?: {6}.*\n)*? {6}record,\n/);
  });
});
