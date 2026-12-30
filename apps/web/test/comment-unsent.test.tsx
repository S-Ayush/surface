// @vitest-environment jsdom
// SPEC-040 §7 (PLAN-040 S5): text typed into a reply or a comment edit is still there on coming
// back to the issue. In the Inbox another issue is one click away.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { docOfText } from './comment-editor-fake.js';
import {
  MINE,
  REPLY,
  RESOLVED_REPLY,
  commentRow,
  mountComments,
  uuidOf,
  type World,
} from './comment-harness.js';
import { clearUnsent } from '../src/features/comments/unsent.js';
import { inAct } from './issue-fixtures.js';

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

  it('forgets it on sign out', async () => {
    const page = await reopen();
    await inAct(() =>
      page.host
        .querySelector<HTMLElement>(`article#comment-${REPLY} [aria-label="Reply"]`)
        ?.click(),
    );
    await typeInto(field('Reply'), docOfText('x').type);
    clearUnsent();
    await reopen();

    expect(field('Reply')).toBeNull();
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
