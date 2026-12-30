// @vitest-environment jsdom
// SPEC-033 §7, E-6: the project description keeps unsaved text when the page is left or a save
// fails, saves after 2 s without typing, and saves when the page is hidden or closed.
import type * as Ui from '@surface/ui';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectOverview } from '../src/features/planning/ProjectOverview.js';
import { docOfText } from './comment-editor-fake.js';

const toasts = vi.hoisted(() => [] as { message: string; action?: { label: string } }[]);
const app = vi.hoisted((): { store: object } => ({ store: {} }));

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));
vi.mock('../src/app/context.js', () => ({ useApp: () => app }));
vi.mock('@surface/ui', async (original) => ({
  ...(await original<typeof Ui>()),
  toast: (options: string | { message: string }) => {
    toasts.push(typeof options === 'string' ? { message: options } : options);
  },
}));

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const ID = '0192f0c1-7e5a-7b3c-9d4e-0000000000f1';
const AT = '2026-12-01T00:00:00.000Z';

/** The server: one overview with its version, reachable or not. */
const server = {
  text: 'Old text',
  version: 1,
  offline: false,
  saves: [] as { text: string; keepalive: boolean }[],
};

function detail() {
  return {
    id: ID,
    name: 'Launch',
    icon: null,
    color: 'gray',
    summary: '',
    status: 'backlog',
    priority: 0,
    leadId: null,
    leadTeamId: ID,
    startDate: null,
    targetDate: null,
    completedAt: null,
    canceledAt: null,
    archivedAt: null,
    deletedAt: null,
    createdAt: AT,
    updatedAt: AT,
    teams: [],
    members: [],
    milestones: [],
    overview: { markdown: server.text, json: docOfText(server.text) },
    version: server.version,
  };
}

function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (server.offline) return Promise.reject(new TypeError('offline'));
  if (url.endsWith('project.updateOverview')) {
    const { input } = JSON.parse(typeof init?.body === 'string' ? init.body : '') as {
      input: { baseVersion: number; overview: ReturnType<typeof docOfText> };
    };
    if (input.baseVersion !== server.version) {
      const error = { code: 'CONFLICT', message: 'Someone else changed this overview.' };
      return Promise.resolve(new Response(JSON.stringify({ ok: false, error }), { status: 409 }));
    }
    server.text = input.overview.content?.[0]?.content?.[0]?.text ?? '';
    server.version += 1;
    server.saves.push({ text: server.text, keepalive: init?.keepalive === true });
  }
  return Promise.resolve(new Response(JSON.stringify({ ok: true, result: detail() })));
}

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}
async function open(): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<ProjectOverview projectId={ID} projectName="Launch" />));
  await settle();
}
async function leave(): Promise<void> {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  await settle();
}
const editor = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Project description"]');
function type(text: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      editor(),
      text,
    );
    editor()?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const copyToasts = () => toasts.filter((t) => t.action?.label === 'Copy text');

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(server, { text: 'Old text', version: 1, offline: false, saves: [] });
  toasts.length = 0;
  app.store = {};
  vi.stubGlobal('fetch', fakeFetch);
});
afterEach(async () => {
  if (root !== null) await leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the project description keeps what was typed', () => {
  it('keeps it when the save fails after the page was left, and offers to copy it', async () => {
    await open();
    type('My new plan');
    server.offline = true;
    await leave();
    expect(copyToasts()).toHaveLength(1);
    toasts.length = 0;
    await open();
    expect(editor()?.value).toBe('My new plan');
    expect(copyToasts()).toHaveLength(1);
  });

  it('keeps it when the save conflicts after the page was left', async () => {
    await open();
    type('My new plan');
    Object.assign(server, { text: 'Theirs', version: 2 });
    await leave();
    expect(copyToasts()).toHaveLength(1);
    await open();
    expect(editor()?.value).toBe('My new plan');
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(server.text).toBe('Theirs');
  });

  it('saves after 2 s without typing', async () => {
    await open();
    type('Idle text');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(server.saves).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(server.saves.map((s) => s.text)).toEqual(['Idle text']);
  });

  it.each(['pagehide', 'visibilitychange'])('saves on %s, past the page’s end', async (event) => {
    await open();
    type('Closing');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      (event === 'pagehide' ? window : document).dispatchEvent(new Event(event));
    });
    await settle();
    expect(server.saves).toEqual([{ text: 'Closing', keepalive: true }]);
  });
});
