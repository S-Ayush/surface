/**
 * @vitest-environment jsdom
 */
// PLAN-023 S21 (SPEC-023 §3.7 item 1, AC-18, SPEC-012 §3.3 item 8 for the list rules): the
// directory's keys and focus, through the real shortcut engine with the registry's bindings and
// real key presses on the focused element. The first member takes focus on arrival (also when the
// replica is ready late), `J`/`K` and the arrows move, typing in the filter never moves a row, and
// a live update moves focus only when the focused member leaves or moves.
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShortcutEngine } from '../src/shortcuts/engine.js';
import { SHORTCUTS } from '../src/shortcuts/registry.js';
import {
  DirectoryApp,
  mountDirectory,
  VIEWER,
  type FakeUser,
  type Mounted,
} from './directory-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
let engine: ShortcutEngine | undefined;
let listener: ((event: KeyboardEvent) => void) | undefined;
afterEach(() => {
  if (listener !== undefined) window.removeEventListener('keydown', listener, { capture: true });
  engine?.dispose();
  engine = undefined;
  listener = undefined;
  mounted?.unmount();
  mounted = undefined;
  overlayManager.clear();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function startEngine(m: Mounted): void {
  engine = new ShortcutEngine({
    platform: 'mac',
    bindings: SHORTCUTS,
    commands: m.commands(),
    overlay: { topLayer: () => undefined, isOverlayEscape: () => false },
    pageScopes: () => [],
    hints: { sequence: vi.fn(), unavailable: vi.fn(), clear: vi.fn() },
  });
  const current = engine;
  listener = (event) => {
    current.handleKeydown(event);
  };
  // Capture on window: this engine sees each key before the provider's own one.
  window.addEventListener('keydown', listener, { capture: true });
}

async function press(init: { key: string; code: string }, target?: Element): Promise<void> {
  await act(async () => {
    (target ?? document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
    await Promise.resolve();
  });
}
const J = { key: 'j', code: 'KeyJ' };
const K = { key: 'k', code: 'KeyK' };
const ENTER = { key: 'Enter', code: 'Enter' };
const DOWN = { key: 'ArrowDown', code: 'ArrowDown' };

const inAct = (change: () => unknown) =>
  act(async () => {
    change();
    await Promise.resolve();
  });

const user = (id: string, name: string, extra: Partial<FakeUser> = {}): FakeUser => ({
  id,
  name,
  displayName: name.toLowerCase(),
  email: `${name.toLowerCase()}@example.com`,
  ...extra,
});
const ADA = user('u-ada', 'Ada', { role: 'admin' });
const VIOLA = user(VIEWER, 'Viola');
const ZOE = user('u-zoe', 'Zoe');
const GONE = user('u-gone', 'Gone', { active: false });
const PEOPLE = [VIOLA, ZOE, ADA];

/** The name on the row that has DOM focus, or what has it instead. */
const focusedName = () => {
  const active = document.activeElement;
  if (active?.getAttribute('role') !== 'row') return active?.tagName.toLowerCase() ?? 'nothing';
  return active.querySelector('[role="img"]')?.getAttribute('aria-label') ?? 'a row';
};
const filterInput = () => {
  const input = document.querySelector<HTMLInputElement>('input[type="search"]');
  if (input === null) throw new Error('no filter field');
  return input;
};
async function type(input: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    Reflect.apply(
      Reflect.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set ??
        (() => undefined),
      input,
      [text],
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

async function open(app: DirectoryApp, options: { withOpen?: boolean } = {}): Promise<Mounted> {
  mounted = await mountDirectory(app, options);
  startEngine(mounted);
  return mounted;
}

describe('J and K on the members page', () => {
  it('focuses the first member when the page opens, so J and K work at once', async () => {
    await open(new DirectoryApp(PEOPLE, [], []));
    expect(focusedName()).toBe('Ada');
    await press(J);
    expect(focusedName()).toBe('Viola');
    await press(DOWN);
    expect(focusedName()).toBe('Zoe');
    await press(J);
    expect(focusedName()).toBe('Zoe');
    await press(K);
    expect(focusedName()).toBe('Viola');
  });

  it('skips the Deactivated heading', async () => {
    await open(new DirectoryApp([...PEOPLE, GONE], [], []));
    await press(J);
    await press(J);
    await press(J);
    expect(focusedName()).toBe('Gone');
  });

  it('focuses the first member once when the replica is ready late, then leaves focus alone', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    app.setReady(false);
    await open(app);
    expect(document.querySelector('[role="row"]')).toBeNull();
    await inAct(() => {
      app.setReady(true);
    });
    expect(focusedName()).toBe('Ada');
    await press(J);
    expect(focusedName()).toBe('Viola');
    // A new member arriving later neither takes focus back to the first row nor moves it.
    await inAct(() => {
      app.setUsers([...PEOPLE, user('u-new', 'Aaron')]);
    });
    expect(focusedName()).toBe('Viola');
    // And what the user chose is theirs: the filter keeps focus through an update.
    await inAct(() => {
      filterInput().focus();
    });
    await inAct(() => {
      app.setUsers([...PEOPLE, user('u-new', 'Aaron'), user('u-more', 'Bea')]);
    });
    expect(document.activeElement).toBe(filterInput());
  });

  it('does not take focus from a dialog that is open when the page loads', async () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    await open(new DirectoryApp(PEOPLE, [], []));
    expect(document.activeElement?.getAttribute('role')).not.toBe('row');
    expect(document.querySelector('[data-focused]')).toBeNull();
  });

  it('does not move rows while typing in the filter, and keeps focus there', async () => {
    await open(new DirectoryApp(PEOPLE, [], []));
    await inAct(() => {
      filterInput().focus();
    });
    await press(J, filterInput());
    await press(K, filterInput());
    expect(document.activeElement).toBe(filterInput());
    expect(document.querySelector('[data-focused]')?.textContent).toContain('Ada');
    await type(filterInput(), 'zoe');
    expect(document.activeElement).toBe(filterInput());
    expect(document.querySelectorAll('[aria-label="Members"] [role="row"]')).toHaveLength(1);
    await type(filterInput(), 'nobody');
    expect(document.activeElement).toBe(filterInput());
    expect(document.body.textContent).toContain('No members match "nobody".');
  });
});

describe('Enter on the members page', () => {
  it('opens the focused member through onOpen', async () => {
    const m = await open(new DirectoryApp(PEOPLE, [], []), { withOpen: true });
    await press(J);
    await press(ENTER);
    expect(m.opened.map((member) => member.displayName)).toEqual(['viola']);
  });

  it('does nothing before the profile page exists, and rows do not look openable', async () => {
    const m = await open(new DirectoryApp(PEOPLE, [], []));
    await press(ENTER);
    expect(m.opened).toEqual([]);
    expect(document.querySelector('[data-clickable]')).toBeNull();
    expect(document.querySelector('a')).toBeNull();
  });
});

describe('focus when the list changes under it', () => {
  it('gives the neighbour focus when a live update removes the focused member', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    await open(app);
    await press(J);
    expect(focusedName()).toBe('Viola');
    await inAct(() => {
      app.setUsers([ZOE, ADA]);
    });
    expect(focusedName()).toBe('Zoe');
  });

  it('gives the previous member focus when the last row is the one removed', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    await open(app);
    await press(J);
    await press(J);
    expect(focusedName()).toBe('Zoe');
    await inAct(() => {
      app.setUsers([VIOLA, ADA]);
    });
    expect(focusedName()).toBe('Viola');
  });

  it('moves focus to the filter when no rows are left', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    await open(app);
    await inAct(() => {
      app.setUsers([]);
    });
    expect(document.body.textContent).toContain('No members yet');
    expect(document.activeElement).toBe(filterInput());
  });

  it('leaves focus in the filter when someone typing there empties the list', async () => {
    await open(new DirectoryApp(PEOPLE, [], []));
    await inAct(() => {
      filterInput().focus();
    });
    await type(filterInput(), 'zzz');
    expect(document.activeElement).toBe(filterInput());
  });

  it('follows the focused member to a new position', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    await open(app);
    expect(focusedName()).toBe('Ada');
    await inAct(() => {
      app.setUsers([VIOLA, ZOE, { ...ADA, name: 'Zulu' }]);
    });
    expect(focusedName()).toBe('Zulu');
  });

  it('neither scrolls nor moves focus for an update that leaves the focused member alone', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    await open(app);
    await press(J);
    const scroller = document.querySelector<HTMLElement>('[role="treegrid"]')?.parentElement;
    if (scroller === null || scroller === undefined) throw new Error('no scroller');
    // The user has scrolled; record any write to the scroll position from here on.
    let top = 40;
    const writes: number[] = [];
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        writes.push(value);
        top = value;
      },
    });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    await inAct(() => {
      app.setUsers([VIOLA, { ...ZOE, email: 'zoe@elsewhere.example' }, ADA]);
    });
    expect(document.body.textContent).toContain('zoe@elsewhere.example');
    expect(focusedName()).toBe('Viola');
    expect(focus).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(top).toBe(40);
  });
});

describe('row levels', () => {
  const levels = () =>
    [...document.querySelectorAll('[aria-label="Members"] [role="row"]')].map((row) => [
      row.getAttribute('aria-label') ??
        row.querySelector('[role="img"]')?.getAttribute('aria-label'),
      row.getAttribute('aria-level'),
    ]);

  it('puts member rows at level 2 under the Deactivated heading, which is level 1', async () => {
    await open(new DirectoryApp([...PEOPLE, GONE], [], []));
    expect(levels()).toEqual([
      ['Ada', '2'],
      ['Viola', '2'],
      ['Zoe', '2'],
      ['Deactivated, 1', '1'],
      ['Gone', '2'],
    ]);
  });

  it('puts member rows at level 1 when there is no heading', async () => {
    await open(new DirectoryApp(PEOPLE, [], []));
    expect(levels()).toEqual([
      ['Ada', '1'],
      ['Viola', '1'],
      ['Zoe', '1'],
    ]);
  });

  it('follows the heading as the last deactivated person appears and goes', async () => {
    const app = new DirectoryApp(PEOPLE, [], []);
    await open(app);
    await inAct(() => {
      app.setUsers([...PEOPLE, GONE]);
    });
    expect(levels().map(([, level]) => level)).toEqual(['2', '2', '2', '1', '2']);
    await inAct(() => {
      app.setUsers(PEOPLE);
    });
    expect(levels().map(([, level]) => level)).toEqual(['1', '1', '1']);
  });
});
