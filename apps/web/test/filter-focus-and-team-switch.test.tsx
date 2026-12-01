/**
 * @vitest-environment jsdom
 */
// PLAN-021 S13 review fixes, on the real team list page and the real overlay code:
// (1) removing the last value of a chip through its menu puts focus on the next chip, else the
//     previous one, else the Filter button, never on <main> (the overlay layer's fallback when its
//     return target is gone, `layer.tsx` `usableTarget`);
// (2) another team starts with an empty bar, and the old team's filter never shows on the new list.
// (Not run yet: tests are paused until the end of M2.)
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { installDomShims } from './issue-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import { DES, DES_TODO } from './issue-list-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();
Element.prototype.scrollIntoView = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
afterEach(async () => {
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

/** Lets the overlay's close (a mutation observer, then microtasks) and the bar's focus pass settle. */
async function settle(): Promise<void> {
  await inAct(() => undefined);
  await inAct(() => undefined);
}

function setValue(input: HTMLInputElement, text: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const setter: unknown = descriptor === undefined ? undefined : Reflect.get(descriptor, 'set');
  if (typeof setter !== 'function') throw new Error('no value setter');
  Reflect.apply(setter, input, [text]);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const dialogInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input');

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

const chipEls = () => [
  ...document.querySelectorAll<HTMLElement>(
    '[role="toolbar"][aria-label="Filters"] [role="group"]',
  ),
];

/** Opens the chip's values menu, unchecks its one value and closes with Escape (applies nothing left). */
async function removeLastValue(index: number): Promise<void> {
  const chip = chipEls()[index];
  const values = chip?.querySelector<HTMLElement>('button[aria-label$="change values"]');
  if (values === null || values === undefined)
    throw new Error(`no values button on chip ${String(index)}`);
  await inAct(() => values.click());
  const checked = document.querySelector('[role="dialog"] [role="option"][aria-selected="true"]');
  if (checked === null) throw new Error('the chip’s value is not checked in its menu');
  await inAct(() => {
    checked.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const search = dialogInput();
  if (search === null) throw new Error('the values menu closed too early');
  await inAct(() => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
}

const focusedChip = () =>
  document.activeElement?.closest('[data-chip-index]')?.getAttribute('data-chip-index');

async function mountWithThreeChips(): Promise<void> {
  const app = new IssueApp([
    issue({ priority: 2 }),
    issue({ priority: 3 }),
    issue({ priority: 1 }),
  ]);
  mounted = await mountLists(app, '/team/ENG/issues');
  await addQuick('high', 'Priority is High');
  await addQuick('urgent', 'Priority is Urgent');
  await addQuick('medium', 'Priority is Medium');
  expect(chipEls()).toHaveLength(3);
}

describe('focus after the last value of a chip is removed through its menu', () => {
  it('moves to the next chip when the first chip goes', async () => {
    await mountWithThreeChips();
    await removeLastValue(0);
    expect(chipEls()).toHaveLength(2);
    expect(focusedChip()).toBe('0');
    expect(document.activeElement?.tagName).not.toBe('MAIN');
  });

  it('moves to the next chip when a middle chip goes', async () => {
    await mountWithThreeChips();
    await removeLastValue(1);
    expect(chipEls()).toHaveLength(2);
    expect(focusedChip()).toBe('1');
  });

  it('moves to the previous chip when the last chip goes', async () => {
    await mountWithThreeChips();
    await removeLastValue(2);
    expect(chipEls()).toHaveLength(2);
    expect(focusedChip()).toBe('1');
  });

  it('moves to the Filter button when the only chip goes', async () => {
    const app = new IssueApp([issue({ priority: 2 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addQuick('high', 'Priority is High');
    await removeLastValue(0);
    expect(chipEls()).toHaveLength(0);
    expect(document.activeElement?.textContent).toBe('Filter');
  });

  it('leaves focus alone when the user clicked somewhere else while the menu was open', async () => {
    await mountWithThreeChips();
    const other = document.createElement('button');
    other.textContent = 'elsewhere';
    mounted?.host.append(other);
    await inAct(() => other.focus());
    // A removal that did not come from the keyboard or a menu close: focus is on a real element.
    expect(document.activeElement).toBe(other);
    await inAct(() => mounted?.commands().invoke('filter:remove-all'));
    // "Remove all" asks for the Filter button, but only from focus that is adrift or in the bar.
    expect(document.activeElement).toBe(other);
  });
});

describe('another team never shows the old team’s filter', () => {
  it('starts the new team with no chips and its whole list, at every commit', async () => {
    const app = new IssueApp([
      issue({ priority: 2 }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
    ]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addQuick('high', 'Priority is High');
    expect(chipEls()).toHaveLength(1);

    const seen: boolean[] = [];
    const host = mounted.host;
    const observer = new MutationObserver(() => {
      seen.push(host.querySelector('[role="toolbar"]') !== null);
    });
    observer.observe(host, { childList: true, subtree: true });
    await mounted.navigate('/team/DES/issues');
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
    mounted = await mountLists(app, '/team/ENG/issues');
    await addQuick('high', 'Priority is High');
    await inAct(() => {
      app.setIssues([issue({ priority: 2 }), issue({ priority: 0 }), issue({ priority: 2 })]);
    });
    expect(chipEls()).toHaveLength(1);
    expect(mounted.host.textContent).toContain('2 issues');
  });

  it('never applies the old team’s filter to the new team’s rows (DES has no High issue)', async () => {
    const app = new IssueApp([
      issue({ priority: 2 }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
    ]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addQuick('high', 'Priority is High');
    await mounted.navigate('/team/DES/issues');
    await settle();
    expect(mounted.host.textContent).toContain('1 issue');
    expect(mounted.host.textContent).not.toContain('No issues match these filters.');
  });
});
