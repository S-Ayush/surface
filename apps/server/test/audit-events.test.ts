// SPEC-071 AC-1, E-3, §4.3, §4.4: what `audit/store.ts` builds for each event, without a database.
import { userActor } from '@surface/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  auditRecorder,
  entryOfLine,
  normalizeIp,
  operationEntries,
  sourceOfActor,
  withContentTeams,
  type AuditEntry,
} from '../src/audit/store.js';
import type { AuditEvent, AuditFields } from '../src/auth/audit.js';
import type { HandlerContext } from '../src/executor/context.js';
import createTeam from '../src/handlers/teams/create.js';
import type { RowChange } from '../src/sync/repo.js';

const ID = '01930000-0000-7000-8000-000000000001';
const OTHER = '01930000-0000-7000-8000-000000000002';
const TEAM = '01930000-0000-7000-8000-0000000000e1';
const TEAM2 = '01930000-0000-7000-8000-0000000000e2';
const KEY = '01930000-0000-7000-8000-000000000a01';
const NOW = new Date('2026-12-30T10:00:00Z');

const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
const source = (kind: 'user' | 'api' | 'mcp' = 'user') => ({
  actorKind: kind,
  actorId: OTHER,
  ip: '10.0.0.9',
  now: NOW,
  log,
});

const made = (event: AuditEvent, fields: AuditFields): AuditEntry | undefined =>
  entryOfLine({ event, fields, message: 'x' }, source());

describe('one entry per event (AC-1)', () => {
  it.each<[AuditEvent, AuditFields, string, Record<string, unknown>]>([
    ['auth.login', { userId: ID, method: 'password' }, 'user', { method: 'password' }],
    ['auth.login_failed', { userId: ID, reason: 'incorrect' }, 'user', { reason: 'incorrect' }],
    ['auth.password_changed', { userId: ID }, 'user', {}],
    ['auth.password_reset', { userId: ID }, 'user', {}],
    [
      'auth.password_reset_failed',
      { userId: ID, reason: 'invalid_link' },
      'user',
      { reason: 'invalid_link' },
    ],
    ['user.invited', { inviteId: ID, role: 'member' }, 'invite', { role: 'member' }],
    ['invite.revoked', { inviteId: ID, reason: 'revoked' }, 'invite', { reason: 'revoked' }],
    ['user.joined', { userId: ID, via: 'invite', reason: 'invite' }, 'user', { via: 'invite' }],
    [
      'user.role_changed',
      { userId: ID, from: 'member', to: 'admin' },
      'user',
      { from: 'member', to: 'admin' },
    ],
    [
      'team.member_added',
      { teamId: ID, userId: OTHER, byAdmin: true },
      'team',
      { userId: OTHER, byAdmin: true },
    ],
    [
      'team.member_removed',
      { teamId: ID, userId: OTHER, byAdmin: false },
      'team',
      { userId: OTHER, byAdmin: false },
    ],
    [
      'workspace.updated',
      { workspaceId: ID, changes: ['name'] },
      'workspace',
      { changes: ['name'] },
    ],
    ['api_key.created', { apiKeyId: ID, userId: OTHER, permissions: 'full' }, 'api_key', {}],
    [
      'api_key.revoked',
      { apiKeyId: ID, reason: 'password_reset' },
      'api_key',
      { reason: 'password_reset' },
    ],
    [
      'api_settings.updated',
      { workspaceId: ID, changes: { mcpEnabled: { from: false, to: true } } },
      'workspace',
      { changes: { mcpEnabled: { from: false, to: true } } },
    ],
    ['issue.purged', { issueId: ID, teamId: TEAM, number: 4 }, 'issue', {}],
    ['project.purged', { projectId: ID, teamIds: [TEAM] }, 'project', {}],
  ])('%s', (event, fields, targetType, data) => {
    expect(made(event, fields)).toMatchObject({
      action: event,
      actorKind: 'user',
      actorId: OTHER,
      ip: '10.0.0.9',
      occurredAt: NOW,
      targetType,
      targetId: ID,
      data,
    });
  });

  it('keeps the teams, once each', () => {
    expect(
      made('project.purged', { projectId: ID, teamIds: [TEAM, TEAM, TEAM2] })?.teamIds,
    ).toEqual([TEAM, TEAM2]);
  });

  it('writes no row for a refusal during a lockout (§4.4)', () => {
    expect(made('auth.login_failed', { reason: 'locked' })).toBeUndefined();
  });

  it('drops all of data when a value is not allowed, and logs only the action', () => {
    log.error.mockClear();
    const entry = made('auth.login_failed', { userId: ID, reason: 'hunter2 secret' });
    expect(entry?.data).toEqual({});
    expect(log.error).toHaveBeenCalledWith(
      { action: 'auth.login_failed' },
      'audit data did not match its schema',
    );
  });

  it('stores no address that inet would refuse', () => {
    const entry = entryOfLine(
      { event: 'auth.login', fields: {}, message: 'x' },
      { ...source(), ip: 'unknown' },
    );
    expect(entry?.ip).toBeNull();
  });
});

const change = (
  model: RowChange['model'],
  id: string,
  groups: string[],
  row?: Record<string, unknown>,
): RowChange => ({ action: row ? 'U' : 'D', model, id, groups, ...(row ? { row } : {}) });

const executed = (changes: RowChange[], kind: 'user' | 'api' | 'mcp' = 'mcp') =>
  operationEntries(
    { operation: 'issue.bulkUpdate', lines: [], changes: () => changes },
    source(kind),
  );

describe('operation.executed (AC-2, E-3)', () => {
  it('is one entry for a bulk change, with the count and every team touched', () => {
    const [entry, ...rest] = executed([
      change('Issue', ID, [`team:${TEAM}`], { teamId: TEAM }),
      change('Issue', OTHER, [`team:${TEAM2}`], { teamId: TEAM2 }),
    ]);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      action: 'operation.executed',
      actorKind: 'mcp',
      targetType: null,
      targetId: null,
      teamIds: [TEAM, TEAM2],
      data: { operation: 'issue.bulkUpdate', count: 2 },
    });
  });

  it('names the one changed record, through its child rows too', () => {
    const [entry] = executed(
      [change('IssueHistory', OTHER, [`team:${TEAM}`], { issueId: ID })],
      'api',
    );
    expect(entry).toMatchObject({ targetType: 'issue', targetId: ID, data: { count: 1 } });
  });

  it('keeps the team of a row that is only deleted', () => {
    const [entry] = executed([change('Comment', ID, [`team:${TEAM}`])]);
    expect(entry).toMatchObject({ teamIds: [TEAM], targetId: null, data: { count: 1 } });
  });

  it('is nothing without a change, and nothing for a web user', () => {
    expect(executed([])).toEqual([]);
    expect(executed([change('Issue', ID, [], {})], 'user')).toEqual([]);
  });

  it('gives way to the operation’s own event, with the key that acted', () => {
    const actor = userActor({
      userId: OTHER,
      role: 'admin',
      memberships: [],
      via: {
        kind: 'mcp',
        apiKey: { id: KEY, permissions: null, teamIds: null, allowDestructive: false },
      },
    });
    const entries = operationEntries(
      {
        operation: 'issue.purge',
        lines: [{ event: 'issue.purged', fields: { issueId: ID, teamId: TEAM }, message: 'x' }],
        changes: () => [change('Issue', ID, [`team:${TEAM}`])],
      },
      sourceOfActor(actor, { now: NOW, log }),
    );
    expect(entries.map((e) => e.action)).toEqual(['issue.purged']);
    expect(entries[0]).toMatchObject({ actorKind: 'mcp', actorId: OTHER, apiKeyId: KEY, ip: null });
  });
});

describe('a route’s entry (AC-10)', () => {
  it('takes the line’s user as the actor, or nobody', async () => {
    const written: AuditEntry[] = [];
    const record = auditRecorder(
      (entries) => Promise.resolve(void written.push(...entries)),
      () => NOW,
    );
    await record(log, 'auth.login', { userId: ID, ip: '10.0.0.1' }, 'signed in');
    await record(log, 'auth.login_failed', { reason: 'incorrect' }, 'sign-in failed');
    expect(written.map((e) => [e.actorKind, e.actorId])).toEqual([
      ['user', ID],
      ['anonymous', null],
    ]);
  });

  it('logs a failed insert and never rejects', async () => {
    log.error.mockClear();
    const record = auditRecorder(() => Promise.reject(new Error('no table')));
    await expect(record(log, 'auth.login', { userId: ID }, 'signed in')).resolves.toBeUndefined();
    expect(log.info).toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.login' }),
      'could not store the audit entry',
    );
  });
});

describe('team.create', () => {
  /** A context that answers what the handler reads and keeps what it audits. */
  function creating(isPrivate: boolean) {
    const audit = vi.fn();
    const ctx = {
      actor: userActor({ userId: ID, role: 'admin', memberships: [] }),
      tx: { select: () => ({ from: () => Promise.resolve([]) }) },
      query: { get: () => Promise.resolve({ timezone: 'UTC' }) },
      repo: {
        insert: (model: string, row: object) =>
          Promise.resolve({
            ...row,
            ...(model === 'Team' ? { private: isPrivate, createdAt: NOW, updatedAt: NOW } : {}),
          }),
      },
      emit: () => undefined,
      audit,
    } as unknown as HandlerContext;
    return { run: () => createTeam.run(ctx, { name: 'Security', key: 'SEC' }), audit };
  }

  // The input makes only public teams today; the creator of a private one must be recorded.
  it('records the creator of a private team, and not of a public one (SPEC-071 §4.2)', async () => {
    const closed = creating(true);
    await closed.run();
    expect(closed.audit).toHaveBeenCalledWith(
      'team.member_added',
      expect.objectContaining({ userId: ID, byAdmin: false }),
      'member added',
    );
    const open = creating(false);
    await open.run();
    expect(open.audit).not.toHaveBeenCalled();
  });
});

describe('the teams of referenced content (§5)', () => {
  const ISSUE = '01930000-0000-7000-8000-000000000101';
  const PROJECT = '01930000-0000-7000-8000-000000000102';
  const source = sourceOfActor(
    userActor({
      userId: ID,
      role: 'admin',
      memberships: [],
      via: {
        kind: 'api',
        apiKey: { id: KEY, permissions: null, teamIds: null, allowDestructive: false },
      },
    }),
    { ip: undefined, now: NOW, log: { error: vi.fn() } },
  );
  // A favorite and a recent are in their owner's group only: no team in sight.
  const rows: [string, string, Record<string, unknown>][] = [
    ['favorite.add', 'Favorite', { issueId: ISSUE }],
    ['favorite.add', 'Favorite', { projectId: PROJECT }],
    ['recent.record', 'Recent', { issueId: ISSUE }],
    ['draft.save', 'Draft', { teamId: null, data: { projectId: PROJECT } }],
  ];

  it.each(rows)('are stored for %s of a %s', async (operation, model, row) => {
    const changes = (): RowChange[] => [
      { action: 'I', model: model as RowChange['model'], id: OTHER, groups: [`user:${ID}`], row },
    ];
    const execute = vi.fn(() => Promise.resolve({ rows: [{ id: TEAM }] }));
    const entries = await withContentTeams(
      { execute } as never,
      operationEntries({ operation, lines: [], changes }, source),
      changes,
    );
    expect(entries[0]?.teamIds).toEqual([TEAM]);
  });

  it('asks nothing when no row points at content, or the event is the operation’s own', async () => {
    const execute = vi.fn();
    const changes = (): RowChange[] => [
      { action: 'I', model: 'Label', id: OTHER, groups: ['workspace'], row: { teamId: null } },
    ];
    const entries = operationEntries({ operation: 'label.create', lines: [], changes }, source);
    expect(await withContentTeams({ execute } as never, entries, changes)).toEqual(entries);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('a removed personal row (§5)', () => {
  it('names no record and no team, so there is nothing to hide', async () => {
    // As `favorite.remove` leaves it: the row is gone, and its group is its owner's only.
    const changes = (): RowChange[] => [
      { action: 'D', model: 'Favorite', id: OTHER, groups: [`user:${ID}`] },
    ];
    const execute = vi.fn();
    const operation = 'favorite.remove';
    const entries = await withContentTeams(
      { execute } as never,
      operationEntries({ operation, lines: [], changes }, source('api')),
      changes,
    );
    expect(entries).toMatchObject([
      { targetType: null, targetId: null, teamIds: [], data: { operation, count: 1 } },
    ]);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('the address (§4.4)', () => {
  it.each([
    ['fe80::1%en0', 'fe80::1'],
    ['::ffff:192.0.2.7', '192.0.2.7'],
    ['::FFFF:192.0.2.7', '192.0.2.7'],
    ['2001:DB8::1', '2001:db8::1'],
    ['192.0.2.7', '192.0.2.7'],
    ['unknown', null],
    ['%en0', null],
  ])('stores %s as %s', (ip, stored) => {
    expect(normalizeIp(ip)).toBe(stored);
  });
});
