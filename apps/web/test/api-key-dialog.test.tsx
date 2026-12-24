/**
 * @vitest-environment jsdom
 */
// PLAN-060 S5, the dialog mounted for real (SPEC-060 §3.1; AC-18): one opening never carries into
// the next. A key that was closed uncopied is gone and doesn't make the next, empty form ask or
// refuse to close; Esc, Cancel and Done go through one guard; the password is dropped from the
// form once the key is shown.
import { OverlayProvider } from '@surface/ui';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppModel } from '../src/app/AppModel.js';
import { AppContext } from '../src/app/context.js';
import { ApiKeyDialog } from '../src/features/security/ApiKeyDialog.js';
import {
  ApiKeysApiContext,
  type ApiKey,
  type ApiKeysApi,
} from '../src/features/security/api-keys-api.js';

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SECRET = `sfc_${'q'.repeat(43)}`;
const key: ApiKey = {
  id: '01930000-0000-7000-8000-000000000a01',
  name: 'Deploy script',
  prefix: 'sfc_qqqq',
  permissions: ['read'],
  allowDestructive: false,
  teamAccess: 'all',
  teamIds: [],
  createdAt: '2026-12-23T12:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
};

const SETTINGS = { memberKeysEnabled: true, mcpEnabled: true, mcpAvailable: true };

const api: ApiKeysApi = {
  list: () => Promise.resolve({ ok: true, result: { keys: [], more: false } }),
  workspaceKeys: () => Promise.resolve({ ok: true, result: { keys: [], more: false } }),
  create: () => Promise.resolve({ ok: true, key, secret: SECRET }),
  revoke: () => Promise.resolve({ ok: true, result: key }),
  settings: () => Promise.resolve({ ok: true, result: SETTINGS }),
  setMemberKeysEnabled: (enabled) =>
    Promise.resolve({ ok: true, result: { ...SETTINGS, memberKeysEnabled: enabled } }),
  setMcpEnabled: (enabled) =>
    Promise.resolve({ ok: true, result: { ...SETTINGS, mcpEnabled: enabled } }),
};

// The dialog reads only `isAdmin()` and `store` from the app.
const app = { isAdmin: () => false, store: null } as unknown as AppModel;

let mounted: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => mounted?.unmount());
  host?.remove();
  mounted = undefined;
  host = undefined;
});

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="open" onClick={() => setOpen(true)}>
        open
      </button>
      <ApiKeyDialog open={open} onOpenChange={setOpen} onCreated={() => undefined} />
    </>
  );
}

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  mounted = createRoot(host);
  await act(async () => {
    mounted?.render(
      <AppContext value={app}>
        <ApiKeysApiContext value={api}>
          <OverlayProvider>
            <Page />
          </OverlayProvider>
        </ApiKeysApiContext>
      </AppContext>,
    );
    await Promise.resolve();
  });
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) =>
  [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === name);
const click = async (element: Element | undefined | null) => {
  if (element === undefined || element === null) throw new Error('nothing to click');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();
  });
};
async function type(label: string, value: string) {
  const input = [...(dialog()?.querySelectorAll('input') ?? [])].find(
    (i) => i.labels?.[0]?.textContent === label,
  );
  if (input === undefined) throw new Error(`no field ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}
const pressEsc = () =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await Promise.resolve();
  });

async function openAndCreate() {
  await click(document.querySelector('[data-testid="open"]'));
  await type('Name', 'Deploy script');
  await type('Current password', 'pw-123');
  await click(button('Create'));
}

describe('the New API key dialog, mounted', () => {
  it('shows the key once, never with the password still in the form', async () => {
    await mount();
    await openAndCreate();
    const field = [...(dialog()?.querySelectorAll('input') ?? [])].find(
      (i) => i.labels?.[0]?.textContent === 'API key',
    );
    expect(field?.value).toBe(SECRET);
    expect(field?.readOnly).toBe(true);
    expect(document.body.textContent).not.toContain('pw-123');
    expect(dialog()?.querySelectorAll('input[type="password"]')).toHaveLength(0);
  });

  it('asks before closing a key that was not copied, and Keep open keeps it', async () => {
    await mount();
    await openAndCreate();
    await click(button('Done'));
    expect(dialog()?.textContent).toContain('Close without copying the key?');
    expect(dialog()?.textContent).not.toContain(SECRET);
    await click(button('Keep open'));
    expect(dialog()?.querySelector('input[readonly]')).not.toBeNull();
  });

  it('opens an empty form next time, which closes at once: nothing of the uncopied key is left', async () => {
    await mount();
    await openAndCreate();
    await click(button('Done'));
    await click(button('Close'));
    expect(dialog()).toBeNull();
    await click(document.querySelector('[data-testid="open"]'));
    expect(dialog()?.textContent).toContain('Team access');
    expect(dialog()?.textContent).not.toContain('Close without copying the key?');
    expect(document.body.innerHTML).not.toContain(SECRET);
    await click(button('Cancel'));
    expect(dialog()).toBeNull();
    // And Esc, on a fresh opening.
    await click(document.querySelector('[data-testid="open"]'));
    await pressEsc();
    expect(dialog()).toBeNull();
  });

  it('shows the next key plainly, without the earlier question over it', async () => {
    await mount();
    await openAndCreate();
    await click(button('Done'));
    await click(button('Close'));
    await openAndCreate();
    expect(dialog()?.textContent).not.toContain('Close without copying the key?');
    expect(dialog()?.querySelector('input[readonly]')).not.toBeNull();
  });
});
