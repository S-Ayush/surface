/**
 * @vitest-environment jsdom
 */
// Peek (SPEC-022 §3.8; AC-24 to AC-26): following the focused row, Space on a hovered row, focus
// return, and the card's states. Hold-to-peek is not built (PLAN-022, AC-24).
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeekHost } from '../src/features/issues/Peek.js';
import { ENG_TODO } from './issue-list-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
HTMLElement.prototype.scrollTo = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 2000 });

let mounted: Mounted | undefined;
/** What `document.elementFromPoint` answers: jsdom lays nothing out. */
let under: Element | null = null;
document.elementFromPoint = () => under;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  under = null;
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const row = (number: number, extra: object = {}) => ({
  ...issue({ number, statusId: ENG_TODO }),
  sortOrder: `a${String(number)}`,
  ...extra,
});

async function settle(run: () => void) {
  await act(async () => {
    run();
    await Promise.resolve();
  });
}
const command = (id: 'list:peek' | 'ui:escape') => settle(() => mounted?.commands().run(id));
const card = () => document.querySelector<HTMLElement>('aside[aria-label^="Peek:"]');
const rowOf = (identifier: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="treegrid"] [role="row"]')].find(
    (element) => element.textContent?.includes(identifier),
  );
  if (found === undefined) throw new Error(`No row ${identifier}`);
  return found;
};

async function list(issues: ReturnType<typeof row>[]) {
  const app = new IssueApp(issues);
  mounted = await mountLists(app, '/team/ENG/issues');
  return app;
}

describe('peek on a list', () => {
  it('shows the focused row, follows focus, and closes on Esc', async () => {
    await list([row(1), row(2)]);
    await settle(() => rowOf('ENG-1').focus());
    await command('list:peek');
    expect(card()?.getAttribute('aria-label')).toContain('ENG-1');
    // It takes no focus.
    expect(card()?.contains(document.activeElement)).toBe(false);
    await settle(() => rowOf('ENG-2').focus());
    expect(card()?.getAttribute('aria-label')).toContain('ENG-2');
    await command('ui:escape');
    expect(card()).toBeNull();
  });

  const rest = async (identifier: string) => {
    await settle(() => {
      rowOf(identifier).dispatchEvent(
        new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }),
      );
    });
  };
  const space = (type: 'keydown' | 'keyup', repeat = false) =>
    settle(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent(type, {
          key: ' ',
          code: 'Space',
          repeat,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  it('moves focus to the row under the pointer first', async () => {
    await list([row(1), row(2)]);
    await settle(() => rowOf('ENG-1').focus());
    await rest('ENG-2');
    under = rowOf('ENG-2');
    await command('list:peek');
    expect(card()?.getAttribute('aria-label')).toContain('ENG-2');
    expect(rowOf('ENG-2').contains(document.activeElement)).toBe(true);
  });

  it('asks what is under the pointer now, not what was when it last moved', async () => {
    await list([row(1), row(2)]);
    await settle(() => rowOf('ENG-1').focus());
    await rest('ENG-2');
    // The list scrolled: the focused row is under the resting pointer.
    under = rowOf('ENG-1');
    await command('list:peek');
    expect(card()?.getAttribute('aria-label')).toContain('ENG-1');
  });

  it.each([
    ['a tap keeps it open', 100, true],
    ['a hold shows it until release', 500, false],
  ])('on Space, %s', async (_name, held, open) => {
    await list([row(1)]);
    await settle(() => rowOf('ENG-1').focus());
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await space('keydown');
    expect(card()).not.toBeNull();
    now += held;
    await space('keydown', true);
    await space('keyup');
    expect(card() !== null).toBe(open);
  });

  it.each([
    [
      'another key during the hold makes it a toggle',
      () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })),
      true,
    ],
    ['the window losing focus ends the hold', () => window.dispatchEvent(new Event('blur')), false],
  ])('on Space, %s', async (_name, between, open) => {
    await list([row(1)]);
    await settle(() => rowOf('ENG-1').focus());
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await space('keydown');
    now += 500;
    await settle(between);
    if (open) await space('keyup');
    expect(card() !== null).toBe(open);
  });

  it('gives focus back to the row when its close button is used', async () => {
    await list([row(1)]);
    await settle(() => rowOf('ENG-1').focus());
    const before = document.activeElement;
    await command('list:peek');
    const close = card()?.querySelector<HTMLButtonElement>('[aria-label="Close peek"]');
    await settle(() => close?.focus());
    await settle(() => close?.click());
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it('shows a change to the peeked issue at once', async () => {
    const one = row(1);
    const app = await list([one]);
    await settle(() => rowOf('ENG-1').focus());
    await command('list:peek');
    expect(card()?.textContent).toContain('No priority');
    await settle(() => app.setIssues([{ ...one, priority: 1 }]));
    expect(card()?.textContent).toContain('Urgent');
  });

  it('opens the issue page instead below 768 px', async () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('max-width: 767'),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    const onOpenPage = vi.fn();
    const app = new IssueApp([row(1)]);
    mounted = await mountLists(
      app,
      '/issue/ENG-1/x',
      <PeekHost
        subject={{ issueId: 'any', identifier: 'ENG-1', title: 'One' }}
        onOpenPage={onOpenPage}
      />,
    );
    await command('list:peek');
    expect(onOpenPage).toHaveBeenCalledOnce();
    expect(card()).toBeNull();
    media.mockRestore();
  });
});

describe('the card’s states', () => {
  async function peek(app: IssueApp, issueId: string) {
    mounted = await mountLists(
      app,
      '/issue/ENG-1/x',
      <PeekHost subject={{ issueId, identifier: 'ENG-1', title: 'One' }} />,
    );
    await command('list:peek');
  }

  it.each([
    ['Archived', { archivedAt: '2026-12-01T00:00:00.000Z' }],
    ['Deleted', { deletedAt: '2026-12-01T00:00:00.000Z' }],
  ])('says %s', async (badge, extra) => {
    const one = row(1, extra);
    await peek(new IssueApp([one]), one.id);
    expect(card()?.textContent).toContain(badge);
  });

  it('reads a row this device does not hold from the server, loading first', async () => {
    const app = new IssueApp([]);
    const asked = vi.fn(() => new Promise<never>(() => undefined));
    app.content.peek = asked;
    await peek(app, 'not-held');
    expect(asked).toHaveBeenCalledWith('not-held');
    expect(card()?.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('says "Available when online" for such a row offline', async () => {
    const app = new IssueApp([]);
    app.content.peek = () => Promise.resolve({ state: 'offline' });
    await peek(app, 'not-held');
    expect(card()?.textContent).toContain('Available when online');
  });
});
