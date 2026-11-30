/**
 * @vitest-environment jsdom
 */
// PLAN-023 S21 (SPEC-023 §3.7 item 2, §5.3 item 11, AC-17): the directory shows a private team, and
// anyone's membership of it, only to its members. The replica normally never holds such rows for a
// non-member; the directory drops them anyway, so an over-wide replica can't leak one (permissions
// §2, §5 leak checklist). Fixtures run with and without the private team's rows.
import { overlayManager } from '@surface/ui';
import { afterEach, describe, expect, it } from 'vitest';
import { directoryMembers } from '../src/features/directory/model.js';
import { DirectoryApp, mountDirectory, VIEWER, type Mounted } from './directory-harness.js';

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

// React's generated ids differ between mounts.
const markup = () => document.body.innerHTML.replace(/_r_\d+_/g, 'id');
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
