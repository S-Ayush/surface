/**
 * @vitest-environment jsdom
 */
// PLAN-021 S13, SPEC-021 §3.2 item 4: the Due date menu lists "No due date" first, through the real
// menu on the real team page, with the mouse and the keyboard. Choosing it adds an `exists: false`
// chip; editing the chip shows it as chosen; changing it to a date and back leaves nothing of the
// other choice behind; only Due date has it. Without the option in `DatePage` every test here fails
// at the first lookup of "No due date". (Not run yet: tests are paused until the end of M2.)
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { installDomShims } from './issue-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';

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

function setValue(input: HTMLInputElement, text: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const setter: unknown = descriptor === undefined ? undefined : Reflect.get(descriptor, 'set');
  if (typeof setter !== 'function') throw new Error('no value setter');
  Reflect.apply(setter, input, [text]);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** A local calendar day `n` days from today, as `YYYY-MM-DD` (the page reads the device clock). */
function day(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const dialogInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input');
const options = () => [
  ...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="option"]'),
];
const optionLabels = () => options().map((o) => o.textContent);
const chipEls = () => [
  ...document.querySelectorAll<HTMLElement>(
    '[role="toolbar"][aria-label="Filters"] [role="group"]',
  ),
];

type How = 'mouse' | 'keyboard';

const key = (name: string) => {
  dialogInput()?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
};

/** Picks the option with this text: a click, or the arrows from the highlight, then Enter. */
async function pick(label: string, how: How): Promise<void> {
  const list = options();
  const index = list.findIndex((o) => o.textContent === label);
  if (index < 0) throw new Error(`no option "${label}" in: ${optionLabels().join(' | ')}`);
  if (how === 'mouse') {
    await inAct(() => list[index]?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    return;
  }
  // The highlight starts on the chosen option, else the first: walk to the target and press Enter.
  const at = Math.max(
    0,
    list.findIndex(
      (o) =>
        o.getAttribute('data-highlighted') === 'true' || o.getAttribute('aria-selected') === 'true',
    ),
  );
  for (let step = at; step !== index; step += index > at ? 1 : -1) {
    await inAct(() => {
      key(index > at ? 'ArrowDown' : 'ArrowUp');
    });
  }
  await inAct(() => {
    key('Enter');
  });
}

/** Opens the filter menu and goes to a property's page by typing its name. */
async function openProperty(name: string, how: How): Promise<void> {
  await inAct(() => mounted?.commands().invoke('filter:open'));
  const search = dialogInput();
  if (search === null) throw new Error('the filter menu did not open');
  await inAct(() => {
    setValue(search, name.toLowerCase());
  });
  await pick(name, how);
}

/** Opens the menu of the chip at `index` (a click, or focus plus the command Enter runs). */
async function editChip(index: number, how: How): Promise<void> {
  const values = chipEls()[index]?.querySelector<HTMLElement>(
    'button[aria-label$="change values"]',
  );
  if (values === null || values === undefined) throw new Error('no values button');
  if (how === 'mouse') {
    await inAct(() => values.click());
  } else {
    await inAct(() => values.focus());
    await inAct(() => mounted?.commands().invoke('filter-bar:open'));
  }
}

const selectedLabels = () =>
  options()
    .filter((o) => o.getAttribute('aria-selected') === 'true')
    .map((o) => o.textContent);

const page = () => mounted?.host.textContent ?? '';

async function mountIssues(): Promise<void> {
  const app = new IssueApp([
    issue({ title: 'zz-late', dueDate: day(-5) }),
    issue({ title: 'zz-future', dueDate: day(5) }),
    issue({ title: 'zz-none', dueDate: null }),
  ]);
  mounted = await mountLists(app, '/team/ENG/issues');
}

describe.each<How>(['mouse', 'keyboard'])('"No due date" in the Due date menu (%s)', (how) => {
  it('is the first option of Due date, before the dated choices', async () => {
    await mountIssues();
    await openProperty('Due date', how);
    expect(optionLabels()).toEqual([
      'No due date',
      'Overdue',
      'Today or earlier',
      'After today',
      'Before 1 week from now',
      'After 1 week ago',
      'Custom date…',
    ]);
  });

  it('is not offered for Created date, Updated date or the other time fields', async () => {
    await mountIssues();
    await openProperty('Created date', how);
    expect(optionLabels()).not.toContain('No due date');
    expect(optionLabels()[0]).toBe('After 1 day ago');
  });

  it('adds an "exists: false" chip that shows only issues without a due date', async () => {
    await mountIssues();
    await openProperty('Due date', how);
    await pick('No due date', how);
    expect(chipEls()).toHaveLength(1);
    expect(chipEls()[0]?.getAttribute('aria-label')).toBe('Due date is No due date');
    expect(page()).toContain('zz-none');
    expect(page()).not.toContain('zz-late');
    expect(page()).not.toContain('zz-future');
  });

  it('shows "No due date" as the chosen option when the chip is edited', async () => {
    await mountIssues();
    await openProperty('Due date', how);
    await pick('No due date', how);
    await editChip(0, how);
    expect(selectedLabels()).toEqual(['No due date']);
  });

  it('changes to a date and back, leaving nothing of the other choice behind', async () => {
    await mountIssues();
    await openProperty('Due date', how);
    await pick('No due date', how);

    // To Overdue: a date chip with its own operator and day; no "No due date" flag is kept.
    await editChip(0, how);
    await pick('Overdue', how);
    expect(chipEls()).toHaveLength(1);
    expect(chipEls()[0]?.getAttribute('aria-label')).toBe('Due date is overdue');
    expect(page()).toContain('zz-late');
    expect(page()).not.toContain('zz-none');
    expect(page()).not.toContain('zz-future');
    await editChip(0, how);
    expect(selectedLabels()).toEqual(['Overdue']);

    // And back to "No due date": a values chip with the flag and no date.
    await pick('No due date', how);
    expect(chipEls()).toHaveLength(1);
    expect(chipEls()[0]?.getAttribute('aria-label')).toBe('Due date is No due date');
    expect(page()).toContain('zz-none');
    expect(page()).not.toContain('zz-late');
    expect(page()).not.toContain('zz-future');
  });

  it('keeps "is not" when an "is not No due date" chip picks it again', async () => {
    await mountIssues();
    await openProperty('Due date', how);
    await pick('No due date', how);
    const operator = chipEls()[0]?.querySelector<HTMLElement>(
      'button[aria-label$="change operator"]',
    );
    await inAct(() => operator?.click());
    expect(chipEls()[0]?.getAttribute('aria-label')).toBe('Due date is not No due date');
    expect(page()).toContain('zz-late');
    expect(page()).not.toContain('zz-none');
    await editChip(0, how);
    await pick('No due date', how);
    expect(chipEls()[0]?.getAttribute('aria-label')).toBe('Due date is not No due date');
  });
});
