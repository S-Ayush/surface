/**
 * @vitest-environment jsdom
 */
// An answer belongs to one query (SPEC-023 §3.1): what was found for the last one is never shown or
// run under the next, and "No results found" waits for the answer.
import type { SyncStore } from '@surface/sync-client';
import { OverlayProvider } from '@surface/ui';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandMenu } from '../src/command-menu/CommandMenu.js';
import { Frecency } from '../src/command-menu/frecency.js';
import { GLOBAL_TARGET, type CommandContext } from '../src/command-menu/model.js';
import { setCurrentSearch } from '../src/search/current.js';
import type { SearchService } from '../src/search/service.js';
import { EMPTY_RESULT, type SearchResult } from '../src/search/types.js';
import { installDomShims, setValue } from './issue-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();
Element.prototype.scrollIntoView = () => undefined;

function fakeService() {
  const asked = new Map<string, (result: SearchResult) => void>();
  const service = {
    version: 0,
    incomplete: false,
    unavailable: false,
    subscribe: () => () => undefined,
    query: (text: string) =>
      new Promise<SearchResult>((resolve) => {
        asked.set(text, resolve);
      }),
  } as unknown as SearchService;
  return { service: service as SearchService & { unavailable: boolean }, asked };
}

const pool = {
  all: () => [],
  findBy: () => [],
  get: (model: { name: string }, id: string) =>
    ({
      Issue: {
        id,
        teamId: 't',
        statusId: 's',
        number: 1,
        title: 'Login',
        priority: 0,
        assigneeId: null,
        deletedAt: null,
        updatedAt: '2026-12-01',
        $archived: false,
      },
      Team: { id: 't', key: 'ENG', $archived: false },
      WorkflowStatus: { category: 'started', color: 'blue' },
    })[model.name],
} as unknown as SyncStore['pool'];

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  setCurrentSearch(null);
  document.body.innerHTML = '';
});

function mount(service: SearchService) {
  const navigate = vi.fn();
  const ctx: CommandContext = {
    route: '/',
    target: GLOBAL_TARGET,
    actor: null,
    store: { pool } as unknown as SyncStore,
    navigate,
    teams: () => [],
  };
  setCurrentSearch(service);
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => {
    root?.render(
      <OverlayProvider>
        <CommandMenu
          open
          onClose={() => undefined}
          sources={[]}
          context={() => ctx}
          target={GLOBAL_TARGET}
          frecency={new Frecency({ storage: null, userId: null })}
        />
      </OverlayProvider>,
    );
  });
  return navigate;
}

describe('the command menu while an answer is on its way', () => {
  it('never shows or runs the last query’s result, nor says there is none yet', async () => {
    const { service, asked } = fakeService();
    const navigate = mount(service);
    const input = document.querySelector('input')!;
    const text = () => document.body.textContent ?? '';
    await act(async () => setValue(input, 'log'));
    expect(text()).not.toContain('No results found');
    await act(async () => {
      asked.get('log')?.({
        ...EMPTY_RESULT,
        matches: { ...EMPTY_RESULT.matches, issue: [{ id: 'i1', ranges: [] }] },
      });
      await Promise.resolve();
    });
    expect(text()).toContain('Quick results for “log”');
    await act(async () => setValue(input, 'logx'));
    expect(text()).not.toContain('Quick results');
    expect(text()).not.toContain('No results found');
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(navigate).not.toHaveBeenCalledWith(expect.stringContaining('/issue/'));
  });
});

describe('the command menu when search can’t start', () => {
  it('says so instead of claiming nothing was found', async () => {
    const { service } = fakeService();
    service.unavailable = true;
    mount(service);
    await act(async () => setValue(document.querySelector('input')!, 'log'));
    expect(document.body.textContent).toContain('Search is unavailable');
    expect(document.body.textContent).not.toContain('No results found');
  });
});
