/**
 * @vitest-environment jsdom
 */
// PLAN-023 S21 (SPEC-023 §3.7 items 1 and 2, AC-18): the members directory lists active users from
// the replica with name, display name, email, Admin badge and visible teams, filters locally,
// moves with J/K (members-directory-keys.test.tsx, with Enter), shows "Manage members" to Admins only, and puts
// deactivated users under their own heading.
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  directoryItems,
  directoryMembers,
  filterMembers,
  noMatchText,
} from '../src/features/directory/model.js';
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
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  overlayManager.clear();
  document.body.innerHTML = '';
});

const user = (id: string, name: string, extra: Partial<FakeUser> = {}): FakeUser => ({
  id,
  name,
  displayName: name.toLowerCase(),
  email: `${name.toLowerCase()}@example.com`,
  ...extra,
});

const USERS = [
  user(VIEWER, 'Viola'),
  user('u-zoe', 'Zoe'),
  user('u-ada', 'Ada', { role: 'admin' }),
  user('u-gone', 'Gone', { active: false }),
];
const TEAMS = [
  { id: 't-eng', key: 'ENG' },
  { id: 't-des', key: 'DES' },
];
const MEMBERSHIPS = [
  { teamId: 't-eng', userId: 'u-ada' },
  { teamId: 't-des', userId: 'u-ada' },
  { teamId: 't-eng', userId: VIEWER },
];

const rowFor = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="row"]')].find((row) =>
    row.textContent.includes(name),
  );

async function type(input: HTMLInputElement, text: string): Promise<void> {
  await act(async () => {
    // React tracks the value property; the prototype's setter makes it see the change.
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
const filterInput = () => {
  const input = document.querySelector<HTMLInputElement>('input[type="search"]');
  if (input === null) throw new Error('no filter field');
  return input;
};
describe('the directory model', () => {
  it('sorts active people by name and puts deactivated ones apart', () => {
    const { active, deactivated } = directoryMembers(FULL, TEAMS_ROWS, MEMBERSHIPS, VIEWER);
    expect(active.map((m) => m.name)).toEqual(['Ada', 'Viola', 'Zoe']);
    expect(deactivated.map((m) => m.name)).toEqual(['Gone']);
    expect(active[0]?.teams.map((t) => t.key)).toEqual(['DES', 'ENG']);
    expect(active[0]?.admin).toBe(true);
  });

  it('filters by name, display name and email, ignoring case and a leading @', () => {
    const { active } = directoryMembers(FULL, TEAMS_ROWS, MEMBERSHIPS, VIEWER);
    expect(filterMembers(active, 'ZOE').map((m) => m.name)).toEqual(['Zoe']);
    expect(filterMembers(active, '@ada').map((m) => m.name)).toEqual(['Ada']);
    expect(filterMembers(active, 'viola@example').map((m) => m.name)).toEqual(['Viola']);
    expect(filterMembers(active, '  ').length).toBe(3);
    expect(noMatchText(' nobody ')).toBe('No members match "nobody".');
  });

  it('adds the Deactivated heading only when someone is deactivated', () => {
    const { active, deactivated } = directoryMembers(FULL, TEAMS_ROWS, MEMBERSHIPS, VIEWER);
    expect(directoryItems(active, deactivated).map((i) => i.id)).toEqual([
      'u-ada',
      VIEWER,
      'u-zoe',
      'heading:deactivated',
      'u-gone',
    ]);
    expect(directoryItems(active, []).some((i) => i.kind === 'heading')).toBe(false);
  });
});

const FULL = USERS.map((u) => ({ role: 'member' as const, active: true, ...u }));
const TEAMS_ROWS = TEAMS.map((team) => ({ ...team, color: 'blue' as const, private: false }));

describe('the members page', () => {
  it('lists active users by name with handle, email, Admin badge and team chips', async () => {
    mounted = await mountDirectory(new DirectoryApp(USERS, TEAMS, MEMBERSHIPS));
    const ada = rowFor('Ada');
    expect(ada?.textContent).toContain('@ada');
    expect(ada?.textContent).toContain('ada@example.com');
    expect(ada?.textContent).toContain('Admin');
    expect(ada?.textContent).toContain('Teams: DES, ENG');
    expect(rowFor('Zoe')?.textContent).not.toContain('Admin');
    expect(
      [...document.querySelectorAll('[aria-label="Members"] [role="row"]')].map(
        (row) =>
          row.getAttribute('aria-label') ??
          row.querySelector('[role="img"]')?.getAttribute('aria-label'),
      ),
    ).toEqual(['Ada', 'Viola', 'Zoe', 'Deactivated, 1', 'Gone']);
  });

  it('shows deactivated users under a "Deactivated" heading, with a badge', async () => {
    mounted = await mountDirectory(new DirectoryApp(USERS, TEAMS, MEMBERSHIPS));
    const heading = document.querySelector('[aria-label="Deactivated, 1"]');
    expect(heading).not.toBeNull();
    expect(rowFor('Gone')?.textContent).toContain('Deactivated');
  });

  it('filters locally, and says so when nobody matches', async () => {
    mounted = await mountDirectory(new DirectoryApp(USERS, TEAMS, MEMBERSHIPS));
    await type(filterInput(), 'zoe@');
    expect(rowFor('Zoe')).toBeDefined();
    expect(rowFor('Ada')).toBeUndefined();
    await type(filterInput(), 'nobody');
    expect(document.body.textContent).toContain('No members match "nobody".');
  });

  it('shows Manage members to Admins only, linking to Settings → Members', async () => {
    mounted = await mountDirectory(new DirectoryApp(USERS, TEAMS, MEMBERSHIPS));
    expect(document.body.textContent).not.toContain('Manage members');
    mounted.unmount();
    document.body.innerHTML = '';
    const admins = USERS.map((u) => (u.id === VIEWER ? { ...u, role: 'admin' as const } : u));
    mounted = await mountDirectory(new DirectoryApp(admins, TEAMS, MEMBERSHIPS));
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Manage members',
    );
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.querySelector('[data-testid="settings-members"]')?.textContent).toBe(
      '/settings/members',
    );
  });

  it('follows the replica: a member arriving in a delta shows without a reload', async () => {
    const app = new DirectoryApp(USERS, TEAMS, MEMBERSHIPS);
    mounted = await mountDirectory(app);
    await act(async () => {
      app.setUsers([...USERS, user('u-new', 'Newbie')]);
      await Promise.resolve();
    });
    expect(rowFor('Newbie')).toBeDefined();
  });

  it('shows avatar, name and team chips only below 768 px, by width and not by density', async () => {
    const before: unknown = Reflect.get(window, 'matchMedia');
    Reflect.set(window, 'matchMedia', (query: string) => ({
      matches: query.includes('max-width: 767.98px'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    try {
      mounted = await mountDirectory(new DirectoryApp(USERS, TEAMS, MEMBERSHIPS));
      const ada = rowFor('Ada');
      expect(ada?.hasAttribute('data-compact')).toBe(true);
      expect(ada?.textContent).toContain('Teams: DES, ENG');
      expect(ada?.textContent).not.toContain('Admin');
      expect(rowFor('Gone')?.textContent).not.toContain('Deactivated');
      // The heading is part of the list, not a row's badge, and stays.
      expect(document.querySelector('[aria-label="Deactivated, 1"]')).not.toBeNull();
      expect(ada?.textContent).not.toContain('@ada');
      expect(ada?.textContent).not.toContain('ada@example.com');
    } finally {
      Reflect.set(window, 'matchMedia', before);
    }
  });

  it('shows and hides Manage members as the viewer’s role changes while the page is open', async () => {
    const app = new DirectoryApp(USERS, TEAMS, MEMBERSHIPS);
    mounted = await mountDirectory(app);
    const manage = () =>
      [...document.querySelectorAll('button')].some((b) => b.textContent === 'Manage members');
    expect(manage()).toBe(false);
    await act(async () => {
      app.setUsers(USERS.map((u) => (u.id === VIEWER ? { ...u, role: 'admin' as const } : u)));
      await Promise.resolve();
    });
    expect(manage()).toBe(true);
    await act(async () => {
      app.setUsers(USERS);
      await Promise.resolve();
    });
    expect(manage()).toBe(false);
  });

  it('keeps the focused row, and switches to compact rows, when the window crosses 768 px', async () => {
    const before: unknown = Reflect.get(window, 'matchMedia');
    let narrow = false;
    const listeners = new Set<() => void>();
    Reflect.set(window, 'matchMedia', (query: string) => ({
      get matches() {
        return narrow && query.includes('max-width: 767.98px');
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }));
    try {
      mounted = await mountDirectory(new DirectoryApp(USERS, TEAMS, MEMBERSHIPS));
      expect(document.activeElement?.textContent).toContain('ada@example.com');
      await act(async () => {
        narrow = true;
        listeners.forEach((listener) => {
          listener();
        });
        await Promise.resolve();
      });
      const row = document.activeElement;
      expect(row?.getAttribute('role')).toBe('row');
      expect(row?.textContent).toContain('Ada');
      expect(row?.hasAttribute('data-compact')).toBe(true);
      expect(row?.textContent).not.toContain('ada@example.com');
      await act(async () => {
        narrow = false;
        listeners.forEach((listener) => {
          listener();
        });
        await Promise.resolve();
      });
      expect(document.activeElement?.textContent).toContain('Ada');
      expect(document.activeElement?.textContent).toContain('ada@example.com');
    } finally {
      Reflect.set(window, 'matchMedia', before);
    }
  });
});
