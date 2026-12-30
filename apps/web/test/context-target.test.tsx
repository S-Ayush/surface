/**
 * @vitest-environment jsdom
 */
// PLAN-022 S28, SPEC-022 AC-32 (and the registry rules of §3.11): synthetic `contextmenu` events
// decide between a Surface menu and the browser's. A fake item type ("widget", context `draft`)
// stands in for the item types S29 to S33 add. Written, not run (tests are paused, 2026-11-30).
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ContextTargetRegistry,
  handleContextMenu,
  type ContextTargetType,
} from '../src/command-menu/context-targets.js';
import {
  fakeCommand,
  fire,
  inAct,
  mountHost,
  removeFromReplica,
  replica,
  sourceOf,
  widgetProps,
  widgetType,
  type MountedHost,
} from './context-menu-fixtures.js';
import type { CommandContext } from '../src/command-menu/model.js';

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

const WIDGETS = () =>
  replica([
    ['w1', 'Widget one'],
    ['w2', 'Widget two'],
  ]);

/** The decision function alone, with `commands` standing for "the menu has this many items". */
function decide(
  event: MouseEvent,
  registry: ContextTargetRegistry,
  commands = 1,
): ReturnType<typeof handleContextMenu> {
  return handleContextMenu(event, {
    registry,
    env: { store: null },
    hasCommands: () => commands > 0,
    claim: () => true,
  });
}

function setup(over: Partial<ContextTargetType> = {}) {
  const widgets = WIDGETS();
  const registry = new ContextTargetRegistry();
  registry.register(widgetType(widgets, over));
  const row = document.createElement('div');
  Object.entries(widgetProps('w1')).forEach(([k, v]) => {
    row.setAttribute(k, v);
  });
  row.tabIndex = 0;
  document.body.append(row);
  return { widgets, registry, row };
}

describe('the browser keeps its menu (AC-32, E34, E35, E37)', () => {
  it('opens a Surface menu for a registered item with commands, and calls preventDefault', () => {
    const { registry, row } = setup();
    const event = fire(row);
    const request = decide(event, registry);
    expect(request).toMatchObject({ type: 'widget', id: 'w1', keyboard: false });
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not call preventDefault when the item has no available command', () => {
    const { registry, row } = setup();
    const event = fire(row);
    expect(decide(event, registry, 0)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not call preventDefault on a sidebar page link nobody registered', () => {
    const { registry } = setup();
    const nav = document.createElement('nav');
    const link = document.createElement('a');
    link.href = '/my-issues';
    link.textContent = 'My issues';
    nav.append(link);
    document.body.append(nav);
    const event = fire(link);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not call preventDefault on an item type that has no menu yet (E37)', () => {
    const { registry } = setup();
    const card = document.createElement('div');
    card.setAttribute('data-context-target', 'project');
    card.setAttribute('data-context-id', 'p1');
    document.body.append(card);
    const event = fire(card);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it.each([
    ['an input', () => document.createElement('input')],
    ['a text area', () => document.createElement('textarea')],
    [
      'a contenteditable element',
      () => {
        const el = document.createElement('div');
        el.setAttribute('contenteditable', 'true');
        return el;
      },
    ],
    [
      'the editor',
      () => {
        const el = document.createElement('div');
        el.className = 'ProseMirror';
        return el;
      },
    ],
  ])('does not call preventDefault inside %s that sits in an item', (_name, make) => {
    const { registry, row } = setup();
    const editable = make();
    const inner = document.createElement('span');
    inner.textContent = 'text';
    editable.append(inner);
    row.append(editable);
    for (const origin of [editable, inner]) {
      const event = fire(origin);
      expect(decide(event, registry)).toBeNull();
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it('opens the item menu from a checkbox in the row, which is not text', () => {
    const { registry, row } = setup();
    const box = document.createElement('input');
    box.type = 'checkbox';
    row.append(box);
    expect(decide(fire(box), registry)).toMatchObject({ id: 'w1' });
  });

  it('does not call preventDefault when the item left the replica (E32)', () => {
    const { registry, row, widgets } = setup();
    removeFromReplica(widgets, 'w1');
    const event = fire(row);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not call preventDefault when the element was removed while the event was handled', () => {
    const { registry, row } = setup();
    const event = fire(row);
    row.remove();
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it('opens the row menu from an aria-hidden icon inside the row', () => {
    const { registry, row } = setup();
    const icon = document.createElement('svg');
    icon.setAttribute('aria-hidden', 'true');
    row.append(icon);
    const event = fire(icon);
    expect(decide(event, registry)).toMatchObject({ id: 'w1' });
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not call preventDefault for an item behind a modal (an aria-hidden or inert ancestor)', () => {
    const { registry, row } = setup();
    const page = document.createElement('div');
    page.setAttribute('inert', '');
    document.body.append(page);
    page.append(row);
    const event = fire(row);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
    page.removeAttribute('inert');
    page.setAttribute('aria-hidden', 'true');
    const second = fire(row);
    expect(decide(second, registry)).toBeNull();
    expect(second.defaultPrevented).toBe(false);
  });

  it('does not call preventDefault behind a modal (aria-hidden or inert)', () => {
    const { registry, row } = setup();
    document.body.setAttribute('aria-hidden', 'true');
    const event = fire(row);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
    document.body.removeAttribute('aria-hidden');
  });

  it('leaves an event another handler already took (the M1 row menu) alone', () => {
    const { registry, row } = setup();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5 });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });
    row.dispatchEvent(event);
    expect(decide(event, registry)).toBeNull();
  });

  it('does not call preventDefault when describe throws', () => {
    const { registry, row } = setup({
      describe: () => {
        throw new Error('boom');
      },
    });
    const event = fire(row);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it('refuses a context the entry did not declare, and `global`', () => {
    const { registry, row } = setup({
      describe: () => ({ label: 'X', kind: 'issue' }),
    });
    const event = fire(row);
    expect(decide(event, registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
    const other = new ContextTargetRegistry();
    expect(() =>
      other.register({
        type: 'bad',
        contexts: ['global' as 'draft'],
        describe: () => ({ label: 'x' }),
      }),
    ).toThrow(/not an item context/);
    expect(() =>
      other.register({
        type: 'bad2',
        contexts: ['nonsense' as 'draft'],
        describe: () => ({ label: 'x' }),
      }),
    ).toThrow(/not an item context/);
  });

  it('refuses two entries with one name', () => {
    const { registry, widgets } = setup();
    expect(() => registry.register(widgetType(widgets))).toThrow(/already registered/);
  });
});

describe('what is under the pointer', () => {
  it('opens for text inside the item (a text node target)', () => {
    const { registry, row } = setup();
    row.textContent = 'Fix login';
    const text = row.firstChild;
    if (text === null) throw new Error('no text');
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 9,
      clientY: 9,
    });
    text.dispatchEvent(event);
    expect(decide(event, registry)).toMatchObject({ id: 'w1' });
  });

  it('opens for a button inside the row', () => {
    const { registry, row } = setup();
    const button = document.createElement('button');
    row.append(button);
    expect(decide(fire(button), registry)).toMatchObject({ id: 'w1' });
  });

  it('keeps the browser menu for a link inside the row unless the type turns that off', () => {
    const link = document.createElement('a');
    link.href = '/x';
    const plain = setup({ keepLinkMenu: false });
    plain.row.append(link);
    expect(decide(fire(link), plain.registry)).toMatchObject({ id: 'w1' });
    document.body.replaceChildren();
    const kept = setup();
    const keptLink = document.createElement('a');
    keptLink.href = '/x';
    kept.row.append(keptLink);
    const event = fire(keptLink);
    expect(decide(event, kept.registry)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
    // The item itself being a link is not "a link inside".
    const itself = setup({ keepLinkMenu: true });
    const anchor = document.createElement('a');
    anchor.href = '/y';
    Object.entries(widgetProps('w2')).forEach(([k, v]) => {
      anchor.setAttribute(k, v);
    });
    document.body.append(anchor);
    expect(decide(fire(anchor), itself.registry)).toMatchObject({ id: 'w2' });
  });

  it('keeps the browser menu with Shift held, and on an image inside the item', () => {
    const { registry, row } = setup();
    const shifted = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      clientX: 5,
      clientY: 5,
    });
    row.dispatchEvent(shifted);
    expect(decide(shifted, registry)).toBeNull();
    const image = document.createElement('img');
    row.append(image);
    expect(decide(fire(image), registry)).toBeNull();
  });

  it('takes the nearest registered item when items sit inside items', () => {
    const { registry, row } = setup();
    const inner = document.createElement('div');
    Object.entries(widgetProps('w2')).forEach(([k, v]) => {
      inner.setAttribute(k, v);
    });
    row.append(inner);
    expect(decide(fire(inner), registry)).toMatchObject({ id: 'w2' });
  });

  it('does not fall through to an outer item when the inner one has no commands', () => {
    const { registry, row } = setup();
    const inner = document.createElement('div');
    Object.entries(widgetProps('w2')).forEach(([k, v]) => {
      inner.setAttribute(k, v);
    });
    row.append(inner);
    const event = fire(inner);
    const request = handleContextMenu(event, {
      registry,
      env: { store: null },
      hasCommands: (target) => target.ids[0] === 'w1',
      claim: () => true,
    });
    expect(request).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it('finds an item shown through a portal by where it is in the page', () => {
    const { registry } = setup();
    const portal = document.createElement('div');
    const item = document.createElement('div');
    Object.entries(widgetProps('w2')).forEach(([k, v]) => {
      item.setAttribute(k, v);
    });
    portal.append(item);
    document.body.append(portal);
    expect(decide(fire(item), registry)).toMatchObject({ id: 'w2' });
  });
});

describe('the keyboard (the browser turns Menu and Shift+F10 into contextmenu)', () => {
  it('treats a (0, 0) position as the keyboard and anchors under the item', () => {
    const { registry, row } = setup();
    row.getBoundingClientRect = () =>
      ({ left: 20, right: 220, top: 100, bottom: 130, width: 200, height: 30 }) as DOMRect;
    const request = decide(fire(row, null), registry);
    expect(request).toMatchObject({ keyboard: true, anchor: { x: 20, y: 130 } });
  });

  it('treats a position outside the item as the keyboard', () => {
    const { registry, row } = setup();
    row.getBoundingClientRect = () =>
      ({ left: 20, right: 220, top: 100, bottom: 130, width: 200, height: 30 }) as DOMRect;
    expect(decide(fire(row, { x: 900, y: 900 }), registry)).toMatchObject({ keyboard: true });
    expect(decide(fire(row, { x: 50, y: 110 }), registry)).toMatchObject({
      keyboard: false,
      anchor: { x: 50, y: 110 },
    });
  });
});

describe('the mounted menu', () => {
  const open = async (widgets = WIDGETS()) => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(widgets));
    const run = vi.fn();
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open', { title: 'Open widget', run }))],
      children: (
        <>
          <div {...widgetProps('w1')} tabIndex={0} data-testid="w1">
            Widget one
          </div>
          <div {...widgetProps('w2')} tabIndex={0} data-testid="w2">
            Widget two
          </div>
        </>
      ),
    });
    return { widgets, registry, run };
  };
  const item = (id: string) => document.querySelector<HTMLElement>(`[data-context-id="${id}"]`)!;

  it('opens one menu for one event, named for the item, listing the command', async () => {
    await open();
    const event = fire(item('w1'));
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    const menu = document.querySelector('[role="menu"]');
    expect(menu?.textContent).toContain('Widget one');
    expect(menu?.querySelector('[role="menuitem"]')?.textContent).toContain('Open widget');
  });

  it('opens no menu and does not call preventDefault with no command available', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:never', { when: () => false }))],
      children: <div {...widgetProps('w1')} tabIndex={0} />,
    });
    const event = fire(item('w1'));
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  // SPEC-022 §3.11 rule 1: right-click moves the roving focus to the item (so the menu has
  // somewhere to return it), then the menu takes focus as any menu does (Radix's FocusScope focuses
  // the content on mount, react-menu 2.2.1), and Esc gives focus back to the item. Radix is not
  // told to keep focus on the item: arrow keys and type-ahead need it inside the menu.
  it('right-click moves the roving focus to the item, the menu then holds it, and Esc returns it there', async () => {
    await open();
    item('w2').focus();
    fire(item('w1'));
    // Synchronously, before React renders the menu: the claim moved focus from w2 to w1.
    expect(document.activeElement).toBe(item('w1'));
    await inAct(() => undefined);
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.contains(document.activeElement)).toBe(true);
    await inAct(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(item('w1'));
  });

  it('opened from the keyboard, the first item holds focus and Esc returns it to the item', async () => {
    await open();
    item('w2').focus();
    fire(item('w2'), null);
    await inAct(() => undefined);
    expect(document.activeElement).toBe(document.querySelector('[role="menuitem"]'));
    await inAct(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(item('w2'));
  });

  it('opens from the keyboard event of the focused item (Menu key, Shift+F10) with one menu per key', async () => {
    await open();
    item('w2').focus();
    // The browser sends one contextmenu to the focused element for either key.
    fire(item('w2'), null);
    await inAct(() => undefined);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Widget two');
    fire(item('w2'), null);
    await inAct(() => undefined);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  });

  it('opening and closing a menu runs no command', async () => {
    const { run } = await open();
    fire(item('w1'));
    await inAct(() => undefined);
    await inAct(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the chosen command for the item id, through the same execute as Mod+K', async () => {
    const { run } = await open();
    fire(item('w2'));
    await inAct(() => undefined);
    const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
    await inAct(() => {
      choice?.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    const ctx = run.mock.calls[0]?.[0] as CommandContext;
    expect(ctx.target).toMatchObject({ kind: 'draft', ids: ['w2'] });
  });

  it('closes when its target leaves the replica, keeps no name, and focus is not left on <body> (E32)', async () => {
    const { widgets } = await open();
    fire(item('w1'));
    await inAct(() => undefined);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await inAct(() => {
      removeFromReplica(widgets, 'w1');
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Open widget');
    expect(document.activeElement).not.toBe(document.body);
    // The fixture keeps w1's element in the page (no list drew it), so it must not get focus back.
    expect(document.activeElement).not.toBe(item('w1'));
    expect(document.activeElement).toBe(document.getElementById('main'));
  });

  it('a menu opened on w1 never acts on w2 when the row element is reused for w2', async () => {
    const { run } = await open();
    const reused = item('w1');
    fire(reused);
    await inAct(() => undefined);
    // A virtual list reuses the element for another issue while the menu is open.
    reused.setAttribute('data-context-id', 'w2');
    const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
    await inAct(() => {
      choice?.click();
    });
    // The element now shows another item, so focus is not on w1 any more: nothing runs.
    expect(run).not.toHaveBeenCalled();
  });

  it('a choice made as the target disappears fails safely and runs nothing', async () => {
    const { widgets, run } = await open();
    fire(item('w1'));
    await inAct(() => undefined);
    const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
    await act(async () => {
      removeFromReplica(widgets, 'w1');
      choice?.click();
      await Promise.resolve();
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('does not open a Surface menu for an item that cannot take focus, and leaves focus alone', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open'))],
      children: (
        <>
          <button type="button" data-testid="other">
            other
          </button>
          <div {...widgetProps('w1')}>not focusable</div>
        </>
      ),
    });
    const other = document.querySelector<HTMLElement>('[data-testid="other"]');
    other?.focus();
    const event = fire(item('w1'));
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('does not open when focus moves away as soon as the item takes it', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open'))],
      children: (
        <>
          <button type="button" data-testid="other">
            other
          </button>
          <div
            {...widgetProps('w1')}
            tabIndex={0}
            onFocus={() => {
              document.querySelector<HTMLElement>('[data-testid="other"]')?.focus();
            }}
          />
        </>
      ),
    });
    const other = document.querySelector<HTMLElement>('[data-testid="other"]');
    other?.focus();
    const event = fire(item('w1'));
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('runs nothing when focus is not on the same item after the menu closes', async () => {
    const { run } = await open();
    fire(item('w1'));
    await inAct(() => undefined);
    const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
    await inAct(() => {
      // The item can no longer take focus when the menu gives it back.
      item('w1').removeAttribute('tabindex');
      choice?.click();
    });
    expect(run).not.toHaveBeenCalled();
  });

  /** After unmount, a right-click on an item must reach the browser untouched: no listener is left. */
  const expectNoListener = () => {
    const stray = document.createElement('div');
    Object.entries(widgetProps('w1')).forEach(([k, v]) => {
      stray.setAttribute(k, v);
    });
    stray.tabIndex = 0;
    document.body.append(stray);
    const event = fire(stray);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  };

  it('does not open a second menu for one event when two hosts are mounted, and leaves no listener', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    mounted = await mountHost({
      registry,
      hosts: 2,
      sources: [sourceOf(fakeCommand('fake:open'))],
      children: <div {...widgetProps('w1')} tabIndex={0} />,
    });
    fire(item('w1'));
    await inAct(() => undefined);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    await mounted.unmount();
    expectNoListener();
  });

  it('works under Strict Mode: one listener, one menu, it closes, and none is left after unmount', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    mounted = await mountHost({
      registry,
      strict: true,
      sources: [sourceOf(fakeCommand('fake:open'))],
      children: <div {...widgetProps('w1')} tabIndex={0} />,
    });
    fire(item('w1'));
    await inAct(() => undefined);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    await inAct(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await mounted.unmount();
    expectNoListener();
  });

  describe('a command that picks its item from a focus model (what the app commands do)', () => {
    /** Rows keep a "focused id" the way the issue list does: set when a row takes focus. */
    const withFocusModel = async () => {
      let focused: string | null = null;
      const ran: (string | null)[] = [];
      const registry = new ContextTargetRegistry();
      registry.register(widgetType(WIDGETS()));
      mounted = await mountHost({
        registry,
        sources: [
          sourceOf(
            fakeCommand('fake:rename', {
              title: 'Rename',
              run: () => {
                ran.push(focused);
              },
            }),
          ),
        ],
        children: (
          <>
            {['w1', 'w2'].map((id) => (
              <div
                key={id}
                {...widgetProps(id)}
                tabIndex={0}
                data-testid={id}
                onFocus={(event) => {
                  focused = event.currentTarget.getAttribute('data-context-id');
                }}
              >
                {id}
              </div>
            ))}
          </>
        ),
      });
      return { ran };
    };
    const choose = async () => {
      const choice = document.querySelector<HTMLElement>('[role="menuitem"]');
      await inAct(() => {
        choice?.click();
      });
    };

    it('runs on the clicked item when nothing changed (the baseline)', async () => {
      const { ran } = await withFocusModel();
      item('w1').focus();
      fire(item('w2'));
      await inAct(() => undefined);
      await choose();
      expect(ran).toEqual(['w2']);
    });

    it('runs nowhere when focus moved to another item before the choice', async () => {
      const { ran } = await withFocusModel();
      item('w1').focus();
      fire(item('w2'));
      await inAct(() => undefined);
      item('w1').focus();
      await choose();
      expect(ran).toEqual([]);
    });

    it('runs on no other item when the element was reused for another one', async () => {
      const { ran } = await withFocusModel();
      fire(item('w1'));
      await inAct(() => undefined);
      item('w1').setAttribute('data-context-id', 'w2');
      await choose();
      expect(ran.every((id) => id === 'w1')).toBe(true);
      expect(ran).not.toContain('w2');
    });
  });

  it('closing twice moves focus once: a choice closes the menu, and Radix closes it again', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    const input = document.createElement('input');
    mounted = await mountHost({
      registry,
      sources: [
        sourceOf(
          fakeCommand('fake:focus-input', {
            title: 'Focus input',
            run: () => {
              document.body.append(input);
              input.focus();
            },
          }),
        ),
      ],
      children: <div {...widgetProps('w1')} tabIndex={0} />,
    });
    const origin = item('w1');
    const focusCalls = vi.spyOn(origin, 'focus');
    fire(origin);
    await inAct(() => undefined);
    const before = focusCalls.mock.calls.length;
    await inAct(() => {
      document.querySelector<HTMLElement>('[role="menuitem"]')?.click();
    });
    await inAct(() => undefined);
    expect(focusCalls.mock.calls.length - before).toBeLessThanOrEqual(1);
    expect(document.activeElement).toBe(input);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('treats content marked as the open menu’s own (a submenu in a portal) as part of it', async () => {
    await open();
    fire(item('w1'));
    await inAct(() => undefined);
    const own = document.querySelector('[role="menu"]')?.getAttribute('data-point-menu');
    expect(own).toBeTruthy();
    const submenu = document.createElement('div');
    submenu.setAttribute('data-point-menu', own ?? '');
    submenu.tabIndex = -1;
    const entry = document.createElement('div');
    submenu.append(entry);
    document.body.append(submenu);
    const event = fire(entry);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  });

  it('does not treat another host’s menu as its own', async () => {
    await open();
    fire(item('w1'));
    await inAct(() => undefined);
    const foreign = document.createElement('div');
    foreign.setAttribute('data-point-menu', 'someone-else');
    const entry = document.createElement('div');
    Object.entries(widgetProps('w2')).forEach(([k, v]) => {
      entry.setAttribute(k, v);
    });
    entry.tabIndex = 0;
    foreign.append(entry);
    document.body.append(foreign);
    // An item inside a foreign menu is still an item: the host opens its own menu for it.
    const event = fire(entry);
    expect(event.defaultPrevented).toBe(true);
  });

  it('opened by the keyboard, focuses the first item; opened by the pointer, it does not', async () => {
    await open();
    fire(item('w1'), null);
    await inAct(() => undefined);
    const first = document.querySelector('[role="menuitem"]');
    expect(document.activeElement).toBe(first);
    await inAct(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    fire(item('w1'));
    await inAct(() => undefined);
    expect(document.activeElement).not.toBe(document.querySelector('[role="menuitem"]'));
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  });

  it('shows no menu when the command source or context builder throws', async () => {
    const registry = new ContextTargetRegistry();
    registry.register(widgetType(WIDGETS()));
    mounted = await mountHost({
      registry,
      sources: [sourceOf(fakeCommand('fake:open'))],
      build: () => {
        throw new Error('boom');
      },
      children: <div {...widgetProps('w1')} tabIndex={0} />,
    });
    const event = fire(item('w1'));
    await inAct(() => undefined);
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('a right-click on the open menu does not open the browser menu over it', async () => {
    await open();
    fire(item('w1'));
    await inAct(() => undefined);
    const inside = document.querySelector('[role="menuitem"]');
    if (inside === null) throw new Error('no item');
    const event = fire(inside);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  });
});
