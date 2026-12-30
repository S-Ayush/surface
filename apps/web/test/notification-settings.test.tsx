// @vitest-environment jsdom
// SPEC-040 §7, AC-13 (PLAN-040 S8): Settings → Account → Notifications.
import { readNotificationSettings } from '@surface/domain';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppModel } from '../src/app/AppModel.js';
import { AuthState } from '../src/app/auth.js';
import { AppContext } from '../src/app/context.js';
import { NotificationsScreen } from '../src/features/notifications/NotificationsScreen.js';
import { saveNotificationSettings } from '../src/features/notifications/save.js';

function fakeApp(smtp: boolean, values: unknown) {
  const unused = () => Promise.reject(new Error('unused'));
  const auth = new AuthState({
    capabilities: unused,
    session: unused,
    login: unused,
    logout: unused,
  });
  Object.defineProperty(auth, 'snapshot', {
    get: () => ({ status: 'ready', capabilities: { setupComplete: true, smtp } }),
  });
  const app = new AppModel(auth);
  app.notificationSettings = () => readNotificationSettings(values);
  return app;
}

function render(smtp: boolean, values: unknown = {}) {
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <AppContext value={fakeApp(smtp, values)}>
      <NotificationsScreen params={{}} />
    </AppContext>,
  );
  const named = (name: string) => host.querySelector(`[aria-label="${name}"]`);
  return { host, named };
}

describe('notification settings', () => {
  it('has an Inbox and an Email switch for each kind, and the digest switch', () => {
    const { named } = render(true);
    for (const label of ['Assignments', 'Mentions', 'Comments', 'Status changes', 'Triage']) {
      expect(named(`${label} in the Inbox`)?.getAttribute('aria-checked')).toBe('true');
      expect(named(`${label} by email`)?.getAttribute('aria-checked')).toBe('true');
    }
    expect(named('Email digest')?.getAttribute('aria-checked')).toBe('true');
  });

  it('disables an email switch when that kind, or the digest, is off', () => {
    const quiet = render(true, { notifications: { inbox: { comments: false } } });
    expect(quiet.named('Comments by email')?.hasAttribute('disabled')).toBe(true);
    expect(quiet.named('Mentions by email')?.hasAttribute('disabled')).toBe(false);
    const off = render(true, { notifications: { email: { enabled: false } } });
    expect(off.named('Mentions by email')?.hasAttribute('disabled')).toBe(true);
    expect(off.named('Mentions in the Inbox')?.hasAttribute('disabled')).toBe(false);
  });

  it('says email isn’t set up, and offers no email switch, without SMTP', () => {
    const { host, named } = render(false);
    expect(host.textContent).toContain('Email isn’t set up on this server.');
    expect(named('Mentions by email')).toBeNull();
    expect(named('Email digest')).toBeNull();
    expect(named('Mentions in the Inbox')).not.toBeNull();
  });

  it('saves a switch with notification.updateSettings', () => {
    const dispatch = vi.fn(() => Promise.resolve({ ok: true }));
    saveNotificationSettings({ dispatch } as never, { email: { enabled: false } });
    expect(dispatch.mock.calls[0]).toEqual([
      expect.objectContaining({ name: 'notification.updateSettings' }),
      { email: { enabled: false } },
    ]);
  });
});
