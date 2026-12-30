// PLAN-021 S13, SPEC-021 §3.9, AC-17: `F` acts only in the `list` scope and never while typing or
// over an overlay; the `filter-bar` keys act only while focus is inside the bar and never reach the
// list; Backspace and Delete outside the bar do nothing. Written against the real registry and
// engine (every milestone, since M2 bindings stay out of the build until it is raised).
import { describe, expect, it, vi } from 'vitest';
import { LATER_RESERVED } from '../src/shortcuts/conflicts.js';
import { SHORTCUTS } from '../src/shortcuts/registry.js';
import { element, keys, setup } from './shortcut-fakes.js';

const list = element('div', { attrs: { 'data-shortcut-scope': 'list' } });
const row = element('div', { parent: list, attrs: { 'data-shortcut-scope': 'issue' } });
const bar = element('div', { attrs: { 'data-shortcut-scope': 'filter-bar' } });
const part = element('button', { parent: bar });
const arrow = (key: string) => ({ key, code: key });

function engineWith() {
  const fake = setup({ bindings: SHORTCUTS });
  const run = {
    open: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    first: vi.fn(),
    last: vi.fn(),
    openPart: vi.fn(),
    remove: vi.fn(),
    listOpen: vi.fn(),
  };
  fake.commands.register('filter:open', { run: run.open });
  fake.commands.register('filter-bar:next', { run: run.next });
  fake.commands.register('filter-bar:previous', { run: run.previous });
  fake.commands.register('filter-bar:first', { run: run.first });
  fake.commands.register('filter-bar:last', { run: run.last });
  fake.commands.register('filter-bar:open', { run: run.openPart });
  fake.commands.register('filter-bar:remove', { run: run.remove });
  fake.commands.register('list:open', { run: run.listOpen });
  return { ...fake, run };
}

describe('F', () => {
  it('opens the filter menu from the list scope', () => {
    const { press, run } = engineWith();
    expect(press(keys.letter('F'), row).taken).toBe(true);
    expect(run.open).toHaveBeenCalledOnce();
  });

  it('does nothing outside the list scope (focus on the page, or inside the bar)', () => {
    const { press, run } = engineWith();
    expect(press(keys.letter('F')).taken).toBe(false);
    expect(press(keys.letter('F'), part).taken).toBe(false);
    expect(run.open).not.toHaveBeenCalled();
  });

  it('never acts while someone is typing', () => {
    const { press, run } = engineWith();
    expect(press(keys.letter('F'), element('input', { type: 'text', parent: list })).taken).toBe(
      false,
    );
    expect(press(keys.letter('F'), element('textarea', { parent: list })).taken).toBe(false);
    expect(run.open).not.toHaveBeenCalled();
  });

  it('never acts while a dialog or another menu is open', () => {
    for (const layer of ['modal', 'popover', 'menu'] as const) {
      const { press, run } = engineWith();
      const fake = setup({ bindings: SHORTCUTS, layer });
      fake.commands.register('filter:open', { run: run.open });
      // Focus is inside the overlay, not the list.
      expect(
        fake.press(keys.letter('F'), element('div', { attrs: { role: 'dialog' } })).taken,
      ).toBe(false);
      expect(press(keys.letter('F')).taken).toBe(false);
      expect(run.open).not.toHaveBeenCalled();
    }
  });

  it('is no longer reserved: it is bound with its command', () => {
    expect(LATER_RESERVED.some((entry) => entry.length === 1 && entry[0] === 'F')).toBe(false);
    const binding = SHORTCUTS.find((entry) => entry.id === 'list.filter');
    expect(binding).toMatchObject({ keys: ['F'], scope: 'list', command: 'filter:open' });
  });

  it('keeps the other F keys reserved', () => {
    for (const keysOf of [['Shift+F'], ['Alt+Shift+F']]) {
      expect(LATER_RESERVED).toContainEqual(keysOf);
    }
  });

  // PLAN-021 S19 bound it, so it left the list.
  it('binds Alt+F to the issue favorite command', () => {
    expect(LATER_RESERVED).not.toContainEqual(['Alt+F']);
    const binding = SHORTCUTS.find((entry) => entry.id === 'issue.favorite');
    expect(binding).toMatchObject({ scope: 'issue', command: 'issue:favorite' });
  });
});

describe('the filter-bar scope', () => {
  it('moves between parts with the arrows, Home and End', () => {
    const { press, run } = engineWith();
    press(arrow('ArrowRight'), part);
    press(arrow('ArrowLeft'), part);
    press(arrow('Home'), part);
    press(arrow('End'), part);
    expect(run.next).toHaveBeenCalledOnce();
    expect(run.previous).toHaveBeenCalledOnce();
    expect(run.first).toHaveBeenCalledOnce();
    expect(run.last).toHaveBeenCalledOnce();
  });

  it('opens the focused part with Enter, and the list never sees that Enter', () => {
    const { press, run } = engineWith();
    expect(press(arrow('Enter'), part).taken).toBe(true);
    expect(run.openPart).toHaveBeenCalledOnce();
    expect(run.listOpen).not.toHaveBeenCalled();
  });

  it('removes the focused chip with Backspace or Delete', () => {
    const { press, run } = engineWith();
    press(arrow('Backspace'), part);
    press(arrow('Delete'), part);
    expect(run.remove).toHaveBeenCalledTimes(2);
  });

  it('is inactive while focus is in the list: its keys reach nothing there', () => {
    const { press, run } = engineWith();
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Backspace', 'Delete']) {
      expect(press(arrow(key), row).taken).toBe(false);
    }
    expect(run.next).not.toHaveBeenCalled();
    expect(run.previous).not.toHaveBeenCalled();
    expect(run.first).not.toHaveBeenCalled();
    expect(run.last).not.toHaveBeenCalled();
    expect(run.remove).not.toHaveBeenCalled();
  });

  // `inbox` is a page scope (shortcuts.md §3.5, SPEC-040 §3 item 3): only the Inbox turns it on,
  // and the Inbox draws no filter bar (inbox-page.test.tsx).
  it('outside the bar, Backspace only deletes in the Inbox, and Delete does nothing', () => {
    const outside = SHORTCUTS.filter(
      (entry) =>
        entry.scope !== 'filter-bar' &&
        entry.keys.length === 1 &&
        (entry.keys[0] === 'Backspace' || entry.keys[0] === 'Delete'),
    );
    expect(outside.map((entry) => [entry.id, entry.scope, entry.keys[0]])).toEqual([
      ['inbox.delete', 'inbox', 'Backspace'],
    ]);
  });

  it('keeps Backspace on a chip from the Inbox, even with its scope on', () => {
    const { commands, press } = setup({ bindings: SHORTCUTS, pageScopes: ['inbox'] });
    const remove = vi.fn();
    const deleteNotification = vi.fn();
    commands.register('filter-bar:remove', { run: remove });
    commands.register('inbox:delete', { run: deleteNotification });
    press(arrow('Backspace'), part);
    expect(remove).toHaveBeenCalledOnce();
    expect(deleteNotification).not.toHaveBeenCalled();
  });

  it('does not act when a text field inside the bar has focus', () => {
    const { press, run } = engineWith();
    const field = element('input', { type: 'text', parent: bar });
    expect(press(arrow('Backspace'), field).taken).toBe(false);
    expect(run.remove).not.toHaveBeenCalled();
  });
});
