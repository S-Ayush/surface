/**
 * @vitest-environment jsdom
 */
// PLAN-061 S6, AC-20 (unit part): Settings → Workspace → API with its MCP section, mounted for
// real. The states of SPEC-061 §7: loading, on, off, off in the server's configuration, a refused
// change, and the addresses with Copy. Still to do: the axe check (Storybook runs it for
// `packages/ui` only) and a keyboard test in a real browser (jsdom doesn't turn Space on a button
// into a click).
import { OverlayProvider } from '@surface/ui';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../src/app/AppModel.js';
import { AppContext } from '../src/app/context.js';
import {
  ApiSettingsFlow,
  claudeCodeExample,
  mcpAddresses,
} from '../src/features/api-settings/api-settings.js';
import { ApiSettingsScreen } from '../src/features/api-settings/ApiSettingsScreen.js';
import {
  ApiKeysApiContext,
  type ApiKeysApi,
  type ApiSettings,
} from '../src/features/security/api-keys-api.js';

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ON: ApiSettings = { memberKeysEnabled: true, mcpEnabled: true, mcpAvailable: true };
const app = { isAdmin: () => true, store: null } as unknown as AppModel;

function fakeApi(settings: ApiSettings, over: Partial<ApiKeysApi> = {}): ApiKeysApi {
  return {
    list: () => Promise.resolve({ ok: true, result: { keys: [], more: false } }),
    workspaceKeys: () => Promise.resolve({ ok: true, result: { keys: [], more: false } }),
    create: () => Promise.reject(new Error('unused')),
    revoke: () => Promise.reject(new Error('unused')),
    settings: () => Promise.resolve({ ok: true, result: settings }),
    setMemberKeysEnabled: (enabled) =>
      Promise.resolve({ ok: true, result: { ...settings, memberKeysEnabled: enabled } }),
    setMcpEnabled: (enabled) =>
      Promise.resolve({ ok: true, result: { ...settings, mcpEnabled: enabled } }),
    ...over,
  };
}

let mounted: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => mounted?.unmount());
  host?.remove();
  mounted = undefined;
  host = undefined;
  vi.unstubAllGlobals();
});

async function mount(api: ApiKeysApi) {
  host = document.createElement('div');
  document.body.append(host);
  mounted = createRoot(host);
  await act(async () => {
    mounted?.render(
      <AppContext value={app}>
        <ApiKeysApiContext value={api}>
          <OverlayProvider>
            <ApiSettingsScreen params={{}} />
          </OverlayProvider>
        </ApiKeysApiContext>
      </AppContext>,
    );
    await Promise.resolve();
  });
  // Let the loads settle.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const mcpSwitch = () => document.querySelector<HTMLElement>('#mcp-enabled');
const buttonNamed = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name);
const click = async (element: Element | undefined | null) => {
  if (element === undefined || element === null) throw new Error('nothing to click');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();
  });
};

describe('mcpAddresses and the Claude Code example', () => {
  it('builds both addresses from the origin, with no key in the example', () => {
    expect(mcpAddresses('https://surface.example.com/')).toEqual({
      full: 'https://surface.example.com/mcp',
      readOnly: 'https://surface.example.com/mcp/readonly',
    });
    const example = claudeCodeExample('https://surface.example.com/mcp');
    expect(example).toContain(
      'claude mcp add --transport http surface https://surface.example.com/mcp',
    );
    expect(example).toContain('Bearer $SURFACE_API_KEY');
  });
});

describe('ApiSettingsFlow and the MCP switch', () => {
  it('loads the MCP fields and sends only mcpEnabled when it is switched', async () => {
    const set = vi.fn((enabled: boolean) =>
      Promise.resolve({ ok: true as const, result: { ...ON, mcpEnabled: enabled } }),
    );
    const flow = new ApiSettingsFlow(fakeApi(ON, { setMcpEnabled: set }), () => undefined);
    await flow.load();
    expect(flow.view).toMatchObject({ mcpEnabled: true, mcpAvailable: true });
    await Promise.all([flow.setMcpEnabled(false), flow.setMcpEnabled(false)]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(flow.view).toMatchObject({ mcpEnabled: false, memberKeysEnabled: true, saving: false });
  });

  it('does nothing while MCP is off in the server’s configuration', async () => {
    const set = vi.fn();
    const flow = new ApiSettingsFlow(
      fakeApi({ ...ON, mcpAvailable: false }, { setMcpEnabled: set }),
      () => undefined,
    );
    await flow.load();
    const before = flow.view;
    await flow.setMcpEnabled(false);
    expect(set).not.toHaveBeenCalled();
    expect(flow.view).toBe(before);
  });

  it('does nothing when the switch is already in that position', async () => {
    const set = vi.fn();
    const flow = new ApiSettingsFlow(fakeApi(ON, { setMcpEnabled: set }), () => undefined);
    await flow.load();
    await flow.setMcpEnabled(true);
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps the old value and shows the refusal', async () => {
    const flow = new ApiSettingsFlow(
      fakeApi(ON, {
        setMcpEnabled: () =>
          Promise.resolve({ ok: false, code: 'FORBIDDEN', message: 'Only Admins can do this.' }),
      }),
      () => undefined,
    );
    await flow.load();
    await flow.setMcpEnabled(false);
    expect(flow.view).toMatchObject({ mcpEnabled: true, error: 'Only Admins can do this.' });
  });
});

describe('Settings → Workspace → API, mounted', () => {
  it('shows the MCP switch on, both addresses and the example', async () => {
    await mount(fakeApi(ON));
    expect(mcpSwitch()?.getAttribute('aria-checked')).toBe('true');
    expect(mcpSwitch()?.hasAttribute('disabled')).toBe(false);
    const text = document.body.textContent ?? '';
    expect(text).toContain(`${window.location.origin}/mcp`);
    expect(text).toContain(`${window.location.origin}/mcp/readonly`);
    expect(text).toContain('Read-only address');
    expect(text).toContain('claude mcp add --transport http surface');
    expect(text).toContain('$SURFACE_API_KEY');
  });

  it('turns MCP off from the switch and shows it off', async () => {
    const set = vi.fn((enabled: boolean) =>
      Promise.resolve({ ok: true as const, result: { ...ON, mcpEnabled: enabled } }),
    );
    await mount(fakeApi(ON, { setMcpEnabled: set }));
    await click(mcpSwitch());
    expect(set).toHaveBeenCalledWith(false);
    expect(mcpSwitch()?.getAttribute('aria-checked')).toBe('false');
  });

  it('names the switch for screen readers and disables it until the setting is read', async () => {
    let answer: (value: Awaited<ReturnType<ApiKeysApi['settings']>>) => void = () => undefined;
    const pending = new Promise<Awaited<ReturnType<ApiKeysApi['settings']>>>((resolve) => {
      answer = resolve;
    });
    await mount(fakeApi(ON, { settings: () => pending }));
    expect(mcpSwitch()?.getAttribute('aria-label')).toBe('MCP');
    expect(mcpSwitch()?.hasAttribute('disabled')).toBe(true);
    expect(mcpSwitch()?.getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).not.toContain('claude mcp add');
    await act(async () => {
      answer({ ok: true, result: ON });
      await pending;
    });
    expect(mcpSwitch()?.hasAttribute('disabled')).toBe(false);
  });

  it('shows a refused change once, above the groups, and keeps the switch as it was', async () => {
    await mount(
      fakeApi(ON, {
        setMcpEnabled: () =>
          Promise.resolve({ ok: false, code: 'FORBIDDEN', message: 'Only Admins can do this.' }),
      }),
    );
    await click(mcpSwitch());
    const alerts = [...document.querySelectorAll('[role="alert"]')];
    expect(alerts.map((a) => a.textContent)).toEqual(['Only Admins can do this.']);
    expect(mcpSwitch()?.getAttribute('aria-checked')).toBe('true');
    const firstGroup = document.querySelector('section');
    expect(alerts[0]?.compareDocumentPosition(firstGroup as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('disables the switch and says why when the server’s configuration turns MCP off', async () => {
    await mount(fakeApi({ ...ON, mcpAvailable: false }));
    expect(mcpSwitch()?.hasAttribute('disabled')).toBe(true);
    const text = document.body.textContent ?? '';
    expect(text).toContain('MCP is turned off in this server’s configuration.');
    expect(text).not.toContain('claude mcp add');
  });

  it('copies an address and says so', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await mount(fakeApi(ON));
    await click(buttonNamed('Copy read-only address'));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/mcp/readonly`);
    expect(buttonNamed('Copy read-only address')?.textContent).toBe('Copy');
    expect(
      buttonNamed('Copy read-only address')?.parentElement?.querySelector('[role="status"]')
        ?.textContent,
    ).toBe('Copied');
  });

  it('says when copying failed', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    await mount(fakeApi(ON));
    await click(buttonNamed('Copy address'));
    expect(document.body.textContent).toContain('Copy failed. Select the address and copy it.');
    expect(buttonNamed('Copy address')?.textContent).toBe('Copy');
  });
});
