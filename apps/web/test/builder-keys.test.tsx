/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.11 item 7 and §7.4 (PLAN-021 S15): the builder is a tree, its rows move with the
// arrows, Space switches a group's logic and Delete removes a row.
import type { Chip } from '@surface/domain';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { activeBuilder } from '../src/features/filters/active-builder.js';
import { FilterBuilder } from '../src/features/filters/FilterBuilder.js';
import type { MenuContext } from '../src/features/filters/filter-menu-model.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx: MenuContext = {
  lookups: { me: null, teams: [], statuses: [], labels: [], users: [] },
  teamIds: [],
};
const chips: readonly Chip[] = [
  { kind: 'title', value: 'one' },
  { kind: 'title', value: 'two' },
];

it('is a tree whose rows the keyboard walks and edits', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <FilterBuilder
        chips={chips}
        ctx={ctx}
        onApply={() => undefined}
        onCancel={() => undefined}
      />,
    );
  });
  const items = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const press = (key: string) => {
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  };

  expect(host.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Advanced filter');
  expect(items().map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '2']);
  expect(items()[0]?.getAttribute('aria-label')).toBe('All of, 2 conditions');
  expect(items()[2]?.getAttribute('aria-posinset')).toBe('2');

  act(() => {
    items()[0]?.focus();
  });
  press('ArrowDown');
  expect(document.activeElement).toBe(items()[1]);
  press('ArrowRight');
  expect(items()[1]?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(items()[1]);
  press('ArrowLeft');
  expect(document.activeElement).toBe(items()[1]);
  press('Delete');
  expect(items()).toHaveLength(2);

  act(() => {
    items()[0]?.focus();
  });
  press(' ');
  expect(items()[0]?.getAttribute('aria-label')).toBe('Any of, 1 condition');

  // Mod+K's commands act on the group of the row that last had focus.
  expect(activeBuilder()?.other).toBe('All of');
  act(() => {
    activeBuilder()?.addGroup?.();
  });
  expect(items().at(-1)?.getAttribute('aria-label')).toBe('All of, 0 conditions');
  act(() => {
    items().at(-1)?.focus();
  });
  act(() => {
    activeBuilder()?.switchLogic();
  });
  expect(items().at(-1)?.getAttribute('aria-label')).toBe('Any of, 0 conditions');
  act(() => {
    activeBuilder()?.addCondition?.();
  });
  expect(items().at(-2)?.getAttribute('aria-label')).toBe('Any of, 1 condition');
  // The command menu returns focus outside; the new row takes it after that (§3.11 item 7).
  await act(() => new Promise<void>((done) => setTimeout(done, 0)));
  expect(document.activeElement).toBe(items().at(-1));

  act(() => {
    root.unmount();
  });
  host.remove();
  expect(activeBuilder()).toBeNull();
});

it('keeps focus on a row that stays when one is removed', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const three: readonly Chip[] = [
    { kind: 'title', value: 'one' },
    { kind: 'title', value: 'two' },
    { kind: 'title', value: 'three' },
  ];
  act(() => {
    root.render(
      <FilterBuilder
        chips={three}
        ctx={ctx}
        onApply={() => undefined}
        onCancel={() => undefined}
      />,
    );
  });
  const items = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const label = () => document.activeElement?.getAttribute('aria-label');
  const press = async (key: string) => {
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await Promise.resolve();
    });
  };
  const focus = (at: number) => {
    act(() => {
      items()[at]?.focus();
    });
  };
  // Past the builder's own opening focus.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  focus(2);
  const after = items()[3]?.getAttribute('aria-label');
  await press('Delete');
  expect(label()).toBe(after);

  // A nested group: focus goes past its own rows, to the row before it.
  act(() => {
    activeBuilder()?.addGroup?.();
  });
  act(() => {
    items().at(-1)?.focus();
  });
  act(() => {
    activeBuilder()?.addCondition?.();
  });
  const before = items()[2]?.getAttribute('aria-label');
  focus(3);
  expect(label()).toContain('All of');
  await press('Delete');
  expect(items()).toHaveLength(3);
  expect(label()).toBe(before);

  // The root can't be removed, so Delete there moves nowhere.
  focus(0);
  await press('Delete');
  expect(document.activeElement).toBe(items()[0]);
  expect(items()).toHaveLength(3);

  // The row's own button, pressed with the pointer or Enter.
  await act(async () => {
    items()[2]?.querySelector<HTMLElement>('[aria-label^="Remove filter "]')?.click();
    await Promise.resolve();
  });
  expect(label()).toBe(items()[1]?.getAttribute('aria-label'));
  act(() => {
    root.unmount();
  });
  host.remove();
});
