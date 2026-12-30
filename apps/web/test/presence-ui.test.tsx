// @vitest-environment jsdom
// SPEC-045 §3 flow 1, §7, AC-1, AC-11: who is here and who is editing on the issue page.
import type { PresenceUser } from '@surface/sync-client';
import { observable, runInAction } from 'mobx';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FakeApp,
  inAct,
  installDomShims,
  ISSUE_A,
  issueRow,
  mountIssuePage,
  type Mounted,
} from './issue-fixtures.js';

// Rendered with the page's header, so it counts how often the page renders.
const renders = vi.hoisted(() => ({ header: 0 }));
vi.mock('../src/features/favorites/FavoriteButton.js', () => ({
  FavoriteButton: () => {
    renders.header += 1;
    return null;
  },
}));
vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

const LEO = '0192f0c1-7e5a-7b3c-9d4e-0000000000aa';

let page: Mounted | undefined;
beforeAll(() => {
  installDomShims();
});
afterEach(async () => {
  await page?.unmount();
  page = undefined;
});

describe('presence on the issue page', () => {
  it('announces the page, shows who is here, and says once who is editing', async () => {
    const users = observable.box<readonly PresenceUser[]>([], { deep: false });
    const opened: string[] = [];
    const app = new FakeApp({
      issues: [issueRow(ISSUE_A, 42)],
      users: [{ id: LEO, name: 'Leo Park', displayName: 'Leo', email: 'l@x.test', active: true }],
      presence: {
        open: (subject: string) => {
          opened.push(subject);
          return { changed: () => undefined, close: () => undefined };
        },
        users: () => users.get(),
      },
    });
    page = await mountIssuePage({ app, ref: 'ENG-42' });
    expect(opened).toContain(`issue:${ISSUE_A}`);
    const notice = () => document.querySelector('p[aria-live="polite"]')?.textContent;
    expect(notice()).toBe('');
    const before = renders.header;

    await inAct(() => {
      runInAction(() => {
        users.set([{ id: LEO, state: 'viewing' }]);
      });
    });
    expect(document.querySelector('[aria-label="Also here"] [aria-label="Leo"]')).not.toBeNull();
    expect(notice()).toBe('');

    await inAct(() => {
      runInAction(() => {
        users.set([{ id: LEO, state: 'editing' }]);
      });
    });
    expect(document.querySelector('[aria-label="Leo, editing"]')).not.toBeNull();
    expect(notice()).toBe('Leo is editing');
    // Others coming and going don't render the page again.
    expect(renders.header).toBe(before);
  });
});
