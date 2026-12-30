// @vitest-environment jsdom
// SPEC-040 §7 (PLAN-040 S5): text typed into a reply or a comment edit is still there on coming
// back to the issue. In the Inbox another issue is one click away.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IRIS,
  ME,
  MINE,
  REPLY,
  RESOLVED_REPLY,
  body,
  commentRow,
  mountComments,
  uuidOf,
  type World,
} from './comment-harness.js';
import { ISSUE_A, inAct, issueRow } from './issue-fixtures.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
Element.prototype.scrollIntoView = () => undefined;

let world: World | undefined;
afterEach(async () => {
  await world?.unmount();
  world = undefined;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

async function reopen(): Promise<World> {
  await world?.unmount();
  return (world = await mountComments());
}

const field = (label: string) =>
  world?.host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`) ?? null;

async function typeInto(textarea: HTMLTextAreaElement | null, text: string): Promise<void> {
  if (textarea === null) throw new Error('no such box');
  await inAct(() => {
    textarea.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      textarea,
      text,
    );
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('text left in a comment box', () => {
  it('keeps a reply, without taking focus on return', async () => {
    const page = await reopen();
    await inAct(() =>
      page.host
        .querySelector<HTMLElement>(`article#comment-${REPLY} [aria-label="Reply"]`)
        ?.click(),
    );
    await typeInto(field('Reply'), 'Half a thought');
    await reopen();

    expect(field('Reply')?.value).toBe('Half a thought');
    expect(document.activeElement).not.toBe(field('Reply'));
  });

  it('keeps an edit', async () => {
    const page = await reopen();
    const card = page.host.querySelector<HTMLElement>(`article#comment-${MINE}`);
    await inAct(() => card?.focus());
    await inAct(() => world?.registry?.run('comment:edit'));
    await typeInto(field('Edit comment'), 'Rewritten');
    await reopen();

    expect(field('Edit comment')?.value).toBe('Rewritten');
  });

  const reply = async () => {
    const page = await reopen();
    await inAct(() =>
      page.host
        .querySelector<HTMLElement>(`article#comment-${REPLY} [aria-label="Reply"]`)
        ?.click(),
    );
    return page;
  };

  it('is never shown to another user of this device', async () => {
    await reply();
    await typeInto(field('Reply'), 'Only mine');
    await world?.unmount();
    world = await mountComments({ user: IRIS });

    expect(field('Reply')).toBeNull();
    expect(world.host.textContent).not.toContain('Only mine');
  });

  it('is not written once the session is gone', async () => {
    const page = await reply();
    page.endSession();
    await typeInto(field('Reply'), 'Too late');

    expect(Object.keys(window.localStorage)).toEqual([]);
  });

  it('keeps a stored edit when the card mounts with no edit open', async () => {
    const stored = JSON.stringify({ doc: body('Kept'), initial: body('My own comment'), base: 3 });
    const key = `surface.unsent.${ME}.edit:${MINE}`;
    window.localStorage.setItem(key, stored);
    world = await mountComments({
      issue: issueRow(ISSUE_A, 42, { archivedAt: '2026-12-01T00:00:00.000Z' }),
    });
    expect(world.host.querySelector(`article#comment-${MINE}`)).not.toBeNull();
    expect(window.localStorage.getItem(key)).toBe(stored);

    // Kept by another tab after this card mounted: Edit takes it up.
    window.localStorage.clear();
    const page = await reopen();
    window.localStorage.setItem(key, stored);
    await inAct(() => page.host.querySelector<HTMLElement>(`article#comment-${MINE}`)?.focus());
    await inAct(() => world?.registry?.run('comment:edit'));
    expect(window.localStorage.getItem(key)).toBe(stored);
  });
});

describe('the comment the Inbox opens an issue for', () => {
  it('is shown inside its resolved thread, and scrolled to once', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    world = await mountComments({ linked: RESOLVED_REPLY });
    expect(world.host.querySelector(`article#comment-${RESOLVED_REPLY}`)).not.toBeNull();
    const before = scrolled.mock.contexts.filter(
      (element) => (element as Element).id === `comment-${RESOLVED_REPLY}`,
    ).length;
    expect(before).toBe(1);

    await inAct(() => {
      world?.server.comments.push(commentRow(uuidOf(999)));
    });
    expect(
      scrolled.mock.contexts.filter(
        (element) => (element as Element).id === `comment-${RESOLVED_REPLY}`,
      ),
    ).toHaveLength(1);
  });
});
