// @vitest-environment jsdom
// SPEC-022 §3.2, §4.3: the "Show all" list names issues, so it closes with the undo stack: after
// a resync, and when the store goes (sign-out). Each bulk change has its own progress toast.
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext } from '../src/app/context.js';
import {
  sendBulk,
  UPDATING_AFTER_MS,
  type SendingStore,
} from '../src/features/issues/bulk-send.js';
import { skippedList } from '../src/features/issues/bulk-skipped.js';
import { undoController } from '../src/features/undo/runtime.js';
import { UndoHost } from '../src/features/undo/UndoHost.js';
import { FakeApp, installDomShims } from './issue-fixtures.js';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => Promise.resolve() }));
vi.mock('../src/shortcuts/ShortcutProvider.js', () => ({ useCommand: () => undefined }));

const LIST = { message: 'Updated 1 issue', rows: [{ name: 'ENG-1', reason: 'Not found.' }] };

afterEach(() => {
  skippedList.show(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the list of skipped issues', () => {
  it('closes on a resync', () => {
    skippedList.show(LIST);
    undoController.recorder.reset?.();
    expect(skippedList.snapshot()).toBeUndefined();
  });

  it('closes when the store goes, on sign-out', async () => {
    installDomShims();
    const app = new FakeApp({ issues: [] });
    Object.assign(app.store as object, { setActionRecorder: () => undefined });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <AppContext value={app}>
          <UndoHost />
        </AppContext>,
      );
      await Promise.resolve();
    });
    await act(async () => {
      skippedList.show(LIST);
      await Promise.resolve();
    });
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(skippedList.snapshot()).toBeUndefined();
  });
});

describe('the progress toast', () => {
  it('has one id per bulk change, so one answer leaves the other toast up', () => {
    vi.useFakeTimers();
    const shown = vi.spyOn(overlayManager, 'toast');
    const store: SendingStore = {
      connection: 'online',
      dispatch: () => new Promise(() => undefined),
    };
    sendBulk(store, [{ issue: 'a', priority: 1 }]);
    sendBulk(store, [{ issue: 'b', priority: 1 }]);
    vi.advanceTimersByTime(UPDATING_AFTER_MS);
    const ids = shown.mock.calls.map(([options]) =>
      typeof options === 'string' ? options : options.id,
    );
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});
