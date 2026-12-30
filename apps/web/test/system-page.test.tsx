// Settings → Workspace → System (SPEC-072 §7; PLAN-072 S4): the state words, what each backup
// state says, "Copy details", the dot in the settings navigation and the two commands.
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { OPEN_SYSTEM_STATUS, sendTestEmail, SYSTEM_PATH } from '../src/features/system/commands.js';
import {
  ago,
  backupState,
  backupsNeedAttention,
  copyDetails,
  emailState,
  howToFix,
  LOAD_FAILED,
  scheduleTimes,
} from '../src/features/system/status.js';
import { systemStore } from '../src/features/system/store.js';
import {
  SystemApiContext,
  type SystemApi,
  type SystemStatus,
} from '../src/features/system/system-api.js';
import { SystemScreen } from '../src/features/system/SystemScreen.js';
import { SettingsSidebar } from '../src/shell/SettingsSidebar.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { admin, context, member } from './command-fixtures.js';

const NOW = Date.parse('2026-12-30T12:00:00Z');
type Backup = NonNullable<SystemStatus['backup']>;

const success = {
  at: '2026-12-30T02:00:00.000Z',
  kind: 'auto' as const,
  fileName: 'surface-auto-20261230T020000Z-v1.2.0.tar',
  bytes: 3 * 1024 * 1024,
  skipped: 0,
};
const backup = (over: Partial<Backup> = {}): Backup => ({
  schedule: ['02:00'],
  retention: 14,
  overdue: false,
  lastSuccess: success,
  lastFailure: null,
  running: false,
  ...over,
});
const newer = { at: '2026-12-30T03:00:00.000Z', errorCode: 'NO_SPACE' };
const older = { at: '2026-12-29T03:00:00.000Z', errorCode: 'NO_SPACE' };

const status = (over: Partial<SystemStatus> = {}): SystemStatus => ({
  version: '1.2.0',
  commit: 'abc1234',
  schema: '0028_wakeful_backup',
  startedAt: '2026-12-30T07:00:00.000Z',
  database: { ok: true, version: '17.2', bytes: 12_000_000 },
  email: {
    configured: true,
    host: 'mail.internal.example',
    port: 587,
    from: 'surface@example.com',
    lastSuccessAt: null,
    lastFailureAt: null,
    lastErrorCode: null,
  },
  backup: backup(),
  storage: { uploadsBytes: 0, uploadsCount: 0, backupsBytes: 0, freeBytes: 5 * 1024 ** 3 },
  ...over,
});

describe('the backup states', () => {
  it.each([
    ['ok', backup(), false],
    ['never', backup({ lastSuccess: null }), false],
    ['off', backup({ schedule: null }), false],
    ['running', backup({ running: true }), false],
    ['failed', backup({ running: true, lastFailure: newer }), true],
    ['overdue', backup({ running: true, overdue: true }), true],
    ['failed', backup({ lastFailure: newer }), true],
    ['ok', backup({ lastFailure: older }), false],
    ['failed', backup({ lastSuccess: null, lastFailure: newer }), true],
    ['overdue', backup({ overdue: true }), true],
    ['incomplete', backup({ lastSuccess: { ...success, skipped: 2 } }), true],
  ] as const)('is %s, with the dot %s', (state, value, dot) => {
    expect(backupState(value)).toBe(state);
    expect(backupsNeedAttention(value)).toBe(dot);
  });

  it('says how to fix each failure', () => {
    expect(howToFix('NO_SPACE')).toContain('Free up space');
    expect(howToFix('NO_SPACE')).toContain('surface doctor');
    expect(howToFix('SOMETHING_NEW')).toContain('server log');
  });
});

describe('the other parts', () => {
  it('has email off without SMTP, and a problem when the last one failed', () => {
    const email = status().email;
    expect(emailState(email).level).toBe('ok');
    expect(emailState(email && { ...email, configured: false }).level).toBe('off');
    expect(emailState(email && { ...email, lastFailureAt: '2026-12-30T01:00:00.000Z' }).level).toBe(
      'problem',
    );
    expect(emailState(null).level).toBe('problem');
  });

  it('copies versions and states, never a host or an address', () => {
    const copied = copyDetails(status());
    expect(copied).toContain('Surface 1.2.0 (abc1234)');
    expect(copied).toContain('PostgreSQL 17.2');
    expect(copied).toContain('Backups: OK (ok)');
    expect(copied).not.toMatch(/mail\.internal|@|surface-auto/);
  });

  it('shows times as passed, and the schedule in UTC and local time', () => {
    expect(ago('2026-12-30T09:00:00Z', NOW)).toBe('3 hours ago');
    expect(ago('2026-12-30T12:00:00Z', NOW)).toBe('just now');
    expect(scheduleTimes(['02:00'], NOW, 'Asia/Kolkata')).toBe('02:00 UTC (07:30 your time)');
  });
});

const api = (answer: SystemStatus | 'fail'): SystemApi => ({
  get: () =>
    Promise.resolve(
      answer === 'fail'
        ? { ok: false, code: 'UNREACHABLE', message: 'offline' }
        : { ok: true, result: answer },
    ),
  sendTestEmail: () => Promise.resolve({ ok: true, result: { queued: true } }),
});

class FakeApp extends AppModel {
  constructor() {
    const unused = () => Promise.reject(new Error('unused'));
    super(new AuthState({ capabilities: unused, session: unused, login: unused, logout: unused }));
  }
  override isAdmin = () => true;
}

async function render(node: () => ReactNode, system: SystemApi): Promise<string> {
  const rootRoute = createRootRoute({ component: node });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/settings'] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  await systemStore(system).load();
  return renderToString(
    <AppContext value={new FakeApp()}>
      <ShellContext value={new ShellStore(null)}>
        <SystemApiContext value={system}>
          <RouterProvider router={router} />
        </SystemApiContext>
      </ShellContext>
    </AppContext>,
  );
}

const screen = () => <SystemScreen params={{}} />;
const sidebar = () => <SettingsSidebar width={240} autoFocus={false} />;

describe('the page', () => {
  it('shows the five sections, each with a state in words', async () => {
    const html = await render(screen, api(status()));
    for (const title of ['Surface', 'Database', 'Email', 'Backups', 'Storage']) {
      expect(html).toContain(`aria-label="${title}"`);
    }
    expect(html.match(/data-level="ok"/g)).toHaveLength(5);
    expect(html).toContain('Backups are stored on this server. Copy them to another machine.');
  });

  it('shows the rest when a part couldn’t be read', async () => {
    const html = await render(screen, api(status({ backup: null })));
    expect(html).toContain('Couldn&#x27;t read the backups.');
    expect(html).toContain('PostgreSQL');
  });

  it('says so when nothing could be loaded', async () => {
    const html = await render(screen, api('fail'));
    expect(html).toContain(LOAD_FAILED.replace("'", '&#x27;'));
    expect(html).toContain('Try again');
  });
});

describe('the settings navigation', () => {
  it('marks System only while backups need attention', async () => {
    const DOT = 'aria-label="Backups need attention"';
    expect(await render(sidebar, api(status()))).not.toContain(DOT);
    expect(await render(sidebar, api(status({ backup: backup({ overdue: true }) })))).toContain(
      DOT,
    );
  });
});

describe('the commands', () => {
  it('offers "Open system status" to Admins only', () => {
    const navigate = vi.fn();
    expect(OPEN_SYSTEM_STATUS.when?.(context({ actor: admin, navigate }))).toBe(true);
    expect(OPEN_SYSTEM_STATUS.when?.(context({ actor: member, navigate }))).toBe(false);
  });

  it('opens the page to send the test email, so the answer is seen', () => {
    const navigate = vi.fn();
    const request = vi.fn();
    sendTestEmail(context({ actor: admin, navigate }), { request });
    expect(request).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(SYSTEM_PATH);
  });
});
