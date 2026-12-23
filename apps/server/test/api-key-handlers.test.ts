// PLAN-060 S3b, SPEC-060 §4.2, §4.6, §5.1, §5.5 item 4, §6.1, §6.2, §8: `apiKey.*` and
// `apiSettings.*` on a stand-in database (`support/api-key-world.ts`) that runs the real Drizzle
// SQL and records every statement in order. AC-1 (the rest), 11, 12, 13, 15 (the rest, but request
// logs), 22 and 23. The order and text of statements are pinned; that the locks really exclude
// each other is `api-key-races.int.test.ts` (AC-21), which needs Postgres.
import { createHash } from 'node:crypto';
import { userActor, type Actor, type ApiKeyScope, type Role } from '@surface/domain';
import {
  apiKeyCreate,
  apiKeyList,
  apiKeyListWorkspace,
  apiKeyRevoke,
  apiSettingsGet,
  apiSettingsUpdate,
  evaluatePermission,
  registry,
} from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { AttemptStore } from '../src/auth/attempts.js';
import { hashPassword } from '../src/auth/password.js';
import type { DomainEvent, HandlerContext } from '../src/executor/context.js';
import { lookup, refNotFound } from '../src/executor/refs/sources.js';
import { teamIdOf } from '../src/executor/key-scope.js';
import apiKeyCreateHandler, {
  ADMIN_PERMISSION_ADMINS_ONLY,
  KEYS_OFF_FOR_MEMBERS,
  permissionsColumn,
  SESSION_ENDED,
  teamIdsColumn,
  TOO_MANY_KEYS,
} from '../src/handlers/api-keys/create.js';
import apiKeyListHandler from '../src/handlers/api-keys/list.js';
import apiKeyListWorkspaceHandler from '../src/handlers/api-keys/list-workspace.js';
import apiKeyRevokeHandler from '../src/handlers/api-keys/revoke.js';
import apiSettingsGetHandler from '../src/handlers/api-settings/get.js';
import apiSettingsUpdateHandler from '../src/handlers/api-settings/update.js';
import { HANDLERS } from '../src/handlers/index.js';
import changePasswordHandler, {
  WRONG_CURRENT_PASSWORD,
} from '../src/handlers/users/change-password.js';
import { API_KEY_TOKEN_LENGTH, hashApiKeyToken } from '../src/auth/api-keys.js';
import {
  DEFAULT,
  WORKSPACE_ID,
  fakePg,
  newWorld,
  type KeyRowDb,
  type World,
} from './support/api-key-world.js';

const ADA = '01930000-0000-7000-8000-00000000ada1';
const BEN = '01930000-0000-7000-8000-00000000be01';
const ENG = '01930000-0000-7000-8000-00000000e001';
const SEC = '01930000-0000-7000-8000-00000000e002';
const SESSION = '01930000-0000-7000-8000-0000000005e1';
const NOW = new Date('2026-12-01T10:00:00Z');
const PASSWORD = 'an old enough passphrase';
const PASSWORD_HASH = await hashPassword(PASSWORD);

interface Options {
  readonly role?: Role;
  readonly sessionId?: string | undefined;
  readonly world?: Partial<World>;
  readonly refs?: Record<string, unknown>;
  readonly lockedFor?: number;
  readonly actor?: Actor;
  readonly userId?: string;
  readonly mcpAvailable?: boolean;
}

function setup(options: Options = {}) {
  const world = newWorld({ passwordHash: PASSWORD_HASH, ...options.world });
  const fake = fakePg(world);
  const order: string[] = [];
  world.before = (step) => void order.push(step);
  const audits: { event: string; fields: Record<string, unknown>; message: string }[] = [];
  const logged: { level: string; line: Record<string, unknown>; message: string }[] = [];
  const events: DomainEvent[] = [];
  const repoUpdates: { model: string; id: string; changes: Record<string, unknown> }[] = [];
  const attempts: AttemptStore = {
    reserve: () => {
      order.push('reserve attempt');
      return Promise.resolve(
        options.lockedFor === undefined
          ? { ok: true, attempt: [7] }
          : { ok: false, lockedForSeconds: options.lockedFor },
      );
    },
    succeeded: () => {
      order.push('clear attempts');
      return Promise.resolve();
    },
  };
  const userId = options.userId ?? ADA;
  const actor =
    options.actor ??
    userActor({
      userId,
      role: options.role ?? 'admin',
      memberships: [],
      ...('sessionId' in options
        ? options.sessionId === undefined
          ? {}
          : { sessionId: options.sessionId }
        : { sessionId: SESSION }),
    });
  const log = {
    info: (line: Record<string, unknown>, message: string) =>
      void logged.push({ level: 'info', line, message }),
    warn: (line: Record<string, unknown>, message: string) =>
      void logged.push({ level: 'warn', line, message }),
  };
  const ctx = {
    actor,
    refs: options.refs ?? {},
    tx: fake.db,
    attempts,
    log,
    now: () => NOW,
    query: {
      get: (model: string) => {
        order.push(`get ${model}`);
        return Promise.resolve({ id: userId, email: 'ada@example.com' });
      },
    },
    mcpAvailable: options.mcpAvailable ?? true,
    repo: {
      update: (model: string, id: string, changes: Record<string, unknown>) => {
        order.push(`repo.update ${model}`);
        repoUpdates.push({ model, id, changes });
        if (typeof changes['mcpEnabled'] === 'boolean') world.mcpEnabled = changes['mcpEnabled'];
        return Promise.resolve({ id, ...changes });
      },
    },
    emit: (event: DomainEvent) => void events.push(event),
    audit: (event: string, fields: Record<string, unknown>, message: string) =>
      void audits.push({ event, fields, message }),
  } as unknown as HandlerContext;
  return { ctx, fake, world, order, audits, logged, events, actor, repoUpdates };
}

const createInput = (extra: Record<string, unknown> = {}) =>
  apiKeyCreate.input.parse({ name: 'Deploy script', currentPassword: PASSWORD, ...extra });

const keyRow = (overrides: Partial<KeyRowDb> = {}): KeyRowDb => ({
  id: '01930000-0000-7000-8000-000000000a01',
  user_id: ADA,
  name: 'Deploy script',
  prefix: 'sfc_AbCd',
  key_hash: 'f'.repeat(64),
  permissions: ['read'],
  allow_destructive: false,
  team_ids: null,
  created_at: new Date('2026-11-30T10:00:00Z'),
  last_used_at: null,
  revoked_at: null,
  revoked_by_id: null,
  ...overrides,
});

describe('apiKey.create input (SPEC-060 §3.1, §6.1)', () => {
  it('defaults to Read, no destructive actions and every team', () => {
    const input = createInput();
    expect(input.permissions).toEqual(['read']);
    expect(input.allowDestructive).toBe(false);
    expect(input.teams).toBeUndefined();
  });

  it('trims the name, and refuses an empty or too long one, naming the field', () => {
    expect(createInput({ name: '  Deploy  ' }).name).toBe('Deploy');
    for (const name of ['', '   ', 'x'.repeat(65)]) {
      const result = apiKeyCreate.input.safeParse({ name, currentPassword: PASSWORD });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['name']);
    }
    expect(createInput({ name: 'x'.repeat(64) }).name).toHaveLength(64);
  });

  it.each([
    ['an empty permissions list', { permissions: [] }, ['permissions']],
    ['a repeated permission', { permissions: ['read', 'read'] }, ['permissions']],
    ['an unknown permission', { permissions: ['read', 'root'] }, ['permissions']],
    ['a null permission', { permissions: [null] }, ['permissions']],
    ['a nested list', { permissions: [['read']] }, ['permissions']],
    ['an empty teams list', { teams: [] }, ['teams']],
    ['more than 50 teams', { teams: Array.from({ length: 51 }, () => 'ENG') }, ['teams']],
    ['a null team', { teams: [null] }, ['teams', 0]],
    ['a nested team list', { teams: [['ENG']] }, ['teams', 0]],
    ['null teams', { teams: null }, ['teams']],
    [
      'destructive actions with only Read',
      { permissions: ['read'], allowDestructive: true },
      ['allowDestructive'],
    ],
    [
      'destructive actions with only a Create permission',
      { permissions: ['create_issues', 'create_comments'], allowDestructive: true },
      ['allowDestructive'],
    ],
  ])('refuses %s as INVALID_INPUT on its field', (_name, extra, path) => {
    const result = apiKeyCreate.input.safeParse({
      name: 'Deploy',
      currentPassword: PASSWORD,
      ...extra,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(path);
  });

  it('allows destructive actions with full access, Write or Admin', () => {
    for (const permissions of ['full', ['write'], ['admin'], ['read', 'write']]) {
      expect(createInput({ permissions, allowDestructive: true }).allowDestructive).toBe(true);
    }
  });

  it('accepts 50 teams and never echoes the password in a message', () => {
    expect(createInput({ teams: Array.from({ length: 50 }, () => 'ENG') }).teams).toHaveLength(50);
    const bad = apiKeyCreate.input.safeParse({ name: '', currentPassword: PASSWORD });
    expect(JSON.stringify(bad.error?.issues)).not.toContain(PASSWORD);
  });
});

describe('the two lists are always explicit (SPEC-060 §4.1, PLAN-060 S3a note)', () => {
  it('maps only "full" to null permissions', () => {
    expect(permissionsColumn('full')).toBeNull();
    expect(permissionsColumn(['read'])).toEqual(['read']);
    // A missing value, a null and a wrong case never mean full access.
    for (const bad of [
      undefined,
      null,
      [],
      'FULL',
      'all',
      ['read', 'read'],
      ['root'],
      [null],
      [['read']],
      7,
    ]) {
      expect(() => permissionsColumn(bad), String(JSON.stringify(bad))).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }) as never,
      );
    }
  });

  it('maps only an omitted teams list to null team ids', () => {
    expect(teamIdsColumn(undefined, undefined)).toBeNull();
    expect(teamIdsColumn(['ENG'], { id: ENG })).toEqual([ENG]);
    expect(teamIdsColumn(['ENG', 'SEC'], [{ id: ENG }, { id: SEC }])).toEqual([ENG, SEC]);
  });

  it('refuses an empty list, a null id, a nested list, a repeat and more than 50 teams', () => {
    const cases: [unknown, Parameters<typeof teamIdsColumn>[1]][] = [
      [[], []],
      [null, undefined],
      // `{NULL}` passes the table's CHECK (cardinality 1), so this is the wall.
      [['ENG'], [{ id: null as never }]],
      [['ENG'], [{ id: ['x'] as never }]],
      [['ENG'], [{ id: '' }]],
      [
        ['ENG', 'eng'],
        [{ id: ENG }, { id: ENG }],
      ],
      [
        Array.from({ length: 51 }, () => 'ENG'),
        Array.from({ length: 51 }, (_, i) => ({ id: `t${i}` })),
      ],
    ];
    for (const [given, resolved] of cases) {
      expect(() => teamIdsColumn(given, resolved)).toThrow();
    }
  });

  it('never turns an unresolved team reference into every team', () => {
    // The executor resolved nothing for a list that was given: a bug, so an error, not null.
    expect(() => teamIdsColumn(['ENG'], undefined)).toThrow(/not resolved/);
    expect(() => teamIdsColumn(['ENG', 'SEC'], [{ id: ENG }])).toThrow(/not resolved/);
  });

  it('inserts both columns explicitly, never leaving one to the table default (NULL)', async () => {
    for (const [extra, refs, permissions, teamIds] of [
      [{ permissions: 'full' }, {}, null, null],
      [{}, {}, ['read'], null],
      [
        { permissions: ['read', 'write'], teams: ['ENG'] },
        { teams: { id: ENG } },
        ['read', 'write'],
        [ENG],
      ],
    ] as const) {
      const t = setup({ refs, world: { visibleTeams: [ENG] } });
      await apiKeyCreateHandler.run(t.ctx, createInput(extra));
      const values = t.fake.insertedValues() ?? {};
      expect(Object.keys(values)).toEqual(
        expect.arrayContaining(['permissions', 'team_ids', 'allow_destructive']),
      );
      for (const column of ['permissions', 'team_ids', 'allow_destructive']) {
        expect(values[column], column).not.toBe(DEFAULT);
        expect(values[column], column).not.toBeUndefined();
      }
      const stored = t.fake.statements.find((s) => s.step === 'insert key');
      expect(stored?.text).toMatch(/"permissions", "allow_destructive", "team_ids"/);
      // Read back through the returned row, as Postgres would send it.
      const result = await apiKeyCreateHandler.run(
        setup({ refs, world: { visibleTeams: [ENG] } }).ctx,
        createInput(extra),
      );
      expect(result.key.permissions).toEqual(permissions === null ? 'full' : permissions);
      expect(result.key.teamAccess).toBe(teamIds === null ? 'all' : 'limited');
    }
  });
});

describe('apiKey.create (SPEC-060 §4.6 rule 2, E13, E24, AC-11, AC-12, AC-23)', () => {
  it('reserves the attempt, then locks the user, then checks in new statements, then inserts', async () => {
    const t = setup();
    await apiKeyCreateHandler.run(t.ctx, createInput());
    expect(t.order).toEqual([
      'get User',
      'reserve attempt',
      'lock user',
      'read session',
      'read user state',
      'read credentials (for update)',
      'clear attempts',
      'count keys',
      'insert key',
    ]);
  });

  it('takes the settings row FOR SHARE for a Member only, after the password and before the count', async () => {
    const member = setup({ world: { user: { role: 'member', active: true } } });
    await apiKeyCreateHandler.run(member.ctx, createInput());
    expect(member.order.slice(5)).toEqual([
      'read credentials (for update)',
      'clear attempts',
      'lock settings share',
      'count keys',
      'insert key',
    ]);
    const statement = member.fake.statements.find((s) => s.step === 'lock settings share');
    expect(statement?.text).toBe(
      'SELECT member_keys_enabled FROM api_settings WHERE id = 1 FOR SHARE',
    );
    const admin = setup();
    await apiKeyCreateHandler.run(admin.ctx, createInput());
    expect(admin.order).not.toContain('lock settings share');
  });

  it('locks the owner row FOR NO KEY UPDATE, and checks the session id and expiry afterwards', async () => {
    const t = setup();
    await apiKeyCreateHandler.run(t.ctx, createInput());
    const [lock, session, state] = ['lock user', 'read session', 'read user state'].map((step) =>
      t.fake.statements.find((s) => s.step === step),
    );
    expect(lock?.text).toBe('SELECT 1 AS locked FROM users WHERE id = $1 FOR NO KEY UPDATE');
    expect(lock?.params).toEqual([ADA]);
    expect(session?.text).toBe(
      'SELECT id FROM sessions WHERE id = $1 AND user_id = $2 AND expires_at > $3',
    );
    expect(session?.params).toEqual([SESSION, ADA, NOW]);
    expect(state?.text).toBe('SELECT role, active FROM users WHERE id = $1');
  });

  it('returns the secret once, and stores only its hash and display prefix', async () => {
    const t = setup();
    const result = await apiKeyCreateHandler.run(t.ctx, createInput());
    expect(result.secret).toHaveLength(API_KEY_TOKEN_LENGTH);
    expect(result.secret).toMatch(/^sfc_[A-Za-z0-9_-]{43}$/);
    const values = t.fake.insertedValues() ?? {};
    expect(values['key_hash']).toBe(createHash('sha256').update(result.secret).digest('hex'));
    expect(values['key_hash']).toBe(hashApiKeyToken(result.secret));
    expect(values['prefix']).toBe(result.secret.slice(0, 8));
    expect(result.key.prefix).toBe(result.secret.slice(0, 8));
    // The token appears nowhere a database, event, audit line or log could get it.
    const everything = JSON.stringify([
      t.fake.statements,
      t.events,
      t.audits,
      t.logged,
      result.key,
    ]);
    expect(everything).not.toContain(result.secret);
    expect(everything).not.toContain(result.secret.slice(8));
    // The key output has no hash.
    expect(Object.keys(result.key)).not.toContain('keyHash');
    expect(JSON.stringify(result.key)).not.toContain(values['key_hash'] as string);
  });

  it('makes a new token every time', async () => {
    const a = await apiKeyCreateHandler.run(setup().ctx, createInput());
    const b = await apiKeyCreateHandler.run(setup().ctx, createInput());
    expect(a.secret).not.toBe(b.secret);
  });

  it('writes one event and one audit line, with ids and facts and never the name, prefix, hash or secret (AC-15)', async () => {
    const t = setup();
    const result = await apiKeyCreateHandler.run(
      t.ctx,
      createInput({
        permissions: ['read', 'write'],
        allowDestructive: true,
        name: 'My secret name',
      }),
    );
    expect(t.events).toEqual([
      {
        type: 'api_key.created',
        subject: { type: 'api_key', id: result.key.id },
        data: { userId: ADA, permissions: ['read', 'write'], allowDestructive: true },
      },
    ]);
    expect(t.audits).toEqual([
      {
        event: 'api_key.created',
        fields: {
          apiKeyId: result.key.id,
          userId: ADA,
          actorId: ADA,
          permissions: ['read', 'write'],
          allowDestructive: true,
        },
        message: 'api key created',
      },
    ]);
    const text = JSON.stringify([t.events, t.audits]);
    for (const secret of ['My secret name', result.key.prefix, result.secret]) {
      expect(text).not.toContain(secret);
    }
    // Written through `ctx.audit`: the executor writes it after the commit (never `ctx.log`).
    expect(t.logged).toEqual([]);
  });

  it('records "full" for full access in the event and the audit line', async () => {
    const t = setup();
    await apiKeyCreateHandler.run(t.ctx, createInput({ permissions: 'full' }));
    expect(t.events[0]?.data).toMatchObject({ permissions: 'full' });
    expect(t.audits[0]?.fields).toMatchObject({ permissions: 'full' });
  });

  it('shows only the teams the caller can see in the output', async () => {
    const t = setup({
      refs: { teams: [{ id: ENG }, { id: SEC }] },
      world: { visibleTeams: [ENG] },
    });
    const result = await apiKeyCreateHandler.run(t.ctx, createInput({ teams: ['ENG', 'SEC'] }));
    expect(result.key.teamIds).toEqual([ENG]);
    expect(result.key.teamAccess).toBe('limited');
    expect(t.fake.insertedValues()?.['team_ids']).toBeDefined();
  });

  // --- refusals, each with its code, field and message (AC-11) ---------------------------------

  it('refuses a wrong password as INVALID_INPUT on currentPassword, and counts it', async () => {
    const t = setup();
    await expect(
      apiKeyCreateHandler.run(t.ctx, createInput({ currentPassword: 'not the password' })),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: WRONG_CURRENT_PASSWORD,
      details: { issues: [{ path: ['currentPassword'], message: WRONG_CURRENT_PASSWORD }] },
    });
    expect(t.order).not.toContain('insert key');
    // Reserved and never cleared: it stays counted against the lockout.
    expect(t.order).toContain('reserve attempt');
    expect(t.order).not.toContain('clear attempts');
    // Logged at once, as for `user.changePassword`, and never with the password.
    expect(t.logged).toEqual([
      {
        level: 'warn',
        line: {
          audit: true,
          event: 'auth.login_failed',
          userId: ADA,
          sessionId: SESSION,
          method: 'api_key_create',
          reason: 'incorrect',
        },
        message: 'api key creation refused: wrong current password',
      },
    ]);
    expect(JSON.stringify([t.logged, t.audits, t.fake.statements])).not.toContain(
      'not the password',
    );
  });

  it('refuses a locked-out account as RATE_LIMITED before it locks anything', async () => {
    const t = setup({ lockedFor: 61 });
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many wrong passwords. Try again in 2 minutes.',
      details: { retryAfter: 61 },
    });
    expect(t.order).toEqual(['get User', 'reserve attempt']);
    expect(t.logged).toEqual([
      {
        level: 'warn',
        line: {
          audit: true,
          event: 'auth.login_failed',
          userId: ADA,
          sessionId: SESSION,
          method: 'api_key_create',
          reason: 'locked',
          retryAfter: 61,
        },
        message: 'api key creation refused: too many attempts',
      },
    ]);
  });

  // The helper is shared: the other caller's lines must not move by a byte, key order included.
  it.each([
    [
      'a wrong current password',
      {},
      `[{"level":"warn","line":{"audit":true,"event":"auth.login_failed","userId":"${ADA}","sessionId":"${SESSION}","method":"password_change","reason":"incorrect"},"message":"password change refused: wrong current password"}]`,
    ],
    [
      'a locked account',
      { lockedFor: 61 },
      `[{"level":"warn","line":{"audit":true,"event":"auth.login_failed","userId":"${ADA}","sessionId":"${SESSION}","method":"password_change","reason":"locked","retryAfter":61},"message":"password change refused: too many attempts"}]`,
    ],
  ])('leaves user.changePassword’s line for %s byte-identical', async (_name, options, line) => {
    const t = setup(options);
    await expect(
      changePasswordHandler.run(t.ctx, {
        currentPassword: 'not the password',
        newPassword: 'a different long passphrase',
      }),
    ).rejects.toBeDefined();
    expect(JSON.stringify(t.logged)).toBe(line);
  });

  it('refuses a Member while Member API keys is off, as FORBIDDEN, and takes no key', async () => {
    const t = setup({
      world: { user: { role: 'member', active: true }, memberKeysEnabled: false },
    });
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: KEYS_OFF_FOR_MEMBERS,
    });
    expect(KEYS_OFF_FOR_MEMBERS).toBe('An Admin has turned off API keys for Members.');
    expect(t.order).not.toContain('insert key');
    expect(t.events).toEqual([]);
  });

  it('lets an Admin create a key while Member API keys is off (AC-12)', async () => {
    const t = setup({ world: { memberKeysEnabled: false } });
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).resolves.toMatchObject({
      key: { permissions: ['read'] },
    });
    // The setting is never read for an Admin.
    expect(t.order).not.toContain('lock settings share');
  });

  it('refuses the Admin permission for a Member as FORBIDDEN', async () => {
    const t = setup({ world: { user: { role: 'member', active: true } } });
    await expect(
      apiKeyCreateHandler.run(t.ctx, createInput({ permissions: ['admin'] })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: ADMIN_PERMISSION_ADMINS_ONLY });
    expect(ADMIN_PERMISSION_ADMINS_ONLY).toBe(
      'Only Admins can create keys with the Admin permission.',
    );
    expect(t.order).not.toContain('insert key');
  });

  it('lets a Member make a key with every other permission', async () => {
    const t = setup({ world: { user: { role: 'member', active: true } } });
    const result = await apiKeyCreateHandler.run(
      t.ctx,
      createInput({
        permissions: ['read', 'write', 'create_issues', 'create_comments'],
        allowDestructive: true,
      }),
    );
    expect(result.key.permissions).toEqual(['read', 'write', 'create_issues', 'create_comments']);
  });

  it('uses the role read after the lock, not the role the request started with (E24)', async () => {
    // The request was signed in as an Admin, who is made a Member while it waits for the lock.
    const t = setup({ role: 'admin' });
    t.world.before = (step) => {
      t.order.push(step);
      if (step === 'lock user') t.world.user = { role: 'member', active: true };
    };
    t.world.memberKeysEnabled = false;
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: KEYS_OFF_FOR_MEMBERS,
    });
    const asAdmin = setup({ role: 'admin' });
    asAdmin.world.before = (step) => {
      if (step === 'lock user') asAdmin.world.user = { role: 'member', active: true };
    };
    await expect(
      apiKeyCreateHandler.run(asAdmin.ctx, createInput({ permissions: ['admin'] })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: ADMIN_PERMISSION_ADMINS_ONLY });
  });

  it('refuses the 51st active key as CONFLICT, and allows the 50th', async () => {
    const full = setup({ world: { activeKeys: 50 } });
    await expect(apiKeyCreateHandler.run(full.ctx, createInput())).rejects.toMatchObject({
      code: 'CONFLICT',
      message: "You have 50 API keys. Revoke one you don't use first.",
    });
    expect(TOO_MANY_KEYS).toBe("You have 50 API keys. Revoke one you don't use first.");
    expect(full.order).not.toContain('insert key');
    const last = setup({ world: { activeKeys: 49 } });
    await expect(apiKeyCreateHandler.run(last.ctx, createInput())).resolves.toBeDefined();
    const count = last.fake.statements.find((s) => s.step === 'count keys');
    expect(count?.text).toBe(
      'SELECT count(*) AS n FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL',
    );
  });

  it('fails with UNAUTHENTICATED when the session has ended while it waited (E13), before the password is checked', async () => {
    const t = setup({ world: { sessionLive: false } });
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      message: SESSION_ENDED,
    });
    expect(t.order).not.toContain('read credentials (for update)');
    expect(t.order).not.toContain('insert key');
  });

  it('fails with UNAUTHENTICATED when the session ended during the wait for the lock', async () => {
    // A reset commits while this request waits: the session is there before the lock, gone after.
    const t = setup();
    t.world.before = (step) => {
      t.order.push(step);
      if (step === 'lock user') t.world.sessionLive = false;
    };
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(t.order).not.toContain('insert key');
  });

  it('fails with UNAUTHENTICATED for an inactive owner, a vanished user row and an actor with no session', async () => {
    const inactive = setup({ world: { user: { role: 'admin', active: false } } });
    await expect(apiKeyCreateHandler.run(inactive.ctx, createInput())).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    const gone = setup({ world: { userExists: false } });
    await expect(apiKeyCreateHandler.run(gone.ctx, createInput())).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(gone.order).not.toContain('read session');
    const sessionless = setup({ sessionId: undefined });
    await expect(apiKeyCreateHandler.run(sessionless.ctx, createInput())).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    // Nothing was reserved or locked for it.
    expect(sessionless.order).toEqual([]);
  });

  it('refuses the system actor, which has no account', async () => {
    const t = setup({ actor: { kind: 'system', groups: [], publicTeams: [], memberOf: [] } });
    await expect(apiKeyCreateHandler.run(t.ctx, createInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses destructive actions without a write permission even when the schema was skipped', async () => {
    const t = setup();
    const input = { ...createInput(), allowDestructive: true } as ReturnType<typeof createInput>;
    await expect(apiKeyCreateHandler.run(t.ctx, input)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      details: { issues: [{ path: ['allowDestructive'] }] },
    });
    expect(t.order).toEqual([]);
  });

  it('refuses a team list that repeats a team once the executor resolved it', async () => {
    const t = setup({ refs: { teams: [{ id: ENG }, { id: ENG }] } });
    await expect(
      apiKeyCreateHandler.run(t.ctx, createInput({ teams: ['ENG', ENG] })),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', details: { issues: [{ path: ['teams'] }] } });
    expect(t.order).toEqual([]);
  });

  it('never has a user lock or an insert without the other statements around it (nothing else locks users)', async () => {
    const t = setup({ world: { user: { role: 'member', active: true } } });
    await apiKeyCreateHandler.run(t.ctx, createInput());
    const locks = t.fake.statements.filter((s) => /for (no key )?update|for share/i.test(s.text));
    expect(locks.map((s) => s.step)).toEqual([
      'lock user',
      'read credentials (for update)',
      'lock settings share',
    ]);
  });
});

describe('a failed insert of a key (SPEC-060 §6.2, CLAUDE.md rule 6)', () => {
  const dup = (code: string) =>
    Object.assign(
      new Error('duplicate key value violates unique constraint "api_keys_key_hash_key"'),
      {
        code,
        severity: 'ERROR',
        detail: 'Key (key_hash)=(LEAKED_HASH) already exists.',
      },
    );

  it('leaves the handler with no parameter, hash, name or detail, and no cause', async () => {
    const t = setup({ world: { insertFails: dup('23505') } });
    const error = await apiKeyCreateHandler
      .run(t.ctx, createInput({ name: 'LEAKED_NAME' }))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const e = error as Error & { cause?: unknown; params?: unknown; query?: unknown };
    expect(e.message).toBe('The API key was not stored (SQLSTATE 23505)');
    expect(e.cause).toBeUndefined();
    expect(e.params).toBeUndefined();
    expect(e.query).toBeUndefined();
    const text = JSON.stringify([e.message, e.stack, t.fake.insertedValues()]);
    expect(e.stack).not.toContain('LEAKED');
    const hash = t.fake.statements
      .find((s) => s.step === 'insert key')
      ?.params.find((p) => typeof p === 'string' && p.length === 64);
    expect(String(hash)).toHaveLength(64);
    expect(`${e.message}${e.stack}`).not.toContain(String(hash));
    expect(`${e.message}${e.stack}`).not.toContain('LEAKED_NAME');
    expect(`${e.message}${e.stack}`).not.toContain(PASSWORD);
    expect(text).not.toContain('LEAKED_HASH');
  });

  it.each(['40001', '40P01'])(
    'rethrows the very error object of a %s, so the executor can rerun it',
    async (code) => {
      // As Drizzle throws it: the Postgres error is the `cause`. Both shapes must pass through.
      for (const original of [dup(code), new Error('Failed query', { cause: dup(code) })]) {
        const t = setup();
        const tx: unknown = Object.assign(Object.create(t.fake.db) as object, {
          insert: () => ({
            values: () => ({ returning: () => Promise.reject(original) }),
          }),
        });
        const ctx = { ...t.ctx, tx } as HandlerContext;
        const thrown = await apiKeyCreateHandler.run(ctx, createInput()).catch((e: unknown) => e);
        expect(thrown).toBe(original);
      }
    },
  );
});

describe('apiKey.revoke (SPEC-060 §3.2, §4.6 rule 6, E8, AC-13)', () => {
  const KEY = '01930000-0000-7000-8000-000000000a01';

  it('is one UPDATE … WHERE revoked_at IS NULL RETURNING, with no user lock', async () => {
    const t = setup({ refs: { key: { id: KEY, userId: ADA } }, world: { keys: [keyRow()] } });
    await apiKeyRevokeHandler.run(t.ctx, { key: KEY });
    const statements = t.fake.statements.filter((s) => s.step === 'revoke key');
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toMatch(
      /^update "api_keys" set "revoked_at" = \$1, "revoked_by_id" = \$2 where \("api_keys"\."id" = \$3 and "api_keys"\."revoked_at" is null\) returning /,
    );
    expect(statements[0]?.params).toEqual([NOW.toISOString(), ADA, KEY]);
    expect(t.order).not.toContain('lock user');
    expect(t.fake.statements.some((s) => /for (no key )?update/i.test(s.text))).toBe(false);
  });

  it('records one event and one audit line, with ids and facts only, and who revoked it', async () => {
    const t = setup({
      refs: { key: { id: KEY, userId: BEN } },
      world: { keys: [keyRow({ user_id: BEN, permissions: null, allow_destructive: true })] },
    });
    const revoked = await apiKeyRevokeHandler.run(t.ctx, { key: KEY });
    expect(revoked).toMatchObject({ id: KEY, revokedAt: NOW.toISOString() });
    expect(t.events).toEqual([
      {
        type: 'api_key.revoked',
        subject: { type: 'api_key', id: KEY },
        data: { userId: BEN, permissions: 'full', allowDestructive: true },
      },
    ]);
    expect(t.audits).toEqual([
      {
        event: 'api_key.revoked',
        fields: {
          apiKeyId: KEY,
          userId: BEN,
          actorId: ADA,
          permissions: 'full',
          allowDestructive: true,
        },
        message: 'api key revoked',
      },
    ]);
    const text = JSON.stringify([t.events, t.audits]);
    expect(text).not.toContain('Deploy script');
    expect(text).not.toContain('sfc_AbCd');
    expect(text).not.toContain('f'.repeat(64));
  });

  it('succeeds again on a revoked key, changing nothing and recording nothing', async () => {
    const already = new Date('2026-11-30T12:00:00Z');
    const t = setup({
      refs: { key: { id: KEY, userId: ADA } },
      world: { keys: [keyRow({ revoked_at: already, revoked_by_id: ADA })] },
    });
    const result = await apiKeyRevokeHandler.run(t.ctx, { key: KEY });
    expect(result.revokedAt).toBe(already.toISOString());
    expect(t.events).toEqual([]);
    expect(t.audits).toEqual([]);
  });

  it('records one event and one audit line when two revokes run at once (E8)', async () => {
    const world = newWorld({ keys: [keyRow()] });
    const first = setup({ refs: { key: { id: KEY, userId: ADA } } });
    const second = setup({ refs: { key: { id: KEY, userId: ADA } } });
    // Both talk to the same stored key: the second UPDATE finds it revoked, as Postgres re-checks
    // the WHERE after the first commits.
    for (const t of [first, second]) t.world.keys = world.keys;
    const [a, b] = [
      await apiKeyRevokeHandler.run(first.ctx, { key: KEY }),
      await apiKeyRevokeHandler.run(second.ctx, { key: KEY }),
    ];
    expect(a.revokedAt).toBe(b.revokedAt);
    expect([first.events.length, second.events.length].sort()).toEqual([0, 1]);
    expect([first.audits.length, second.audits.length].sort()).toEqual([0, 1]);
  });

  it('shows only the teams the caller can see', async () => {
    const t = setup({
      refs: { key: { id: KEY, userId: ADA } },
      world: { keys: [keyRow({ team_ids: [ENG, SEC] })], visibleTeams: [ENG] },
    });
    const result = await apiKeyRevokeHandler.run(t.ctx, { key: KEY });
    expect(result.teamIds).toEqual([ENG]);
    expect(result.teamAccess).toBe('limited');
  });

  it('may be run by the owner or an Admin, and by no other Member (permission)', () => {
    const asMember = (userId: string) =>
      userActor({ userId, role: 'member', memberships: [], sessionId: SESSION });
    const refs = { key: { id: KEY, userId: ADA } };
    expect(evaluatePermission(apiKeyRevoke, asMember(ADA), refs, {}).allowed).toBe(true);
    expect(evaluatePermission(apiKeyRevoke, asMember(BEN), refs, {}).allowed).toBe(false);
    const admin = userActor({ userId: BEN, role: 'admin', memberships: [], sessionId: SESSION });
    expect(evaluatePermission(apiKeyRevoke, admin, refs, {}).allowed).toBe(true);
  });
});

describe('ApiKeyRef (SPEC-060 §5.1, §5.5 item 4, AC-13)', () => {
  const KEY = '01930000-0000-7000-8000-000000000a01';
  /** A database that holds one key, owned by `owner`, and applies the SQL's own condition. */
  const db = (owner: string) => ({
    calls: [] as { text: string; params: unknown[] }[],
    query(text: string, params: unknown[]) {
      this.calls.push({ text, params });
      const [id, userId, admin] = params;
      const found = id === KEY && (userId === owner || admin === true);
      return Promise.resolve({
        rows: found ? [{ id: KEY, userId: owner }] : [],
        rowCount: found ? 1 : 0,
      });
    },
  });
  const at = (database: ReturnType<typeof db>, actor: Parameters<typeof lookup>[2]['actor']) => ({
    db: database as never,
    actor,
    path: ['key'],
    allowInactive: false,
  });
  const member = (userId: string) => ({
    kind: 'user' as const,
    userId,
    role: 'member' as const,
    groups: ['workspace'],
    publicTeams: [],
  });

  it('resolves the owner’s own key, revoked or not', async () => {
    const database = db(ADA);
    await expect(
      lookup('ApiKeyRef', KEY.toUpperCase(), at(database, member(ADA))),
    ).resolves.toEqual({
      id: KEY,
      userId: ADA,
    });
    expect(database.calls[0]?.params).toEqual([KEY, ADA, false]);
    // No `revoked_at` condition: revoked keys resolve too.
    expect(database.calls[0]?.text).not.toMatch(/revoked_at/);
  });

  it('is NOT_FOUND for another person’s key to a Member, worded as for an unknown id', async () => {
    const other = await lookup('ApiKeyRef', KEY, at(db(ADA), member(BEN))).catch((e: unknown) => e);
    const unknown = await lookup(
      'ApiKeyRef',
      '01930000-0000-7000-8000-00000000dead',
      at(db(ADA), member(ADA)),
    ).catch((e: unknown) => e);
    expect(other).toMatchObject({ code: 'NOT_FOUND' });
    expect(unknown).toMatchObject({ code: 'NOT_FOUND' });
    const words = (error: unknown, id: string) =>
      (error as { message: string }).message.replace(id, '<id>');
    expect(words(other, KEY)).toBe(words(unknown, '01930000-0000-7000-8000-00000000dead'));
    expect(words(other, KEY)).toBe('API key "<id>" not found. Use an API key id from apiKey.list.');
    expect((other as { message: string }).message).toBe(
      refNotFound('ApiKeyRef', KEY, ['key']).message,
    );
  });

  it('resolves any key for an Admin', async () => {
    const database = db(ADA);
    const admin = { ...member(BEN), role: 'admin' as const };
    await expect(lookup('ApiKeyRef', KEY, at(database, admin))).resolves.toMatchObject({ id: KEY });
    expect(database.calls[0]?.params).toEqual([KEY, BEN, true]);
  });

  const scope = { id: 'k', permissions: null, teamIds: null, allowDestructive: true };
  /** Actors that must never find another person's key (owner ADA; the caller is BEN). */
  const cannot: [string, Parameters<typeof lookup>[2]['actor']][] = [
    ['a Member', member(BEN)],
    ['a user with no role', { kind: 'user', userId: BEN, groups: [], publicTeams: [] }],
    ['an api actor whose owner is an Admin', { ...member(BEN), kind: 'api', role: 'admin' }],
    ['an mcp actor whose owner is an Admin', { ...member(BEN), kind: 'mcp', role: 'admin' }],
    ['a user-kind Admin that carries a key', { ...member(BEN), role: 'admin', apiKey: scope }],
    ['the system', { kind: 'system', groups: [], publicTeams: [] }],
  ];
  const UNKNOWN = '01930000-0000-7000-8000-00000000dead';

  it.each(cannot)(
    '%s cannot find another person’s key, and sees what an unknown id gives',
    async (_n, actor) => {
      const other = await lookup('ApiKeyRef', KEY, at(db(ADA), actor)).catch((e: unknown) => e);
      const unknown = await lookup('ApiKeyRef', UNKNOWN, at(db(ADA), actor)).catch(
        (e: unknown) => e,
      );
      expect(other).toMatchObject({ code: 'NOT_FOUND' });
      expect(unknown).toMatchObject({ code: 'NOT_FOUND' });
      const words = (e: unknown, id: string) =>
        (e as { message: string }).message.replace(id, '<id>');
      expect(words(other, KEY)).toBe(words(unknown, UNKNOWN));
    },
  );

  it.each(cannot)(
    '%s runs the same number of queries for another’s key and an unknown one',
    async (_n, actor) => {
      const a = db(ADA);
      const b = db(ADA);
      await lookup('ApiKeyRef', KEY, at(a, actor)).catch(() => undefined);
      await lookup('ApiKeyRef', UNKNOWN, at(b, actor)).catch(() => undefined);
      expect(a.calls.length).toBe(b.calls.length);
      // An actor with a user runs exactly one query; the system has none to run.
      expect(a.calls.length).toBe(actor.userId === undefined ? 0 : 1);
      if (a.calls[0] !== undefined) expect(a.calls[0].params[2]).toBe(false);
    },
  );

  it('lets a signed-in Admin find anyone’s key, a revoked one included', async () => {
    // The stand-in applies the SQL's condition only: revoked keys are not excluded by it.
    const database = db(ADA);
    const admin = { ...member(BEN), role: 'admin' as const };
    await expect(lookup('ApiKeyRef', KEY, at(database, admin))).resolves.toEqual({
      id: KEY,
      userId: ADA,
    });
    expect(database.calls[0]?.params[2]).toBe(true);
    expect(database.calls[0]?.text).not.toMatch(/revoked_at/);
  });

  it('is NOT_FOUND for text that is not an id, without a lookup', async () => {
    const database = db(ADA);
    await expect(
      lookup('ApiKeyRef', 'Deploy script', at(database, member(ADA))),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(database.calls).toEqual([]);
  });

  it('is not tied to a team, so a limited key’s team list does not narrow it', () => {
    expect(teamIdOf('ApiKeyRef', { id: KEY, userId: ADA })).toBeNull();
  });
});

describe('apiKey.list and apiKey.listWorkspace (SPEC-060 §5.1, §5.5 item 3, AC-13)', () => {
  const rows = [
    keyRow({
      id: '01930000-0000-7000-8000-000000000a01',
      created_at: new Date('2026-11-01T00:00:00Z'),
    }),
    keyRow({
      id: '01930000-0000-7000-8000-000000000a02',
      name: 'Newer',
      created_at: new Date('2026-11-02T00:00:00Z'),
      permissions: null,
      allow_destructive: true,
      team_ids: [ENG, SEC],
      last_used_at: new Date('2026-11-03T00:00:00Z'),
    }),
    keyRow({
      id: '01930000-0000-7000-8000-000000000b01',
      user_id: BEN,
      name: 'Ben’s',
      created_at: new Date('2026-11-04T00:00:00Z'),
      permissions: ['write', 'create_issues'],
    }),
    keyRow({
      id: '01930000-0000-7000-8000-000000000b02',
      user_id: BEN,
      revoked_at: new Date('2026-11-05T00:00:00Z'),
    }),
  ];
  const users = [
    { id: ADA, name: 'Ada Lovelace' },
    { id: BEN, name: 'Ben' },
  ];

  it('lists only the caller’s active keys, newest first, scoped by user in SQL', async () => {
    const t = setup({ world: { keys: rows, visibleTeams: [ENG] } });
    const page = await apiKeyListHandler.run(t.ctx, apiKeyList.input.parse({}));
    expect(page.nodes.map((k) => k.name)).toEqual(['Newer', 'Deploy script']);
    const read = t.fake.statements.find((s) => s.step === 'read keys');
    expect(read?.params[0]).toBe(ADA);
    expect(read?.text).toMatch(/"user_id" = \$1/);
    expect(read?.text).toMatch(/"revoked_at" is null/);
    expect(page.pageInfo).toEqual({ hasNextPage: false, endCursor: null });
  });

  it('never returns the hash, and shows a key for every team with no team ids', async () => {
    const t = setup({ world: { keys: rows } });
    const page = await apiKeyListHandler.run(t.ctx, apiKeyList.input.parse({}));
    expect(JSON.stringify(page)).not.toContain('f'.repeat(64));
    expect(page.nodes.find((k) => k.name === 'Deploy script')).toMatchObject({
      teamAccess: 'all',
      teamIds: [],
      permissions: ['read'],
    });
    expect(page.nodes.find((k) => k.name === 'Newer')).toMatchObject({ permissions: 'full' });
    expect(() => apiKeyList.output.parse(page)).not.toThrow();
  });

  it('shows only the teams the caller can see, with no count of the hidden ones (§5.5 item 3)', async () => {
    const t = setup({ world: { keys: rows, visibleTeams: [ENG] } });
    const page = await apiKeyListHandler.run(t.ctx, apiKeyList.input.parse({}));
    const limited = page.nodes.find((k) => k.name === 'Newer');
    expect(limited).toMatchObject({ teamAccess: 'limited', teamIds: [ENG] });
    expect(JSON.stringify(page)).not.toContain(SEC);
    // Nothing visible: still limited, with an empty list, never "all".
    const none = setup({ world: { keys: rows, visibleTeams: [] } });
    const hidden = await apiKeyListHandler.run(none.ctx, apiKeyList.input.parse({}));
    expect(hidden.nodes.find((k) => k.name === 'Newer')).toMatchObject({
      teamAccess: 'limited',
      teamIds: [],
    });
    expect(Object.keys(limited ?? {}).sort()).toEqual(
      [
        'allowDestructive',
        'createdAt',
        'id',
        'lastUsedAt',
        'name',
        'permissions',
        'prefix',
        'revokedAt',
        'teamAccess',
        'teamIds',
      ].sort(),
    );
  });

  it('asks for the teams the caller can see in SQL, with the caller’s groups', async () => {
    const t = setup({ world: { keys: rows, visibleTeams: [ENG] } });
    await apiKeyListHandler.run(t.ctx, apiKeyList.input.parse({}));
    const read = t.fake.statements.find((s) => s.step === 'read teams');
    expect(read?.text).toMatch(/sync_groups/);
    expect(read?.params.flat()).toEqual(expect.arrayContaining([ENG, SEC]));
  });

  it('lists every active key with its owner, for an Admin, and leaves out revoked keys', async () => {
    const t = setup({ world: { keys: rows, users, visibleTeams: [ENG] } });
    const page = await apiKeyListWorkspaceHandler.run(t.ctx, apiKeyListWorkspace.input.parse({}));
    expect(page.nodes.map((k) => [k.name, k.owner.name])).toEqual([
      ['Ben’s', 'Ben'],
      ['Newer', 'Ada Lovelace'],
      ['Deploy script', 'Ada Lovelace'],
    ]);
    expect(page.nodes[0]?.owner).toEqual({ id: BEN, name: 'Ben' });
    expect(() => apiKeyListWorkspace.output.parse(page)).not.toThrow();
    expect(JSON.stringify(page)).not.toContain(SEC);
  });

  it('is for Admins only (permission)', () => {
    const member = userActor({ userId: ADA, role: 'member', memberships: [], sessionId: SESSION });
    const admin = userActor({ userId: ADA, role: 'admin', memberships: [], sessionId: SESSION });
    expect(evaluatePermission(apiKeyListWorkspace, member, {}, {}).allowed).toBe(false);
    expect(evaluatePermission(apiKeyListWorkspace, admin, {}, {}).allowed).toBe(true);
    expect(evaluatePermission(apiKeyList, member, {}, {}).allowed).toBe(true);
  });

  it('filters by permissions, user and last use, and never by teams', async () => {
    const t = setup({ world: { keys: rows, users, visibleTeams: [] } });
    const run = (filter: unknown) =>
      apiKeyListWorkspaceHandler.run(t.ctx, apiKeyListWorkspace.input.parse({ filter }));
    const names = async (filter: unknown) => (await run(filter)).nodes.map((k) => k.name);
    expect(await names({ field: 'permissions', op: 'contains', value: 'create_issues' })).toEqual([
      'Ben’s',
    ]);
    expect(await names({ field: 'permissions', op: 'eq', value: 'full' })).toEqual(['Newer']);
    expect(await names({ field: 'userId', op: 'eq', value: BEN })).toEqual(['Ben’s']);
    expect(await names({ field: 'lastUsedAt', op: 'exists', value: true })).toEqual(['Newer']);
    // Not a filter of SPEC-060 §6.1, on either list.
    await expect(run({ field: 'allowDestructive', op: 'eq', value: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      apiKeyListHandler.run(
        t.ctx,
        apiKeyList.input.parse({ filter: { field: 'allowDestructive', op: 'eq', value: true } }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(run({ field: 'teamIds', op: 'eq', value: ENG })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      apiKeyListWorkspaceHandler.run(
        t.ctx,
        apiKeyListWorkspace.input.parse({ orderBy: { field: 'teamIds' } }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('pages and sorts by last use, with unused keys last', async () => {
    const t = setup({ world: { keys: rows, users } });
    const first = await apiKeyListWorkspaceHandler.run(
      t.ctx,
      apiKeyListWorkspace.input.parse({
        limit: 2,
        orderBy: { field: 'lastUsedAt', direction: 'desc' },
      }),
    );
    expect(first.nodes[0]?.name).toBe('Newer');
    expect(first.pageInfo.hasNextPage).toBe(true);
    const second = await apiKeyListWorkspaceHandler.run(
      t.ctx,
      apiKeyListWorkspace.input.parse({
        limit: 2,
        orderBy: { field: 'lastUsedAt', direction: 'desc' },
        cursor: first.pageInfo.endCursor,
      }),
    );
    expect(second.nodes).toHaveLength(1);
  });

  it('fails closed on a stored key with malformed permissions, never reading it as more access', async () => {
    for (const permissions of [['read', 'root'], [], ['read', 'read']]) {
      const t = setup({ world: { keys: [keyRow({ permissions })] } });
      await expect(apiKeyListHandler.run(t.ctx, apiKeyList.input.parse({}))).rejects.toThrow(
        /malformed permissions/,
      );
    }
  });
});

describe('apiSettings (SPEC-060 §3.3, §4.6 rule 5, §6.1, AC-12; SPEC-061 §4.2, AC-13)', () => {
  it('reads both switches and whether the server offers MCP', async () => {
    const on = setup({ world: { memberKeysEnabled: true, mcpEnabled: true } });
    expect(await apiSettingsGetHandler.run(on.ctx, {})).toEqual({
      memberKeysEnabled: true,
      mcpEnabled: true,
      mcpAvailable: true,
    });
    const off = setup({
      world: { memberKeysEnabled: false, mcpEnabled: false },
      mcpAvailable: false,
    });
    expect(await apiSettingsGetHandler.run(off.ctx, {})).toEqual({
      memberKeysEnabled: false,
      mcpEnabled: false,
      mcpAvailable: false,
    });
  });

  it('locks the settings row FOR UPDATE before it reads, then writes and audits the old and new value', async () => {
    const t = setup();
    const result = await apiSettingsUpdateHandler.run(t.ctx, { memberKeysEnabled: false });
    expect(result).toEqual({ memberKeysEnabled: false, mcpEnabled: true, mcpAvailable: true });
    // The workspace row is read after the settings row, and is not written: only the key switch changed.
    expect(t.order).toEqual(['lock settings update', 'read workspace', 'update settings']);
    expect(t.fake.statements[0]?.text).toMatch(/ for update$/);
    expect(t.repoUpdates).toEqual([]);
    expect(t.audits).toEqual([
      {
        event: 'api_settings.updated',
        fields: { actorId: ADA, changes: { memberKeysEnabled: { from: true, to: false } } },
        message: 'api settings changed',
      },
    ]);
    // Audit only: no outbox event.
    expect(t.events).toEqual([]);
  });

  it('writes the MCP switch through the repo layer, after the settings row, and audits it', async () => {
    const t = setup({ world: { mcpEnabled: true } });
    const result = await apiSettingsUpdateHandler.run(t.ctx, { mcpEnabled: false });
    expect(result).toEqual({ memberKeysEnabled: true, mcpEnabled: false, mcpAvailable: true });
    // Lock order: the settings row, then the workspace row (FOR NO KEY UPDATE), then the write.
    expect(t.order).toEqual([
      'lock settings update',
      'read workspace',
      'lock workspace',
      'repo.update Workspace',
    ]);
    expect(t.fake.statements.map((s) => s.step)).not.toContain('update settings');
    expect(t.fake.statements[2]?.text).toMatch(/ for no key update$/);
    expect(t.repoUpdates).toEqual([
      { model: 'Workspace', id: WORKSPACE_ID, changes: { mcpEnabled: false } },
    ]);
    expect(t.world.mcpEnabled).toBe(false);
    expect(t.audits).toEqual([
      {
        event: 'api_settings.updated',
        fields: { actorId: ADA, changes: { mcpEnabled: { from: true, to: false } } },
        message: 'api settings changed',
      },
    ]);
  });

  it('changes both switches in one call, and audits both', async () => {
    const t = setup({ world: { mcpEnabled: false } });
    const result = await apiSettingsUpdateHandler.run(t.ctx, {
      memberKeysEnabled: false,
      mcpEnabled: true,
    });
    expect(result).toEqual({ memberKeysEnabled: false, mcpEnabled: true, mcpAvailable: true });
    expect(t.audits).toHaveLength(1);
    expect(t.audits[0]?.fields).toEqual({
      actorId: ADA,
      changes: {
        memberKeysEnabled: { from: true, to: false },
        mcpEnabled: { from: false, to: true },
      },
    });
  });

  it('records nothing for a change that changes nothing, or an empty change', async () => {
    for (const input of [{ memberKeysEnabled: true }, { mcpEnabled: true }, {}]) {
      const t = setup({ world: { memberKeysEnabled: true, mcpEnabled: true } });
      expect(await apiSettingsUpdateHandler.run(t.ctx, input)).toEqual({
        memberKeysEnabled: true,
        mcpEnabled: true,
        mcpAvailable: true,
      });
      expect(t.order).toEqual(['lock settings update', 'read workspace']);
      expect(t.repoUpdates).toEqual([]);
      expect(t.audits).toEqual([]);
      expect(t.events).toEqual([]);
    }
  });

  it('touches no API key: turning either switch off leaves existing keys working (Q3)', async () => {
    const t = setup({ world: { keys: [keyRow()] } });
    await apiSettingsUpdateHandler.run(t.ctx, { memberKeysEnabled: false, mcpEnabled: false });
    expect(t.fake.statements.some((s) => /api_keys/.test(s.text))).toBe(false);
    expect(t.world.keys[0]?.revoked_at).toBeNull();
  });

  it('may be changed by Admins only, and read by anyone signed in (permission)', () => {
    const member = userActor({ userId: ADA, role: 'member', memberships: [], sessionId: SESSION });
    const admin = userActor({ userId: ADA, role: 'admin', memberships: [], sessionId: SESSION });
    expect(evaluatePermission(apiSettingsUpdate, member, {}, {}).allowed).toBe(false);
    expect(evaluatePermission(apiSettingsUpdate, admin, {}, {}).allowed).toBe(true);
    expect(evaluatePermission(apiSettingsGet, member, {}, {}).allowed).toBe(true);
  });
});

describe('who may call these operations with a key (SPEC-060 §5.2, AC-6, AC-22)', () => {
  const key = (permissions: ApiKeyScope['permissions']): Actor =>
    userActor({
      userId: ADA,
      role: 'admin',
      memberships: [],
      via: { kind: 'api', apiKey: { id: 'k', permissions, teamIds: null, allowDestructive: true } },
    });

  it('refuses every apiKey.* operation and apiSettings.update to every key, even full access', async () => {
    const { keyOperationProblem } = await import('@surface/domain');
    for (const op of [
      apiKeyCreate,
      apiKeyList,
      apiKeyListWorkspace,
      apiKeyRevoke,
      apiSettingsUpdate,
    ]) {
      expect(op.sessionOnly, op.name).toBe(true);
      for (const permissions of [null, ['read', 'write', 'admin'] as const]) {
        expect(keyOperationProblem(op, key(permissions)), op.name).toBe(
          `${op.name} can't be run with an API key. Sign in to Surface to do this.`,
        );
      }
    }
  });

  it('lets a key that can read call apiSettings.get, and not a key that can only create', async () => {
    const { keyOperationProblem } = await import('@surface/domain');
    expect(keyOperationProblem(apiSettingsGet, key(['read']))).toBeUndefined();
    expect(keyOperationProblem(apiSettingsGet, key(null))).toBeUndefined();
    expect(keyOperationProblem(apiSettingsGet, key(['create_issues']))).toMatch(/needs the Read/);
  });

  it('makes the secret operation refuse the sync queue and replays (secretOutput)', () => {
    expect(apiKeyCreate.secretOutput?.replayMessage).toBe(
      'This API key was already created, and it is shown only once. Revoke it and create a new one.',
    );
    for (const op of [
      apiKeyList,
      apiKeyListWorkspace,
      apiKeyRevoke,
      apiSettingsGet,
      apiSettingsUpdate,
    ]) {
      expect(op.secretOutput, op.name).toBeUndefined();
    }
  });

  it('has the create dialog’s ui and optimistic (S5), and a handler for every operation', () => {
    expect(apiKeyCreate.ui).toMatchObject({ title: 'Create API key…', contexts: ['global'] });
    expect('optimistic' in apiKeyCreate && apiKeyCreate.optimistic !== undefined).toBe(true);
    for (const name of [
      'apiKey.create',
      'apiKey.list',
      'apiKey.listWorkspace',
      'apiKey.revoke',
      'apiSettings.get',
      'apiSettings.update',
    ]) {
      expect(registry.get(name), name).toBeDefined();
      expect(
        HANDLERS.some((h) => h.op.name === name),
        name,
      ).toBe(true);
    }
  });

  it('keeps every example valid against its input, apiKey.create’s password included', () => {
    for (const op of [
      apiKeyCreate,
      apiKeyList,
      apiKeyListWorkspace,
      apiKeyRevoke,
      apiSettingsGet,
      apiSettingsUpdate,
    ]) {
      for (const example of op.examples) {
        expect(op.input.safeParse(example).success, `${op.name} ${JSON.stringify(example)}`).toBe(
          true,
        );
      }
    }
  });
});
