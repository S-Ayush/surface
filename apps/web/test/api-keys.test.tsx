// PLAN-060 S5 (SPEC-060 §3, §7; AC-12, 13, 14 UI parts; AC-18, 19 unit parts): the API key list
// and its Revoke, the New API key form and flow (the secret shown once, lost responses, double
// clicks), the Admin API page's switch, the password change's "Also revoke my API keys", and
// "Create API key…" in the command menu. The browser flow (AC-20) is checked by hand.
import { CSRF_HEADER } from '@surface/sync-protocol';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { settingsNav, SETTINGS } from '../src/app/settings.js';
import { ApiSettingsFlow } from '../src/features/api-settings/api-settings.js';
import {
  closeNeedsConfirm,
  destructiveAvailable,
  EMPTY_KEY_FORM,
  KEY_FORM,
  KeyFlow,
  keyFormProblems,
  mayCloseKeyDialog,
  permissionChoices,
  withAccess,
  withPermission,
  withTeam,
  type KeyForm,
  type KeyView,
} from '../src/features/security/api-key-form.js';
import {
  ApiKeysApiContext,
  httpApiKeysApi,
  UNCONFIRMED_KEY,
  type ApiKey,
  type ApiKeysApi,
  type CreateKeyAnswer,
} from '../src/features/security/api-keys-api.js';
import {
  keyDialogState,
  keyMetaText,
  KeysFlow,
  keysLoading,
  lastUsedText,
  permissionsText,
  teamAccessText,
  type KeysView,
} from '../src/features/security/api-keys.js';
import { KeyFormFields, ShownKey } from '../src/features/security/ApiKeyDialog.js';
import { KeyList, OFFLINE_TEXT } from '../src/features/security/ApiKeysSection.js';
import {
  openApiKeyDialog,
  SECURITY_COMMANDS,
  SECURITY_PATH,
} from '../src/features/security/commands.js';
import { changedText, changePassword } from '../src/features/security/password.js';
import { httpSettingsApi } from '../src/features/files/api.js';
import { InviteRequests } from '../src/features/invites/requests.js';
import { OPERATION_COMMANDS } from '../src/features/commands.js';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const key = (extra: Partial<ApiKey> = {}): ApiKey => ({
  id: '01930000-0000-7000-8000-000000000a01',
  name: 'Deploy script',
  prefix: 'sfc_AbCd',
  permissions: ['read'],
  allowDestructive: false,
  teamAccess: 'all',
  teamIds: [],
  createdAt: new Date(NOW.getTime() - 3 * DAY).toISOString(),
  lastUsedAt: null,
  revokedAt: null,
  ...extra,
});

const SECRET = `sfc_${'x'.repeat(43)}`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const refusal = (status: number, code: string, message: string, field?: string) =>
  json(status, {
    ok: false,
    error: {
      code,
      message,
      correlationId: 'c',
      ...(field === undefined ? {} : { issues: [{ path: [field], message }] }),
    },
  });

type Sent = { url: string; init: RequestInit | undefined };

function apiAnswering(answer: (url: string) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const api = httpApiKeysApi(
    async (url, init) => {
      sent.push({ url, init });
      return answer(url);
    },
    () => 'surface_csrf=tok',
  );
  const inputOf = (index: number): unknown => {
    const body = sent[index]?.init?.body;
    return typeof body === 'string' ? JSON.parse(body) : body;
  };
  return { api, sent, inputOf };
}

const FILLED: KeyForm = { ...EMPTY_KEY_FORM, name: 'Deploy script', currentPassword: 'pw-123' };

// What `apiSettings.get` answers now: the MCP fields came with PLAN-061 S2.
const SETTINGS_OFF = { memberKeysEnabled: false, mcpEnabled: true, mcpAvailable: true };
const SETTINGS_ON = { memberKeysEnabled: true, mcpEnabled: true, mcpAvailable: true };

describe('httpApiKeysApi', () => {
  it('lists keys with apiKey.list and the workspace’s with apiKey.listWorkspace', async () => {
    const { api, sent } = apiAnswering((url) =>
      json(200, {
        ok: true,
        result: {
          nodes: [
            url.endsWith('listWorkspace')
              ? { ...key(), owner: { id: '01930000-0000-7000-8000-000000000001', name: 'Ada' } }
              : key(),
          ],
          pageInfo: { hasNextPage: true, endCursor: 'c' },
        },
      }),
    );
    expect(await api.list()).toMatchObject({ ok: true, result: { more: true } });
    expect(await api.workspaceKeys()).toMatchObject({
      ok: true,
      result: { keys: [{ owner: { name: 'Ada' } }] },
    });
    expect(sent.map((s) => s.url)).toEqual([
      '/api/ops/apiKey.list',
      '/api/ops/apiKey.listWorkspace',
    ]);
  });

  it('creates with apiKey.create, the CSRF token and the password, and returns the secret', async () => {
    const { api, sent, inputOf } = apiAnswering(() =>
      json(200, { ok: true, result: { key: key(), secret: SECRET } }),
    );
    const answer = await api.create({
      name: 'Deploy script',
      permissions: ['read', 'write'],
      allowDestructive: true,
      teams: ['01930000-0000-7000-8000-0000000000e1'],
      currentPassword: 'pw-123',
    });
    expect(answer).toMatchObject({ ok: true, secret: SECRET });
    expect(sent[0]?.url).toBe('/api/ops/apiKey.create');
    expect(new Headers(sent[0]?.init?.headers).get(CSRF_HEADER)).toBe('tok');
    expect(inputOf(0)).toEqual({
      input: {
        name: 'Deploy script',
        permissions: ['read', 'write'],
        allowDestructive: true,
        teams: ['01930000-0000-7000-8000-0000000000e1'],
        currentPassword: 'pw-123',
      },
    });
    await api.create({
      name: 'All',
      permissions: 'full',
      allowDestructive: false,
      currentPassword: 'pw-123',
    });
    expect(inputOf(1)).toEqual({
      input: {
        name: 'All',
        permissions: 'full',
        allowDestructive: false,
        currentPassword: 'pw-123',
      },
    });
  });

  it('puts a refusal on its field, and says the key may exist when no answer arrived (E11)', async () => {
    const wrong = apiAnswering(() =>
      refusal(
        400,
        'INVALID_INPUT',
        'Your current password is not right. Check it and try again.',
        'currentPassword',
      ),
    ).api;
    expect(await wrong.create({ ...FILLED, permissions: 'full', allowDestructive: false })).toEqual(
      {
        ok: false,
        message: 'Your current password is not right. Check it and try again.',
        field: 'currentPassword',
      },
    );
    const off = apiAnswering(() =>
      refusal(403, 'FORBIDDEN', 'An Admin has turned off API keys for Members.'),
    ).api;
    expect(await off.create({ ...FILLED, permissions: 'full', allowDestructive: false })).toEqual({
      ok: false,
      message: 'An Admin has turned off API keys for Members.',
    });
    for (const lost of [
      httpApiKeysApi(
        () => Promise.reject(new TypeError('fetch failed')),
        () => '',
      ),
      apiAnswering(() => refusal(500, 'INTERNAL', 'db exploded')).api,
      apiAnswering(() => json(200, { ok: true, result: { key: key() } })).api,
    ]) {
      expect(
        await lost.create({ ...FILLED, permissions: 'full', allowDestructive: false }),
      ).toEqual({ ok: false, message: UNCONFIRMED_KEY, unconfirmed: true });
    }
  });

  it('revokes with apiKey.revoke and reads and sets the Members switch', async () => {
    const { api, sent, inputOf } = apiAnswering((url) =>
      url.endsWith('apiKey.revoke')
        ? json(200, { ok: true, result: key({ revokedAt: NOW.toISOString() }) })
        : json(200, { ok: true, result: SETTINGS_OFF }),
    );
    expect(await api.revoke(key().id)).toMatchObject({ ok: true });
    expect(await api.settings()).toEqual({ ok: true, result: SETTINGS_OFF });
    expect(await api.setMemberKeysEnabled(false)).toMatchObject({ ok: true });
    expect(await api.setMcpEnabled(false)).toMatchObject({ ok: true });
    expect(sent.map((s) => s.url)).toEqual([
      '/api/ops/apiKey.revoke',
      '/api/ops/apiSettings.get',
      '/api/ops/apiSettings.update',
      '/api/ops/apiSettings.update',
    ]);
    expect(inputOf(0)).toEqual({ input: { key: key().id } });
    expect(inputOf(2)).toEqual({ input: { memberKeysEnabled: false } });
    expect(inputOf(3)).toEqual({ input: { mcpEnabled: false } });
  });
});

function fakeApi(over: Partial<ApiKeysApi> = {}): ApiKeysApi {
  return {
    list: () => Promise.resolve({ ok: true, result: { keys: [key()], more: false } }),
    workspaceKeys: () => Promise.resolve({ ok: true, result: { keys: [], more: false } }),
    create: () => Promise.resolve({ ok: true, key: key(), secret: SECRET }),
    revoke: () => Promise.resolve({ ok: true, result: key() }),
    settings: () => Promise.resolve({ ok: true, result: SETTINGS_ON }),
    setMemberKeysEnabled: (enabled) =>
      Promise.resolve({ ok: true, result: { ...SETTINGS_ON, memberKeysEnabled: enabled } }),
    setMcpEnabled: (enabled) =>
      Promise.resolve({ ok: true, result: { ...SETTINGS_ON, mcpEnabled: enabled } }),
    ...over,
  };
}

describe('KeysFlow', () => {
  const sourceOf = (api: ApiKeysApi) => ({
    load: () => api.list(),
    revoke: (id: string) => api.revoke(id),
    settings: () => api.settings(),
  });

  it('loads the keys and whether Members may create them', async () => {
    const views: KeysView<ApiKey>[] = [];
    const flow = new KeysFlow(sourceOf(fakeApi()), (view) => views.push(view));
    await flow.load();
    expect(views[0]).toMatchObject({ loading: true });
    expect(flow.view).toMatchObject({
      loading: false,
      keys: [{ name: 'Deploy script' }],
      memberKeysEnabled: true,
      error: null,
    });
  });

  it('shows a failed load as an error with nothing listed, and loads again on request', async () => {
    let fail = true;
    const api = fakeApi({
      list: () =>
        Promise.resolve(
          fail
            ? { ok: false, code: 'UNREACHABLE', message: 'Couldn’t reach Surface.' }
            : { ok: true, result: { keys: [key()], more: false } },
        ),
    });
    const flow = new KeysFlow(sourceOf(api), () => undefined);
    await flow.load();
    expect(flow.view).toMatchObject({ loading: false, keys: [], error: 'Couldn’t reach Surface.' });
    fail = false;
    await flow.load();
    expect(flow.view).toMatchObject({ error: null, keys: [{ name: 'Deploy script' }] });
  });

  it('revokes one key and reloads; a double click sends one request', async () => {
    const revoke = vi.fn(() => Promise.resolve({ ok: true as const, result: key() }));
    const flow = new KeysFlow(sourceOf(fakeApi({ revoke })), () => undefined);
    await flow.load();
    const first = flow.revoke(key().id);
    const second = flow.revoke(key().id);
    expect(flow.view.revoking).toBe(key().id);
    await Promise.all([first, second]);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(flow.view.revoking).toBeNull();
  });

  it('keeps a refusal to revoke on the page after the reload', async () => {
    const flow = new KeysFlow(
      sourceOf(
        fakeApi({
          revoke: () =>
            Promise.resolve({ ok: false, code: 'NOT_FOUND', message: 'That key is gone.' }),
        }),
      ),
      () => undefined,
    );
    await flow.load();
    await flow.revoke(key().id);
    expect(flow.view.error).toBe('That key is gone.');
  });

  it('drops a load that answers after a newer one', async () => {
    const answers: ((value: Awaited<ReturnType<ApiKeysApi['list']>>) => void)[] = [];
    const api = fakeApi({
      list: () => new Promise((resolve) => answers.push(resolve)),
    });
    const flow = new KeysFlow(sourceOf(api), () => undefined);
    const older = flow.load();
    const newer = flow.load();
    answers[1]?.({ ok: true, result: { keys: [key({ name: 'New' })], more: false } });
    await newer;
    answers[0]?.({ ok: true, result: { keys: [key({ name: 'Old' })], more: false } });
    await older;
    expect(flow.view.keys.map((k) => k.name)).toEqual(['New']);
  });
});

describe('the key text', () => {
  it('names the permissions in the dialog’s order, and full access', () => {
    expect(permissionsText('full')).toBe('Full access');
    expect(permissionsText(['create_comments', 'read', 'write'])).toBe(
      'Read, Write, Create comments',
    );
  });

  it('says "All teams", the team keys you can see, or only that it is limited', () => {
    const teamKeys = new Map([['t-1', 'ENG']]);
    expect(teamAccessText({ teamAccess: 'all', teamIds: [] }, teamKeys)).toBe('All teams');
    expect(teamAccessText({ teamAccess: 'limited', teamIds: ['t-1'] }, teamKeys)).toBe('ENG');
    expect(teamAccessText({ teamAccess: 'limited', teamIds: [] }, teamKeys)).toBe('Selected teams');
  });

  it('says when a key was last used, and "Never used"', () => {
    expect(lastUsedText(null, NOW)).toBe('Never used');
    expect(lastUsedText(new Date(NOW.getTime() - MINUTE).toISOString(), NOW)).toBe('Used just now');
    expect(lastUsedText(new Date(NOW.getTime() - 5 * MINUTE).toISOString(), NOW)).toBe(
      'Used 5 minutes ago',
    );
  });

  it('gives a row the prefix, permissions, teams, creation and last use', () => {
    const text = keyMetaText(key({ allowDestructive: true, permissions: 'full' }), new Map(), NOW);
    expect(text).toContain('sfc_AbCd…');
    expect(text).toContain('Full access · Destructive actions allowed');
    expect(text).toContain('All teams');
    expect(text).toContain('Never used');
    expect(text).not.toContain(SECRET);
  });
});

describe('the New API key form (SPEC-060 §3.1)', () => {
  it('starts with only Read selected, all teams, and the destructive switch off', () => {
    expect(EMPTY_KEY_FORM).toMatchObject({
      access: 'selected',
      permissions: ['read'],
      allowDestructive: false,
      teamAccess: 'all',
    });
    expect(destructiveAvailable(EMPTY_KEY_FORM)).toBe(false);
  });

  it('offers Admin only to Admins', () => {
    expect(permissionChoices(true)).toContain('admin');
    expect(permissionChoices(false)).not.toContain('admin');
  });

  it('allows destructive actions with full access, Write or Admin, and clears the switch when they go', () => {
    const write = { ...withPermission(EMPTY_KEY_FORM, 'write', true), allowDestructive: true };
    expect(destructiveAvailable(write)).toBe(true);
    expect(withPermission(write, 'write', false).allowDestructive).toBe(false);
    const full = { ...withAccess(EMPTY_KEY_FORM, 'full'), allowDestructive: true };
    expect(destructiveAvailable(full)).toBe(true);
    expect(withAccess(full, 'selected').allowDestructive).toBe(false);
  });

  it('keeps picked permissions and teams in a stable order', () => {
    const form = withPermission(
      withPermission(EMPTY_KEY_FORM, 'create_issues', true),
      'write',
      true,
    );
    expect(form.permissions).toEqual(['read', 'write', 'create_issues']);
    const teams = withTeam(withTeam(EMPTY_KEY_FORM, 'a', true), 'b', true);
    expect(teams.teams).toEqual(['a', 'b']);
    expect(withTeam(teams, 'a', false).teams).toEqual(['b']);
  });

  it('names what is missing: the name, a permission, a team and the password', () => {
    expect(keyFormProblems(EMPTY_KEY_FORM, false)).toEqual({
      name: 'API key name is required, like Deploy script.',
      currentPassword: 'Enter your current password.',
    });
    expect(
      keyFormProblems(
        {
          ...FILLED,
          name: 'x'.repeat(65),
          permissions: [],
          teamAccess: 'selected',
        },
        false,
      ),
    ).toEqual({
      name: 'API key name must be 64 characters or fewer.',
      permissions: 'Choose at least one permission, or full access.',
      teams: 'Choose at least one team, or all teams.',
    });
    // An Admin-only permission doesn't count for a Member.
    expect(keyFormProblems({ ...FILLED, permissions: ['admin'] }, false).permissions).toBeDefined();
    expect(keyFormProblems({ ...FILLED, permissions: ['admin'] }, true)).toEqual({});
    expect(keyFormProblems(FILLED, false)).toEqual({});
  });
});

describe('KeyFlow', () => {
  function flowOf(api: Pick<ApiKeysApi, 'create'>, onCreated = () => undefined) {
    const views: KeyView[] = [];
    const flow = new KeyFlow(api, (view) => views.push(view), onCreated);
    return { flow, views };
  }

  it('sends nothing while the form has problems', async () => {
    const create = vi.fn();
    const { flow } = flowOf({ create });
    await flow.create(EMPTY_KEY_FORM, false);
    expect(create).not.toHaveBeenCalled();
    expect(flow.view).toEqual({
      ...KEY_FORM,
      errors: {
        name: 'API key name is required, like Deploy script.',
        currentPassword: 'Enter your current password.',
      },
    });
  });

  it('shows the whole key once after it is made, and reloads the list', async () => {
    const onCreated = vi.fn();
    const create = vi.fn(() =>
      Promise.resolve<CreateKeyAnswer>({ ok: true, key: key(), secret: SECRET }),
    );
    const { flow, views } = flowOf({ create }, onCreated);
    await flow.create({ ...FILLED, access: 'full', allowDestructive: true }, false);
    expect(create).toHaveBeenCalledWith({
      name: 'Deploy script',
      permissions: 'full',
      allowDestructive: true,
      currentPassword: 'pw-123',
    });
    expect(flow.view).toEqual({ phase: 'shown', key: key(), secret: SECRET, copied: false });
    expect(onCreated).toHaveBeenCalledTimes(1);
    // The password and the secret are held by nothing but the shown view.
    expect(JSON.stringify(views.slice(0, -1))).not.toContain(SECRET);
    expect(JSON.stringify(views)).not.toContain('pw-123');
  });

  it('sends the picked teams, and no destructive flag a permission no longer allows', async () => {
    const create = vi.fn(() =>
      Promise.resolve<CreateKeyAnswer>({ ok: true, key: key(), secret: SECRET }),
    );
    const { flow } = flowOf({ create });
    await flow.create(
      {
        ...FILLED,
        teamAccess: 'selected',
        teams: ['t-1'],
        allowDestructive: true,
      },
      false,
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ teams: ['t-1'], allowDestructive: false, permissions: ['read'] }),
    );
  });

  it('sends one request for a double click, and ignores a form once the key is shown', async () => {
    const create = vi.fn(() =>
      Promise.resolve<CreateKeyAnswer>({ ok: true, key: key(), secret: SECRET }),
    );
    const { flow } = flowOf({ create });
    const first = flow.create(FILLED, false);
    expect(flow.view).toMatchObject({ phase: 'form', busy: true });
    expect(mayCloseKeyDialog(flow.view)).toBe(false);
    const second = flow.create(FILLED, false);
    await Promise.all([first, second]);
    await flow.create(FILLED, false);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('puts the wrong-password refusal under the password and lets the person try again', async () => {
    let answer: CreateKeyAnswer = {
      ok: false,
      message: 'Your current password is not right. Check it and try again.',
      field: 'currentPassword',
    };
    const create = vi.fn(() => Promise.resolve(answer));
    const { flow } = flowOf({ create });
    await flow.create(FILLED, false);
    expect(flow.view).toEqual({
      ...KEY_FORM,
      errors: { currentPassword: 'Your current password is not right. Check it and try again.' },
    });
    answer = { ok: true, key: key(), secret: SECRET };
    await flow.create(FILLED, false);
    expect(flow.view.phase).toBe('shown');
  });

  it('says the key may exist when the answer is lost, and reloads the list so the person can see', async () => {
    const onCreated = vi.fn();
    const { flow } = flowOf(
      { create: () => Promise.resolve({ ok: false, message: UNCONFIRMED_KEY, unconfirmed: true }) },
      onCreated,
    );
    await flow.create(FILLED, false);
    expect(flow.view).toEqual({ ...KEY_FORM, error: UNCONFIRMED_KEY });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('asks before closing a key that was not copied, and not after', async () => {
    const { flow } = flowOf({
      create: () => Promise.resolve({ ok: true, key: key(), secret: SECRET }),
    });
    expect(closeNeedsConfirm(flow.view)).toBe(false);
    await flow.create(FILLED, false);
    expect(mayCloseKeyDialog(flow.view)).toBe(true);
    expect(closeNeedsConfirm(flow.view)).toBe(true);
    flow.markCopied();
    expect(closeNeedsConfirm(flow.view)).toBe(false);
  });
});

describe('the password change (SPEC-060 Q4)', () => {
  const values = { current: 'old-password', next: 'new-password-1', again: 'new-password-1' };

  it('keeps keys unless "Also revoke my API keys" is ticked', async () => {
    const change = vi.fn(() =>
      Promise.resolve({ ok: true as const, result: { endedSessions: 1 } }),
    );
    const api = { changePassword: change };
    expect(await changePassword(api, values)).toEqual({ phase: 'changed', endedSessions: 1 });
    expect(change).toHaveBeenLastCalledWith('old-password', 'new-password-1', false);
    expect(await changePassword(api, { ...values, revokeApiKeys: true })).toEqual({
      phase: 'changed',
      endedSessions: 1,
      keysRevoked: true,
    });
    expect(change).toHaveBeenLastCalledWith('old-password', 'new-password-1', true);
  });

  it('says that keys were revoked', () => {
    expect(changedText(0, true)).toBe('Password changed. Your API keys were revoked.');
    expect(changedText(2, true)).toBe(
      'Password changed. 2 other sessions were logged out. Your API keys were revoked.',
    );
    expect(changedText(1)).toBe('Password changed. 1 other session was logged out.');
  });

  it('sends revokeApiKeys over the wire only when ticked', async () => {
    const bodies: unknown[] = [];
    const api = httpSettingsApi(
      (_url, init) => {
        bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
        return Promise.resolve(json(200, { ok: true, result: { endedSessions: 0 } }));
      },
      () => 'surface_csrf=tok',
    );
    await api.changePassword('old', 'new-password-1');
    await api.changePassword('old', 'new-password-1', true);
    expect(bodies).toEqual([
      { input: { currentPassword: 'old', newPassword: 'new-password-1' } },
      { input: { currentPassword: 'old', newPassword: 'new-password-1', revokeApiKeys: true } },
    ]);
  });
});

describe('Settings → Workspace → API', () => {
  it('is an Admin page in the Workspace nav, and not in a Member’s', () => {
    expect(SETTINGS.api).toMatchObject({
      admin: true,
      nav: '/settings/workspace/api',
      group: 'Workspace',
    });
    expect(settingsNav(true)).toContain(SETTINGS.api);
    expect(settingsNav(false)).not.toContain(SETTINGS.api);
    expect(settingsNav(undefined)).not.toContain(SETTINGS.api);
  });

  it('turns Members creating keys on or off, one change at a time, and shows a refusal', async () => {
    const set = vi.fn((enabled: boolean) =>
      Promise.resolve({
        ok: true as const,
        result: { ...SETTINGS_ON, memberKeysEnabled: enabled },
      }),
    );
    const flow = new ApiSettingsFlow(fakeApi({ setMemberKeysEnabled: set }), () => undefined);
    await flow.load();
    expect(flow.view).toMatchObject({ loading: false, memberKeysEnabled: true });
    const first = flow.setMemberKeysEnabled(false);
    const second = flow.setMemberKeysEnabled(false);
    await Promise.all([first, second]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(flow.view).toMatchObject({ memberKeysEnabled: false, saving: false });

    const refused = new ApiSettingsFlow(
      fakeApi({
        setMemberKeysEnabled: () =>
          Promise.resolve({ ok: false, code: 'FORBIDDEN', message: 'Only Admins can do this.' }),
      }),
      () => undefined,
    );
    await refused.load();
    await refused.setMemberKeysEnabled(false);
    expect(refused.view).toMatchObject({
      memberKeysEnabled: true,
      error: 'Only Admins can do this.',
    });
  });
});

describe('"Create API key…" in the command menu', () => {
  it('asks for the dialog and opens Settings → Security', () => {
    const requests = new InviteRequests();
    const navigate = vi.fn();
    openApiKeyDialog({ navigate } as unknown as CommandContext, requests);
    expect(navigate).toHaveBeenCalledWith(SECURITY_PATH);
    expect(requests.take()).toBe(true);
  });

  it('is registered for apiKey.create', () => {
    expect(Object.keys(SECURITY_COMMANDS)).toEqual(['apiKey.create']);
    expect(OPERATION_COMMANDS['apiKey.create']).toBe(SECURITY_COMMANDS['apiKey.create']);
  });
});

async function render(page: () => ReactNode): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory({ initialEntries: ['/settings/account/security'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  return renderToString(
    <ApiKeysApiContext value={fakeApi()}>
      <RouterProvider router={router} />
    </ApiKeysApiContext>,
  )
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"');
}

describe('the key list', () => {
  const flow = { revoke: () => Promise.resolve(), load: () => Promise.resolve() };
  const loaded = (keys: ApiKey[], extra: Partial<KeysView<ApiKey>> = {}): KeysView<ApiKey> => ({
    ...keysLoading<ApiKey>(),
    loading: false,
    keys,
    ...extra,
  });
  const list = (view: KeysView<ApiKey>, online = true) =>
    render(() => (
      <KeyList
        view={view}
        flow={flow}
        teamKeys={new Map()}
        now={NOW}
        online={online}
        title="API keys"
      />
    ));

  it('lists each key with its prefix, and a Revoke that names the key', async () => {
    const html = await list(
      loaded([key(), key({ id: 'k2', name: 'CI', lastUsedAt: NOW.toISOString() })]),
    );
    expect(html).toContain('Deploy script');
    expect(html).toContain('sfc_AbCd…');
    expect(html).toContain('Never used');
    expect(html).toContain('Used just now');
    expect(html).toContain('aria-label="Revoke the API key Deploy script"');
    expect(html).toContain('aria-label="Revoke the API key CI"');
  });

  it('says there are no keys, and how to make one', async () => {
    expect(await list(loaded([]))).toContain(
      'No API keys. Create one to use Surface from scripts and AI clients.',
    );
  });

  it('shows skeleton rows while loading and "Try again" after a failed load', async () => {
    expect(await list(keysLoading<ApiKey>())).toContain('aria-busy="true"');
    const failed = await list(loaded([], { error: 'Couldn’t reach Surface.' }));
    expect(failed).toContain('Couldn’t reach Surface.');
    expect(failed).toContain('Try again');
  });

  it('says "Available when online" offline', async () => {
    expect(await list(loaded([key()]), false)).toContain(OFFLINE_TEXT);
  });

  it('never has the secret of a key it lists', async () => {
    const html = await list(loaded([key()]));
    expect(html).not.toContain('sfc_xxxx');
    expect(html).not.toMatch(/sfc_[A-Za-z0-9_-]{43}/);
  });
});

describe('the dialog’s screens', () => {
  const team = { id: 't-1', key: 'ENG', name: 'Engineering' };
  const fields = (form: KeyForm, isAdmin: boolean, view = KEY_FORM) =>
    render(() => (
      <KeyFormFields
        view={view}
        form={form}
        setForm={() => undefined}
        isAdmin={isAdmin}
        teams={[team]}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />
    ));

  it('offers Admin to Admins only, and the destructive switch only when a permission allows it', async () => {
    const member = await fields(withAccess(EMPTY_KEY_FORM, 'selected'), false);
    expect(member).not.toContain('>Admin<');
    expect(member).toContain('Create comments');
    expect(member).toContain('Delete issues, comments, labels and more.');
    expect(member).toMatch(/<button[^>]*role="switch"[^>]*disabled/);
    expect(await fields(EMPTY_KEY_FORM, true)).toContain('>Admin<');
    expect(await fields(withAccess(EMPTY_KEY_FORM, 'full'), false)).not.toMatch(
      /<button[^>]*role="switch"[^>]*disabled/,
    );
  });

  it('lists the teams only when "Only selected teams" is chosen, and puts errors under their fields', async () => {
    expect(await fields(EMPTY_KEY_FORM, false)).not.toContain('ENG · Engineering');
    const html = await fields({ ...EMPTY_KEY_FORM, teamAccess: 'selected' }, false, {
      ...KEY_FORM,
      errors: { teams: 'Choose at least one team, or all teams.', name: 'Name it.' },
    });
    expect(html).toContain('ENG · Engineering');
    expect(html).toContain('Choose at least one team, or all teams.');
    expect(html).toContain('Name it.');
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="current-password"');
  });

  it('shows the key in a read-only field named "API key", announces "Key created" without the key, and focuses Copy', async () => {
    const html = await render(() => (
      <ShownKey
        view={{ phase: 'shown', key: key(), secret: SECRET, copied: false }}
        flow={{ markCopied: () => undefined }}
        asking={false}
        onRequestClose={() => undefined}
        onKeep={() => undefined}
        onClose={() => undefined}
      />
    ));
    expect(html).toContain('API key');
    expect(html).toMatch(/readOnly/);
    expect(html).toContain("Copy this key now. You won't be able to see it again.");
    const status = /<p role="status">Key created<\/p>/.exec(html);
    expect(status).not.toBeNull();
    // The secret is in the field's value and nowhere else on the page.
    expect(html.split(SECRET)).toHaveLength(2);
  });

  it('asks "Close without copying the key?" instead of showing the key again', async () => {
    const html = await render(() => (
      <ShownKey
        view={{ phase: 'shown', key: key(), secret: SECRET, copied: false }}
        flow={{ markCopied: () => undefined }}
        asking
        onRequestClose={() => undefined}
        onKeep={() => undefined}
        onClose={() => undefined}
      />
    ));
    expect(html).toContain('Close without copying the key?');
    expect(html).not.toContain(SECRET);
  });
});

describe('a request for the dialog (AC-12, the UI half)', () => {
  const base = { requested: true, settled: true, canCreate: true, online: true };

  it('opens when Members may create keys', () => {
    expect(keyDialogState(base)).toEqual({ open: true, drop: false });
  });

  it('waits for the setting to load, then opens or drops', () => {
    expect(keyDialogState({ ...base, settled: false })).toEqual({ open: false, drop: false });
    expect(keyDialogState({ ...base, canCreate: false })).toEqual({ open: false, drop: true });
  });

  it('drops a request made offline, and does nothing without one', () => {
    expect(keyDialogState({ ...base, online: false })).toEqual({ open: false, drop: true });
    expect(keyDialogState({ ...base, requested: false, canCreate: false })).toEqual({
      open: false,
      drop: false,
    });
  });
});
