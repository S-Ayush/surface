/**
 * @vitest-environment jsdom
 */
// SPEC-032 §7, SPEC-030 §3: the cycle list and cycle page on screen, the graph's days in the
// team's zone, and what a list says when its sub-issues are hidden.
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressPanel } from '../src/features/planning/ProgressPanel.js';
import { ENG, ENG_TODO } from './issue-list-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

const amount = (count: number, points: number) => ({ count, points });
const totals = (count: number, done: number) => ({
  scope: amount(count, count * 2),
  started: amount(0, 0),
  completed: amount(done, done * 2),
});

/** What `cycle.progress` answers, and how often it was asked. */
let asked: string[] = [];
beforeEach(() => {
  asked = [];
  vi.stubGlobal('fetch', (_url: string, init: { body: string }) => {
    const { input } = JSON.parse(init.body) as { input: { cycle: string } };
    asked.push(input.cycle);
    return Promise.resolve(
      new Response(
        JSON.stringify({ ok: true, result: { totals: totals(4, 1), series: [], frozen: false } }),
      ),
    );
  });
});

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  localStorage.clear();
});

const cycle = (number: number, state: string, startsAt: string, endsAt: string) => ({
  id: `0192f0c1-7e5a-7b3c-9d4e-00000000c00${String(number)}`,
  teamId: ENG,
  number,
  name: null,
  state,
  startsAt,
  endsAt,
});
const CURRENT = cycle(2, 'active', '2026-12-27T18:30:00.000Z', '2027-01-10T18:30:00.000Z');
const PAST = cycle(1, 'completed', '2026-12-13T18:30:00.000Z', '2026-12-27T18:30:00.000Z');

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (el) => el.getAttribute('aria-label') === name || el.textContent === name,
  );

async function click(element: Element | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();
  });
}

describe('the burn-up graph’s days', () => {
  it('are the team’s, one row a day, ending on the cycle’s last day', () => {
    const before = process.env['TZ'];
    process.env['TZ'] = 'America/New_York';
    try {
      const at = (iso: string) => ({ at: iso, totals: totals(2, 0) });
      const range = { startsAt: '2026-12-27T18:30:00.000Z', endsAt: '2026-12-29T18:30:00.000Z' };
      const host = document.createElement('div');
      host.innerHTML = renderToString(
        <ProgressPanel
          range={range}
          timeZone="Asia/Kolkata"
          state={{
            kind: 'ready',
            progress: {
              totals: totals(2, 0),
              series: [
                at(range.startsAt),
                at('2026-12-28T18:30:00.000Z'),
                at('2026-12-29T18:30:00.000Z'),
              ],
            },
          }}
        />,
      );
      const days = [...host.querySelectorAll('figure table tbody th')].map((el) => el.textContent);
      expect(days).toEqual(['Start', 'Dec 28', 'Dec 29']);
      const axis = [...host.querySelectorAll('svg text')].map((el) => el.textContent);
      expect(axis).toContain('Dec 28');
      expect(axis).not.toContain('Dec 27');
      expect(host.querySelector('figcaption')?.textContent).toBe('Points');
    } finally {
      process.env['TZ'] = before;
    }
  });
});

describe('contrast of lines that carry meaning (design-system §2.3)', () => {
  it('draws the scope line, its swatch and the empty ring with a 3:1 token', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const panel = read('../src/features/planning/ProgressPanel.module.css');
    const row = read('../../../packages/ui/src/components/IssueRow/IssueRow.module.css');
    expect(panel).not.toContain('--border-strong');
    expect(/\.ringTrack \{[^}]*--border-control/.test(row)).toBe(true);
  });
});

describe('the cycle page', () => {
  const app = () => {
    const value = new IssueApp([issue({ number: 1, statusId: ENG_TODO, cycleId: CURRENT.id })]);
    value.cycles.push(CURRENT, PAST);
    return value;
  };

  it('offers the display properties on a wide screen, without a layout choice', async () => {
    mounted = await mountLists(app(), '/team/ENG/cycles/2');
    await click(button('Display'));
    expect(button('Show Labels')).toBeDefined();
    expect(document.querySelector('[aria-label="Layout"]')).toBeNull();
    expect(document.querySelector('[role="dialog"] select')).toBeNull();
  });

  it('offers no editing to someone outside the team', async () => {
    const value = app();
    Object.defineProperty(value, 'memberOf', { value: [] });
    mounted = await mountLists(value, '/team/ENG/cycles/2');
    await settle();
    const heading = mounted.host.querySelector('h2');
    expect(heading?.textContent).toContain('Cycle 2');
    expect(heading?.querySelector('button')).toBeNull();
  });

  it('says sub-issues are hidden and shows them on request', async () => {
    const parent = issue({ number: 1, statusId: ENG_TODO });
    // A variable, not a literal in the list: `ListIssue` has no `parentId`.
    const child = {
      ...issue({ number: 2, statusId: ENG_TODO, cycleId: CURRENT.id }),
      parentId: parent.id,
    };
    const value = new IssueApp([parent, child]);
    value.cycles.push(CURRENT);
    value.displayChoices.push({
      target: 'team',
      teamId: ENG,
      tab: 'all',
      display: { ...DEFAULT_VIEW_STATE, showSubIssues: false },
    });
    // The team page reads the stored display; the cycle page's own is switched off by hand.
    mounted = await mountLists(value, '/team/ENG/cycles/2');
    await click(button('Display'));
    await click(document.querySelector('[role="switch"][aria-checked="true"]') ?? undefined);
    expect(mounted.host.textContent).toContain('Sub-issues are hidden');
    await click(button('Show sub-issues'));
    expect(mounted.host.textContent).toContain('ENG-2');
  });
});

describe('the cycle list', () => {
  it('names the unit of its percentage, and waits to load a past cycle until it is seen', async () => {
    const seen: (() => void)[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          seen.push(() => {
            callback([{ isIntersecting: true }]);
          });
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const value = new IssueApp([]);
    value.cycles.push(CURRENT, PAST);
    mounted = await mountLists(value, '/team/ENG/cycles');
    await settle();
    expect(mounted.host.textContent).toContain('25% of 8 points');
    expect(asked).toEqual([CURRENT.id]);
    act(() => {
      for (const show of seen) show();
    });
    await settle();
    expect(asked).toContain(PAST.id);
  });
});
