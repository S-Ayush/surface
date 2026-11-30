/**
 * @vitest-environment jsdom
 */
// PLAN-023 S26 (SPEC-023 §3.9): `/new?…` and `/team/:key/new?…` as the shell mounts them.
// AC-20 (the composer opens over the page underneath, prefilled, the address is replaced, nothing
// is created until Create issue, the saved draft is untouched), E20 (an unknown or invisible team),
// E21 (an assignee that doesn't resolve), E22 (the address is replaced), E23 (images and markup),
// E24 (parameters of later milestones), and `next` after sign-in (only paths of this app).
import { overlayManager } from '@surface/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guard, loginFor, safeNext } from '../src/app/guards.js';
import {
  buttonNamed,
  BOB,
  ComposerApp,
  dialogNamed,
  draftRow,
  ENG,
  ENG_TODO,
  LABEL_BUG,
  LABEL_FRONTEND,
  mountComposer,
  titleInput,
  type Mounted,
} from './composer-harness.js';
import { inAct, keydown, setValue } from './issue-fixtures.js';
import { REPLACE_FOR_LINK } from '../src/features/issues/IssuesHost.js';
import { prefillDescription } from '../src/features/issues/prefill.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
  localStorage.clear();
  overlayManager.clear();
  document.body.innerHTML = '';
});

async function openLink(app: ComposerApp, path: string): Promise<Mounted> {
  mounted = await mountComposer(app, path);
  await inAct(() => undefined);
  return mounted;
}

const composer = () => dialogNamed('New issue');
const note = () => composer()?.querySelector('[role="status"]')?.textContent;
const click = (element: Element) =>
  inAct(() => {
    (element as HTMLElement).click();
  });

describe('a pre-filled link opens the composer (AC-20)', () => {
  it('shows the composer over the page underneath, prefilled with every parameter', async () => {
    const app = new ComposerApp();
    const m = await openLink(
      app,
      '/team/ENG/new?title=Fix+login&description=Steps%0A%0A**bold**&status=todo&priority=high&assignee=bob&estimate=3&labels=Bug,Frontend',
    );
    expect(composer()).toBeDefined();
    expect(titleInput().value).toBe('Fix login');
    const pills = [...(composer()?.querySelectorAll('button') ?? [])].map((b) => b.textContent);
    expect(pills.some((t) => t?.startsWith('Status:') && t.includes('Todo'))).toBe(true);
    expect(pills.some((t) => t?.startsWith('Priority:') && t.includes('High'))).toBe(true);
    expect(pills.some((t) => t?.startsWith('Assignee:') && t.includes('Bob'))).toBe(true);
    expect(note()).toBeUndefined();
    // E22: the address is the page underneath, so a reload doesn't open the composer again.
    expect(m.path()).toBe('/team/ENG/issues');
  });

  it('opens from /new in the default team and replaces the address with the home page', async () => {
    const app = new ComposerApp();
    const m = await openLink(app, '/new?title=Hello');
    expect(titleInput().value).toBe('Hello');
    expect(m.path()).toBe('/');
  });

  it('creates nothing on its own: only Create issue does, with the link’s values', async () => {
    const app = new ComposerApp();
    await openLink(
      app,
      '/team/ENG/new?title=Fix&status=todo&priority=high&assignee=bob&estimate=3&labels=Bug,Frontend',
    );
    expect(app.ops()).toEqual([]);
    await click(buttonNamed('Create issue'));
    expect(app.ops()).toEqual(['issue.create']);
    expect(app.dispatched[0]?.input).toMatchObject({
      team: ENG,
      title: 'Fix',
      status: ENG_TODO,
      priority: 2,
      assignee: BOB,
      estimate: 3,
      labels: [LABEL_BUG, LABEL_FRONTEND],
    });
  });

  it('closing it unsaved creates and saves nothing', async () => {
    const app = new ComposerApp();
    await openLink(app, '/new?title=Hello');
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Discard', dialogNamed('Save as draft?')));
    expect(composer()).toBeUndefined();
    expect(app.ops()).toEqual([]);
  });

  it('wins over the team’s saved draft and leaves it alone; Save asks before replacing it (D25)', async () => {
    const saved = draftRow({ teamId: ENG, data: { title: 'Saved before' } });
    const app = new ComposerApp({ drafts: [saved] });
    await openLink(app, '/team/ENG/new?title=From+link');
    expect(titleInput().value).toBe('From link');
    expect(app.drafts.get()).toEqual([saved]);
    expect(app.ops()).toEqual([]);
    await keydown(titleInput(), 'Escape');
    await click(buttonNamed('Save', dialogNamed('Save as draft?')));
    expect(dialogNamed('Replace the ENG draft?')).toBeDefined();
    expect(app.ops()).toEqual([]);
  });

  it('asks before replacing a composer that holds something else', async () => {
    const app = new ComposerApp();
    await openLink(app, '/new?title=First');
    await setValue(titleInput(), 'Typed by hand');
    // A second link arrives (the route again, with its own query).
    const { prefillRequest } = await import('../src/features/issues/prefill.js');
    await inAct(() => {
      prefillRequest.set({ search: '?title=Second', teamKey: undefined });
    });
    expect(dialogNamed(REPLACE_FOR_LINK)).toBeDefined();
    expect(titleInput().value).toBe('Typed by hand');
    await click(buttonNamed('Replace', dialogNamed(REPLACE_FOR_LINK)));
    expect(titleInput().value).toBe('Second');
  });
});

describe('values that do not apply are named under the header', () => {
  it('E21: an assignee and a label that do not resolve are dropped with the note', async () => {
    await openLink(new ComposerApp(), '/new?title=x&assignee=carol&label=flaky');
    expect(note()).toBe('Not applied from the link: assignee "carol", label "flaky".');
  });

  it('E20: a team the user cannot see reads like an unknown one and the default team is used', async () => {
    // SEC is private and the user isn't in it, so it isn't in the replica: the same as ZZZ.
    await openLink(new ComposerApp(), '/team/SEC/new?title=x');
    expect(note()).toBe('Not applied from the link: team "SEC".');
    expect(titleInput().value).toBe('x');
  });

  it('E20: an unknown team key gives the same note', async () => {
    await openLink(new ComposerApp(), '/team/ZZZ/new?title=x');
    expect(note()).toBe('Not applied from the link: team "ZZZ".');
  });

  it('E20: a team parameter that is unknown opens in the default team with the note', async () => {
    await openLink(new ComposerApp(), '/new?team=SEC&title=x');
    expect(note()).toBe('Not applied from the link: team "SEC".');
  });

  it('E24: parameters of later milestones are ignored and named', async () => {
    await openLink(new ComposerApp(), '/new?title=x&cycle=3&template=bug');
    expect(note()).toBe('Not applied from the link: cycle, template.');
  });

  it('a status of another team is dropped like an unknown one', async () => {
    await openLink(new ComposerApp(), '/team/ENG/new?title=x&status=Backlog,');
    expect(note()).toContain('status');
  });
});

describe('text from the link is plain data (E23)', () => {
  it('shows markup in the title as text, and an external image as a link', async () => {
    await openLink(new ComposerApp(), '/new?title=%3Cimg+src%3Dx+onerror%3Dalert(1)%3E');
    expect(titleInput().value).toBe('<img src=x onerror=alert(1)>');
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('turns an external image into a link and drops an uploaded-file image', () => {
    const external = JSON.stringify(prefillDescription('![cat](https://example.com/cat.png)'));
    expect(external).toContain('https://example.com/cat.png');
    expect(external).not.toContain('"type":"image"');
    const file = JSON.stringify(
      prefillDescription('![x](file:0192f0c1-7e5a-7b3c-9d4e-000000000001)'),
    );
    expect(file).not.toContain('"type":"image"');
    expect(file).not.toContain('0192f0c1-7e5a-7b3c-9d4e-000000000001');
  });

  it('keeps a javascript: link out of the description document', () => {
    expect(JSON.stringify(prefillDescription('[x](javascript:alert(1))'))).not.toContain(
      '"href":"javascript:',
    );
  });

  it('an empty or blank description is no description', () => {
    expect(prefillDescription(null)).toBeNull();
    expect(prefillDescription('   ')).toBeNull();
  });
});

describe('signed out: the login page keeps the whole address in next', () => {
  const out = { setupComplete: true, signedIn: false } as const;

  it('sends /new?… to /login with next set to the whole address', () => {
    const path = '/team/ENG/new?title=Fix+login&priority=high';
    expect(guard('signed-in', { path }, out)).toEqual({
      kind: 'redirect',
      to: `/login?next=${encodeURIComponent(path)}`,
    });
    expect(loginFor(path)).toBe(`/login?next=${encodeURIComponent(path)}`);
  });

  it('after sign-in, goes on to the link only when next stays in this app', () => {
    const path = '/new?title=x';
    const signedIn = { setupComplete: true, signedIn: true } as const;
    expect(guard('public', { path: '/login', next: path }, signedIn)).toEqual({
      kind: 'redirect',
      to: path,
    });
    for (const bad of [
      'https://evil.example/new',
      '//evil.example/new?title=x',
      '/\\evil.example',
      'javascript:alert(1)',
      '/new?title=x\nSet-Cookie: a=b',
    ]) {
      expect(safeNext(bad)).toBeNull();
      expect(guard('public', { path: '/login', next: bad }, signedIn)).toEqual({
        kind: 'redirect',
        to: '/',
      });
    }
  });
});
