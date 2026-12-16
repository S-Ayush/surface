/**
 * @vitest-environment jsdom
 */
// PLAN-021 S13: after a switch to another team, no commit and no render pairs the new team with
// the old team's chips. A `MutationObserver` batches the changes of one task and sees only the
// final page, so this records the page's own filter hook instead: every render (what the page
// was asked to show) and every commit (a layout effect) writes down the team it is for and how
// many chips it holds. It catches the page without its `key={team.id}` (the first render for the
// new team would still hold the old team's chip: `[DES, 1]`) and a reset done by setting state
// during render (the first render would show `[DES, 1]` before the reset). It passes on the keyed
// page, where the new team's first render is `[DES, 0]`. (Not run yet: tests paused until M2 ends.)
import { overlayManager } from '@surface/ui';
import { act, useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as FilterStateModule from '../src/features/filters/filter-state.js';
import { installDomShims } from './issue-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import { DES, DES_TODO, ENG } from './issue-list-fixtures.js';

const seen = vi.hoisted(() => ({
  renders: [] as { team: string; chips: number }[],
  commits: [] as { team: string; chips: number }[],
}));

vi.mock('../src/features/filters/filter-state.js', async (importOriginal) => {
  const real = await importOriginal<typeof FilterStateModule>();
  return {
    ...real,
    useFilterBar: (options: Parameters<typeof real.useFilterBar>[0]) => {
      const bar = real.useFilterBar(options);
      const entry = { team: options.teamIds.join(','), chips: bar.chips.length };
      seen.renders.push(entry);
      useLayoutEffect(() => {
        seen.commits.push(entry);
      });
      return bar;
    },
  };
});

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

async function addHigh(): Promise<void> {
  await inAct(() => mounted?.commands().invoke('filter:open'));
  const search = document.querySelector<HTMLInputElement>('[role="dialog"] input');
  if (search === null) throw new Error('the filter menu did not open');
  await inAct(() => {
    setValue(search, 'high');
  });
  const option = [...document.querySelectorAll('[role="dialog"] [role="option"]')].find(
    (o) => o.textContent === 'Priority is High',
  );
  await inAct(() => {
    option?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('a switch to another team, render by render and commit by commit', () => {
  it('never pairs the new team with the old team’s chips', async () => {
    const app = new IssueApp([
      issue({ priority: 2 }),
      issue({ priority: 0, teamId: DES, statusId: DES_TODO }),
    ]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addHigh();
    expect(seen.renders.at(-1)).toEqual({ team: ENG, chips: 1 });

    const from = seen.renders.length;
    const fromCommits = seen.commits.length;
    await mounted.navigate('/team/DES/issues');
    await inAct(() => undefined);

    const after = seen.renders.slice(from);
    const committed = seen.commits.slice(fromCommits);
    expect(after.some((entry) => entry.team === DES)).toBe(true);
    // Every render and commit for the new team holds no chip, from its first one.
    expect(after.filter((entry) => entry.team === DES).every((entry) => entry.chips === 0)).toBe(
      true,
    );
    expect(
      committed.filter((entry) => entry.team === DES).every((entry) => entry.chips === 0),
    ).toBe(true);
    // And the old team's chip is never carried into a render for the new one.
    expect(after).not.toContainEqual({ team: DES, chips: 1 });
    expect(committed).not.toContainEqual({ team: DES, chips: 1 });
  });

  it('keeps the chip for the same team: /team/eng is /team/ENG', async () => {
    const app = new IssueApp([issue({ priority: 2 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    await addHigh();
    const from = seen.renders.length;
    await mounted.navigate('/team/eng/issues');
    await inAct(() => undefined);
    const after = seen.renders.slice(from);
    expect(after.every((entry) => entry.team === ENG && entry.chips === 1)).toBe(true);
  });
});
