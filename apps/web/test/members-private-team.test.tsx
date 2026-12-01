/**
 * @vitest-environment jsdom
 */
// PLAN-023 S21 (SPEC-023 §3.7 item 2, §5.3 item 11, AC-17): the directory shows a private team, and
// anyone's membership of it, only to its members. The replica normally never holds such rows for a
// non-member; the directory drops them anyway, so an over-wide replica can't leak one (permissions
// §2, §5 leak checklist). Fixtures run with and without the private team's rows.
import { overlayManager } from '@surface/ui';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { directoryMembers } from '../src/features/directory/model.js';
import {
  DirectoryApp,
  mountDirectory,
  VIEWER,
  type FakeTeam,
  type Mounted,
} from './directory-harness.js';
import { markupWithStableIds } from './stable-ids.js';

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

const person = (id: string, name: string) => ({
  id,
  name,
  displayName: name.toLowerCase(),
  email: `${name.toLowerCase()}@example.com`,
});
const USERS = [person(VIEWER, 'Viola'), person('u-ada', 'Ada'), person('u-bob', 'Bob')];
const PUBLIC = { id: 't-eng', key: 'ENG' };
const SECRET = { id: 't-sec', key: 'SECRET', private: true };
const base = [
  { teamId: 't-eng', userId: 'u-ada' },
  { teamId: 't-eng', userId: VIEWER },
];
const secretMemberships = [
  { teamId: 't-sec', userId: 'u-ada' },
  { teamId: 't-sec', userId: 'u-bob' },
];

// React's generated ids differ between mounts (one counter per module), so they are normalised;
// anything else that differs, hidden text and attributes included, fails the comparison. Names and
// keys of the fixtures stay as they are if they ever show up in an id.
const RESERVED = [
  'SECRET',
  'ENG',
  'Viola',
  'Ada',
  'Bob',
  't-sec',
  't-eng',
  'u-ada',
  'u-bob',
  VIEWER,
];
const markup = () => markupWithStableIds(document.body, RESERVED);
const settle = (change: () => void) =>
  act(async () => {
    change();
    await Promise.resolve();
  });
const page = () => document.body.textContent;

describe('the members page and private teams', () => {
  it('never shows a private team the viewer is not in, nor anyone’s membership of it', async () => {
    // Even with the private team's rows in the replica (an over-wide one), nothing shows.
    mounted = await mountDirectory(
      new DirectoryApp(USERS, [PUBLIC, SECRET], [...base, ...secretMemberships]),
    );
    expect(page()).not.toContain('SECRET');
    expect(page()).toContain('Teams: ENG');
  });

  it('shows the same page as when the replica holds none of the private rows', async () => {
    mounted = await mountDirectory(
      new DirectoryApp(USERS, [PUBLIC, SECRET], [...base, ...secretMemberships]),
    );
    const withRows = markup();
    mounted.unmount();
    document.body.innerHTML = '';
    mounted = await mountDirectory(new DirectoryApp(USERS, [PUBLIC], base));
    expect(markup()).toBe(withRows);
  });

  it('shows a private team, and its members, to a member of it', async () => {
    mounted = await mountDirectory(
      new DirectoryApp(
        USERS,
        [PUBLIC, SECRET],
        [...base, ...secretMemberships, { teamId: 't-sec', userId: VIEWER }],
      ),
    );
    expect(page()).toContain('Teams: ENG, SECRET');
  });

  it('drops a membership whose team the replica does not hold', () => {
    const { active } = directoryMembers(
      USERS.map((u) => ({ ...u, role: 'member' as const, active: true })),
      [],
      secretMemberships,
      VIEWER,
    );
    expect(active.every((member) => member.teams.length === 0)).toBe(true);
  });

  it('leaves a person with only private teams showing no teams at all', async () => {
    mounted = await mountDirectory(
      new DirectoryApp(USERS, [PUBLIC, SECRET], [...base, ...secretMemberships]),
    );
    const bob = [...document.querySelectorAll('[role="row"]')].find((row) =>
      row.textContent.includes('Bob'),
    );
    expect(bob?.textContent).not.toContain('Teams:');
  });
});

// Live changes: what the page shows after a delta must equal what a fresh page shows for the
// resulting replica, hidden text included (the markup, not only the visible words).
describe('the members page when private-team access changes live', () => {
  const all = [...base, ...secretMemberships];
  const withViewerIn = [...all, { teamId: 't-sec', userId: VIEWER }];

  async function freshMarkup(teams: FakeTeam[], memberships: typeof all): Promise<string> {
    const fresh = await mountDirectory(new DirectoryApp(USERS, [PUBLIC, ...teams], memberships));
    const html = markup();
    const text = page();
    fresh.unmount();
    document.body.innerHTML = '';
    return `${html}\n${text}`;
  }

  it('shows the private team when the viewer joins it, and nothing of it again when they leave', async () => {
    const app = new DirectoryApp(USERS, [PUBLIC, SECRET], all);
    mounted = await mountDirectory(app);
    expect(page()).not.toContain('SECRET');
    await settle(() => app.setMemberships(withViewerIn));
    expect(page()).toContain('Teams: ENG, SECRET');
    await settle(() => app.setMemberships(all));
    expect(page()).not.toContain('SECRET');
    const live = `${markup()}\n${page()}`;
    mounted.unmount();
    document.body.innerHTML = '';
    mounted = undefined;
    expect(live).toBe(await freshMarkup([SECRET], all));
  });

  it('shows the same page as a fresh one after the viewer joins', async () => {
    const app = new DirectoryApp(USERS, [PUBLIC, SECRET], all);
    mounted = await mountDirectory(app);
    await settle(() => app.setMemberships(withViewerIn));
    const live = `${markup()}\n${page()}`;
    mounted.unmount();
    document.body.innerHTML = '';
    mounted = undefined;
    expect(live).toBe(await freshMarkup([SECRET], withViewerIn));
  });

  it('hides a team from everyone who is not in it the moment it becomes private', async () => {
    const open = { ...SECRET, private: false };
    const app = new DirectoryApp(USERS, [PUBLIC, open], all);
    mounted = await mountDirectory(app);
    expect(page()).toContain('Teams: ENG, SECRET');
    await settle(() => app.setTeams([PUBLIC, SECRET]));
    expect(page()).not.toContain('SECRET');
    const live = `${markup()}\n${page()}`;
    mounted.unmount();
    document.body.innerHTML = '';
    mounted = undefined;
    expect(live).toBe(await freshMarkup([SECRET], all));
  });

  it('keeps a private team the viewer is in when it becomes private', async () => {
    const open = { ...SECRET, private: false };
    const app = new DirectoryApp(USERS, [PUBLIC, open], withViewerIn);
    mounted = await mountDirectory(app);
    await settle(() => app.setTeams([PUBLIC, SECRET]));
    expect(page()).toContain('Teams: ENG, SECRET');
  });

  it('shows nothing of a private team after the replica reloads without the viewer in it', async () => {
    const app = new DirectoryApp(USERS, [PUBLIC, SECRET], withViewerIn);
    mounted = await mountDirectory(app);
    expect(page()).toContain('Teams: ENG, SECRET');
    // The replica is dropped and loaded again (a re-bootstrap) after the viewer was removed.
    await settle(() => {
      app.setReady(false);
    });
    await settle(() => {
      app.setMemberships(all);
    });
    await settle(() => {
      app.setReady(true);
    });
    expect(page()).not.toContain('SECRET');
    const live = `${markup()}\n${page()}`;
    mounted.unmount();
    document.body.innerHTML = '';
    mounted = undefined;
    expect(live).toBe(await freshMarkup([SECRET], all));
  });
});
