/**
 * @vitest-environment jsdom
 */
// PLAN-021 S13, E22 and SPEC-021 §7.2: on the real team list page, a filter that matches nothing
// shows "No issues match these filters." with "Remove all filters"; the same chip twice is allowed;
// the Filter command opens the menu at the Filter button; both removal actions empty the bar and
// bring the list back. (Not run yet: tests are paused until the end of M2.)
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

/** Opens the menu with the Filter command and picks the quick filter "Priority is High". */
async function addPriorityHigh(m: Mounted): Promise<void> {
  await inAct(() => m.commands().invoke('filter:open'));
  const search = document.querySelector<HTMLInputElement>('[role="dialog"] input');
  if (search === null) throw new Error('the filter menu did not open');
  await inAct(() => {
    setValue(search, 'high');
  });
  const option = [...document.querySelectorAll('[role="dialog"] [role="option"]')].find(
    (o) => o.textContent === 'Priority is High',
  );
  if (option === undefined) throw new Error('no quick filter for "high"');
  await inAct(() => {
    option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

const chips = (m: Mounted) =>
  m.host.querySelectorAll('[role="toolbar"][aria-label="Filters"] [role="group"]');

describe('the filter bar on a team list', () => {
  it('has no bar and no change to the list while there are no chips', async () => {
    const app = new IssueApp([issue({ priority: 0 }), issue({ priority: 0 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    expect(mounted.host.querySelector('[role="toolbar"]')).toBeNull();
    expect(mounted.host.textContent).toContain('2 issues');
    expect(mounted.commands().isAvailable('filter:remove-all')).toBe(false);
    expect(mounted.commands().isAvailable('filter:open')).toBe(true);
  });

  it('shows the empty state with "Remove all filters" when nothing matches', async () => {
    const app = new IssueApp([issue({ priority: 0 }), issue({ priority: 3 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addPriorityHigh(mounted);
    expect(chips(mounted)).toHaveLength(1);
    expect(mounted.host.textContent).toContain('No issues match these filters.');
    const button = [...mounted.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Remove all filters',
    );
    expect(button).toBeDefined();
    await inAct(() => button?.click());
    expect(mounted.host.querySelector('[role="toolbar"]')).toBeNull();
    expect(mounted.host.textContent).toContain('2 issues');
    expect(mounted.host.textContent).not.toContain('No issues match these filters.');
  });

  it('allows the same chip twice, as an AND of two identical conditions (E22)', async () => {
    const app = new IssueApp([issue({ priority: 2 }), issue({ priority: 3 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addPriorityHigh(mounted);
    await addPriorityHigh(mounted);
    expect(chips(mounted)).toHaveLength(2);
    expect([...chips(mounted)].map((chip) => chip.getAttribute('aria-label'))).toEqual([
      'Priority is High',
      'Priority is High',
    ]);
    expect(mounted.host.textContent).toContain('1 issue');
  });

  it('the command "Remove all filters" empties the bar and brings the list back', async () => {
    const app = new IssueApp([issue({ priority: 0 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addPriorityHigh(mounted);
    expect(mounted.commands().isAvailable('filter:remove-all')).toBe(true);
    await inAct(() => mounted?.commands().invoke('filter:remove-all'));
    expect(mounted.host.querySelector('[role="toolbar"]')).toBeNull();
    expect(mounted.host.textContent).toContain('1 issue');
  });

  it('the bar’s Clear removes every chip on a list without a saved filter', async () => {
    const app = new IssueApp([issue({ priority: 0 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addPriorityHigh(mounted);
    const clear = [...mounted.host.querySelectorAll('[role="toolbar"] button')].find(
      (b) => b.textContent === 'Clear',
    );
    await inAct(() => (clear as HTMLElement | undefined)?.click());
    expect(mounted.host.querySelector('[role="toolbar"]')).toBeNull();
  });

  it('removing the only chip puts focus on the Filter button, not <body>', async () => {
    const app = new IssueApp([issue({ priority: 2 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addPriorityHigh(mounted);
    const remove = mounted.host.querySelector<HTMLElement>(
      'button[aria-label="Remove filter Priority is High"]',
    );
    await act(async () => {
      remove?.focus();
      remove?.click();
      await Promise.resolve();
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe('Filter');
  });
});
