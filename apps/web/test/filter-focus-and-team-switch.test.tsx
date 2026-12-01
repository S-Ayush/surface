/**
 * @vitest-environment jsdom
 */
// PLAN-021 S13 review fixes, on the real team list page and the real overlay code:
// (1) removing the last value of a chip through its menu puts focus on the next chip, else the
//     previous one, else the Filter button, never on <main>. Radix's FocusScope restores focus in
//     a `setTimeout(0)` after the chip's popover unmounts, and the overlay layer falls back to
//     <main> when its return target is gone (`layer.tsx` `usableTarget`); the chip's menu now says
//     it will not restore (`shouldRestoreFocus`). The tests run past that timer with a real
//     `<main tabindex="-1">` in the page, so the last-chip and only-chip cases fail without it;
// (2) the bar is one element that survives the list, "No issues match" and a live update;
// (3) another team starts with an empty bar, and the old team's filter never shows on its list;
//     `/team/eng` and `/team/ENG` are one team and keep the bar.
// (Not run yet: tests are paused until the end of M2.)
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDomShims } from './issue-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import { DES, DES_TODO } from './issue-list-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();
Element.prototype.scrollIntoView = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await mounted?.unmount();
  mounted = undefined;
  overlayManager.clear();
});

async function inAct(change: () => unknown): Promise<void> {
  await act(async () => {
    change();
    await Promise.resolve();
  });
}

/** Lets the overlay's close and the bar's focus pass settle (promises only). */
async function settle(): Promise<void> {
  await inAct(() => undefined);
  await inAct(() => undefined);
}

/** Runs every timer Radix's FocusScope set when the popover unmounted (`setTimeout(0)`). */
async function pastFocusTimers(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(100);
    await Promise.resolve();
  });
}

function setValue(input: HTMLInputElement, text: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const setter: unknown = descriptor === undefined ? undefined : Reflect.get(descriptor, 'set');
  if (typeof setter !== 'function') throw new Error('no value setter');
  Reflect.apply(setter, input, [text]);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const dialogInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input');
const toolbar = () => document.querySelector('[role="toolbar"][aria-label="Filters"]');
const chipEls = () => [...(toolbar()?.querySelectorAll<HTMLElement>('[role="group"]') ?? [])];
const main = () => document.querySelector('main');

async function mount(app: IssueApp, path = '/team/ENG/issues'): Promise<Mounted> {
  // A real <main tabindex="-1">, as the shell has: the overlay layer's fallback target.
  mounted = await mountLists(app, path, <main tabIndex={-1} />);
  return mounted;
}

async function addQuick(query: string, label: string): Promise<void> {
  await inAct(() => mounted?.commands().invoke('filter:open'));
  const search = dialogInput();
  if (search === null) throw new Error('the filter menu did not open');
  await inAct(() => {
    setValue(search, query);
  });
  const option = [...document.querySelectorAll('[role="dialog"] [role="option"]')].find(
    (o) => o.textContent === label,
  );
  if (option === undefined) throw new Error(`no quick filter "${label}"`);
  await inAct(() => {
    option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

type How = 'mouse' | 'keyboard';

/**
 * Opens the chip's values menu (a click, or the keyboard: focus the part and run the command Enter
 * runs), unchecks its one value and closes it (Escape, or Enter), then runs the focus timers.
 */
async function removeLastValue(index: number, how: How): Promise<void> {
  const values = chipEls()[index]?.querySelector<HTMLElement>(
    'button[aria-label$="change values"]',
  );
  if (values === null || values === undefined) {
    throw new Error(`no values button on chip ${String(index)}`);
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  if (how === 'mouse') {
    await inAct(() => values.click());
  } else {
    await inAct(() => values.focus());
    await inAct(() => mounted?.commands().invoke('filter-bar:open'));
  }
  const checked = document.querySelector('[role="dialog"] [role="option"][aria-selected="true"]');
  if (checked === null) throw new Error('the chip’s value is not checked in its menu');
  await inAct(() => {
    checked.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const search = dialogInput();
  if (search === null) throw new Error('the values menu closed too early');
  await inAct(() => {
    search.dispatchEvent(
      new KeyboardEvent('keydown', { key: how === 'mouse' ? 'Escape' : 'Enter', bubbles: true }),
    );
  });
  await settle();
  await pastFocusTimers();
}

const focusedChip = () =>
  document.activeElement?.closest('[data-chip-index]')?.getAttribute('data-chip-index');

async function mountWithThreeChips(): Promise<void> {
  const app = new IssueApp([
    issue({ priority: 2 }),
    issue({ priority: 3 }),
    issue({ priority: 1 }),
  ]);
  await mount(app);
  await addQuick('high', 'Priority is High');
  await addQuick('urgent', 'Priority is Urgent');
  await addQuick('medium', 'Priority is Medium');
  expect(chipEls()).toHaveLength(3);
}

describe.each<How>(['mouse', 'keyboard'])(
  'focus after the last value of a chip is removed through its menu (%s)',
  (how) => {
    it('moves to the next chip when the first chip goes', async () => {
      await mountWithThreeChips();
      await removeLastValue(0, how);
      expect(chipEls()).toHaveLength(2);
      expect(focusedChip()).toBe('0');
      expect(document.activeElement).not.toBe(main());
    });

    it('moves to the next chip when a middle chip goes', async () => {
      await mountWithThreeChips();
      await removeLastValue(1, how);
      expect(chipEls()).toHaveLength(2);
      expect(focusedChip()).toBe('1');
      expect(document.activeElement).not.toBe(main());
    });

    // Without `shouldRestoreFocus` the removed chip's popover unmounts with it, FocusScope's
    // timer fires `onCloseAutoFocus`, the old target is detached, and focus lands on <main>.
    it('moves to the previous chip when the last chip goes, and stays there', async () => {
      await mountWithThreeChips();
      await removeLastValue(2, how);
      expect(chipEls()).toHaveLength(2);
      expect(focusedChip()).toBe('1');
      expect(document.activeElement).not.toBe(main());
    });

    it('moves to the Filter button when the only chip goes, and stays there', async () => {
      const app = new IssueApp([issue({ priority: 2 })]);
      await mount(app);
      await addQuick('high', 'Priority is High');
      await removeLastValue(0, how);
      expect(chipEls()).toHaveLength(0);
      expect(document.activeElement?.textContent).toBe('Filter');
      expect(document.activeElement).not.toBe(main());
    });
  },
);

describe('focus the person chose is never taken', () => {
  it('stays on an element focused after the removal, even when the timers run later', async () => {
    await mountWithThreeChips();
    const other = document.createElement('button');
    other.textContent = 'elsewhere';
    mounted?.host.append(other);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const values = chipEls()[2]?.querySelector<HTMLElement>('button[aria-label$="change values"]');
    await inAct(() => values?.click());
    const checked = document.querySelector('[role="dialog"] [role="option"][aria-selected="true"]');
    await inAct(() => {
      checked?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await inAct(() => {
      dialogInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    await inAct(() => other.focus());
    await pastFocusTimers();
    expect(document.activeElement).toBe(other);
  });

  it('leaves focus on another element when "Remove all filters" runs from elsewhere', async () => {
    await mountWithThreeChips();
    const other = document.createElement('button');
    mounted?.host.append(other);
    await inAct(() => other.focus());
    await inAct(() => mounted?.commands().invoke('filter:remove-all'));
    expect(document.activeElement).toBe(other);
  });
});

describe('"Remove all filters" from the keyboard', () => {
  it('moves focus from a removed chip part to the Filter button, not <main>', async () => {
    await mountWithThreeChips();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const part = chipEls()[1]?.querySelector<HTMLElement>('[data-filter-part]');
    await inAct(() => part?.focus());
    // The command menu's dialog has already given focus back to this part when the command runs
    // (`CommandMenu` runs it on close), so invoking it with focus here is the same moment.
    await inAct(() => mounted?.commands().invoke('filter:remove-all'));
    await pastFocusTimers();
    expect(toolbar()).toBeNull();
    expect(document.activeElement?.textContent).toBe('Filter');
    expect(document.activeElement).not.toBe(main());
  });
});

describe('the bar stays one element while the page below it changes', () => {
  it('keeps the toolbar, its open menu and its focus when a live update empties the list', async () => {
    const app = new IssueApp([issue({ priority: 2 }), issue({ priority: 0 })]);
    await mount(app);
    await addQuick('high', 'Priority is High');
    const before = toolbar();
    expect(before).not.toBeNull();
    // Open the chip's menu and put the caret in its search field.
    const values = chipEls()[0]?.querySelector<HTMLElement>('button[aria-label$="change values"]');
    await inAct(() => values?.click());
    const search = dialogInput();
    expect(search).not.toBeNull();
    await inAct(() => search?.focus());
    // Someone else's change: no issue matches any more ("No issues match these filters.").
    await inAct(() => {
      app.setIssues([issue({ priority: 0 })]);
    });
    expect(mounted?.host.textContent).toContain('No issues match these filters.');
    expect(toolbar()).toBe(before);
    expect(dialogInput()).toBe(search);
    expect(document.activeElement).toBe(search);
    // And back to a list.
    await inAct(() => {
      app.setIssues([issue({ priority: 2 })]);
    });
    expect(mounted?.host.textContent).not.toContain('No issues match these filters.');
    expect(toolbar()).toBe(before);
    expect(dialogInput()).toBe(search);
    expect(document.activeElement).toBe(search);
  });

  it('shows the archived count under "No issues match", where M1’s empty page shows it', async () => {
    const app = new IssueApp([issue({ priority: 0 })]);
    app.api.archivedCount = 3;
    await mount(app);
    await addQuick('high', 'Priority is High');
    expect(mounted?.host.textContent).toContain('No issues match these filters.');
    expect(mounted?.host.textContent).toContain('3 archived issues');
  });

  it('has no bar and no archived-count change on the M1 empty page', async () => {
    const app = new IssueApp([]);
    app.api.archivedCount = 2;
    await mount(app);
    expect(toolbar()).toBeNull();
    expect(mounted?.host.textContent).toContain('No issues in ENG yet');
    expect(mounted?.host.textContent).toContain('2 archived issues');
  });
});

describe('another team never shows the old team’s filter', () => {
  it('starts the new team with no chips and its whole list, at every commit', async () => {
    const app = new IssueApp([
      issue({ priority: 2 }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
    ]);
    await mount(app);
    await addQuick('high', 'Priority is High');
    expect(chipEls()).toHaveLength(1);

    const seen: boolean[] = [];
    const host = mounted?.host;
    if (host === undefined) throw new Error('not mounted');
    const observer = new MutationObserver(() => {
      seen.push(host.querySelector('[role="toolbar"]') !== null);
    });
    observer.observe(host, { childList: true, subtree: true });
    await mounted?.navigate('/team/DES/issues');
    await settle();
    observer.disconnect();

    expect(host.querySelector('[role="toolbar"]')).toBeNull();
    expect(host.textContent).toContain('2 issues');
    // No commit after the move showed the old team's chip bar, not even one.
    expect(seen).not.toContain(true);
    expect(host.textContent).not.toContain('No issues match these filters.');
  });

  it('keeps the chips while the same team re-renders', async () => {
    const app = new IssueApp([issue({ priority: 2 }), issue({ priority: 0 })]);
    await mount(app);
    await addQuick('high', 'Priority is High');
    await inAct(() => {
      app.setIssues([issue({ priority: 2 }), issue({ priority: 0 }), issue({ priority: 2 })]);
    });
    expect(chipEls()).toHaveLength(1);
    expect(mounted?.host.textContent).toContain('2 issues');
  });

  it('keeps the bar between /team/ENG and /team/eng, which are one team', async () => {
    const app = new IssueApp([issue({ priority: 2 }), issue({ priority: 0 })]);
    await mount(app, '/team/ENG/issues');
    await addQuick('high', 'Priority is High');
    const before = toolbar();
    await mounted?.navigate('/team/eng/issues');
    await settle();
    expect(chipEls()).toHaveLength(1);
    expect(toolbar()).toBe(before);
    await mounted?.navigate('/team/ENG/issues');
    await settle();
    expect(chipEls()).toHaveLength(1);
  });

  it('never applies the old team’s filter to the new team’s rows (DES has no High issue)', async () => {
    const app = new IssueApp([
      issue({ priority: 2 }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
    ]);
    await mount(app);
    await addQuick('high', 'Priority is High');
    await mounted?.navigate('/team/DES/issues');
    await settle();
    expect(mounted?.host.textContent).toContain('1 issue');
    expect(mounted?.host.textContent).not.toContain('No issues match these filters.');
  });
});
