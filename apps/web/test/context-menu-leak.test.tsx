/**
 * @vitest-environment jsdom
 */
// PLAN-022 S28, SPEC-022 AC-34 (unit part) and E32: a target that leaves the replica (deleted, or
// a private team the user left) closes its open menu at once, in the same commit; no name of it
// stays in the menu, the page or anything the host keeps; and a command chosen as it goes does
// nothing. The server half is `apps/server/test/context-menu-leak.int.test.ts`. Written, not run
// (tests are paused, 2026-11-30).
import { runInAction } from 'mobx';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextTargetRegistry } from '../src/command-menu/context-targets.js';
import { useObserved } from '../src/app/context.js';
import {
  fakeCommand,
  fire,
  inAct,
  mountHost,
  replica,
  sourceOf,
  widgetProps,
  widgetType,
  type MountedHost,
} from './context-menu-fixtures.js';
import { useCallback } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;

let mounted: MountedHost | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.replaceChildren();
});

const SECRET = 'Secret Squad';

/** A page that renders its items from the replica, as a list does: a removed item has no element. */
function Page({ widgets }: { widgets: Map<string, string> }) {
  const ids = useObserved(useCallback(() => [...widgets.keys()], [widgets]));
  return (
    <ul>
      {ids.map((id) => (
        <li key={id} {...widgetProps(id)} tabIndex={0}>
          {widgets.get(id)}
        </li>
      ))}
    </ul>
  );
}

async function setup() {
  const widgets = replica([
    ['w1', SECRET],
    ['w2', 'Public team'],
  ]);
  const registry = new ContextTargetRegistry();
  registry.register(widgetType(widgets));
  const run = vi.fn();
  mounted = await mountHost({
    registry,
    sources: [sourceOf(fakeCommand('fake:open', { title: 'Open item', run }))],
    children: <Page widgets={widgets} />,
  });
  return { widgets, run };
}
const el = (id: string) => document.querySelector<HTMLElement>(`[data-context-id="${id}"]`);

describe('a target that leaves the replica (AC-34, E32)', () => {
  it('closes the open menu and removes its element and its name from the page', async () => {
    const { widgets } = await setup();
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    expect(document.querySelector('[role="menu"]')?.textContent).toContain(SECRET);
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(el('w1')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it('moves focus to the main region, never to <body>', async () => {
    const { widgets } = await setup();
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(document.getElementById('main'));
  });

  it('keeps nothing: a later right-click where the item was opens the browser menu', async () => {
    const { widgets } = await setup();
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
    });
    // Nothing of w1 is left in the page, the menu or its label before the next right-click either.
    expect(document.body.innerHTML).not.toContain(SECRET);
    // The page draws an element for the id again, with no text of its own (a reused row, a stale
    // render). The old node is not put back: it still carries the name as its own text, and that
    // would make the page, not the host, the source of the name. Whatever shows SECRET now is ours.
    const reborn = document.createElement('li');
    Object.entries(widgetProps('w1')).forEach(([k, v]) => {
      reborn.setAttribute(k, v);
    });
    reborn.tabIndex = 0;
    document.body.append(reborn);
    const event = fire(reborn);
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  // The list takes focus (tabindex -1) when the item goes, then leaves the page in the commit after
  // that (the replica change is a sync-lane update, the menu's close a later one), which drops focus
  // to <body>. Only the host's commit check can move it on to <main>; without it this test ends on
  // <body>.
  it('moves focus on to <main> when the list it fell back to leaves the page in the same update', async () => {
    const widgets = replica([['w1', SECRET]]);
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(widgets));
    function Gate() {
      const shown = useObserved(useCallback(() => widgets.has('w1'), []));
      return shown ? (
        <section role="list" tabIndex={-1} data-testid="list">
          <div role="listitem" {...widgetProps('w1')} tabIndex={0}>
            {widgets.get('w1')}
          </div>
        </section>
      ) : null;
    }
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open', { title: 'Open item' }))],
      children: <Gate />,
    });
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
    });
    expect(document.querySelector('[data-testid="list"]')).toBeNull();
    expect(el('w1')).toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(document.getElementById('main'));
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  // A close that has used the fallback must not leave it behind: a later menu on another item is
  // chosen, its command blurs the page (a command that opens a dialog and closes it again, say),
  // and the host must leave focus alone. A version that kept the old list and ran its check on
  // every close would pull focus to the old list here.
  it('does not reuse the old fallback when a later menu closes with focus on <body>', async () => {
    const widgets = replica([
      ['w1', SECRET],
      ['w2', 'Public team'],
    ]);
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(widgets));
    const blur = vi.fn(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    function Lists() {
      const ids = useObserved(useCallback(() => [...widgets.keys()], []));
      return (
        <>
          <section role="list" tabIndex={-1} data-testid="list-one">
            {ids.includes('w1') && (
              <div role="listitem" {...widgetProps('w1')} tabIndex={0}>
                {widgets.get('w1')}
              </div>
            )}
          </section>
          <section role="list" tabIndex={-1} data-testid="list-two">
            <div role="listitem" {...widgetProps('w2')} tabIndex={0}>
              {widgets.get('w2')}
            </div>
          </section>
        </>
      );
    }
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open', { title: 'Open item', run: blur }))],
      children: <Lists />,
    });
    const listOne = document.querySelector<HTMLElement>('[data-testid="list-one"]');
    // First menu: its item goes, so focus falls back to its list (which stays), and the fallback is used.
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
    });
    expect(document.activeElement).toBe(listOne);
    // Second menu, on an item that stays: choosing its command leaves focus on <body>.
    fire(el('w2') as HTMLElement);
    await inAct(() => undefined);
    await inAct(() => {
      document.querySelector<HTMLElement>('[role="menuitem"]')?.click();
    });
    expect(blur).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('runs nothing when a command is chosen as its target goes, and nothing for another item', async () => {
    const { widgets, run } = await setup();
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
      choice?.click();
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('leaves an open menu on another item alone when a different item goes', async () => {
    const { widgets } = await setup();
    fire(el('w2') as HTMLElement);
    await inAct(() => undefined);
    await inAct(() => {
      runInAction(() => {
        widgets.delete('w1');
      });
    });
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Public team');
  });

  it('shows no name or count of an item the replica does not hold', async () => {
    await setup();
    // An element for an id the replica never held (a stale server render, a removed row).
    const ghost = document.createElement('div');
    Object.entries(widgetProps('ghost')).forEach(([k, v]) => {
      ghost.setAttribute(k, v);
    });
    ghost.textContent = SECRET;
    document.body.append(ghost);
    const event = fire(ghost);
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('closes when the last command goes away (a role change), like Mod+K dropping it', async () => {
    const widgets = replica([['w1', 'One']]);
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(widgets));
    const allowed = replica([['ok', 'yes']]);
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open', { when: () => allowed.has('ok') }))],
      children: <Page widgets={widgets} />,
    });
    fire(el('w1') as HTMLElement);
    await inAct(() => undefined);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await inAct(() => {
      runInAction(() => {
        allowed.delete('ok');
      });
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('uses the item id, not the element: a reused row never takes the old menu’s command', async () => {
    const { run } = await setup();
    const row = el('w1') as HTMLElement;
    fire(row);
    await inAct(() => undefined);
    row.setAttribute('data-context-id', 'w2');
    const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
    await inAct(() => {
      choice?.click();
    });
    // Focus is not on w1 any more (the element shows w2), so nothing runs.
    expect(run).not.toHaveBeenCalled();
  });
});
