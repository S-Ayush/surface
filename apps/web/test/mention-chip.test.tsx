// @vitest-environment jsdom
// SPEC-041 §7, AC-2, E-4, E-5: what each chip says, that it changes with what it names, and that
// read mode links it while an inaccessible one is plain text.
import { PRODUCTION_MODELS } from '@surface/domain/model';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ObjectPool } from '../../../packages/sync-client/src/pool.js';
import type { AppModel } from '../src/app/AppModel.js';
import { AppContext } from '../src/app/context.js';
import { cutTitle, MentionChip } from '../src/features/mentions/MentionChip.js';
import { MENTION_IDS, mentionPool } from './mention-fixtures.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const roots: Root[] = [];

function render(node: ReactNode): void {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

/** The one chip that is a link, or that says `text`. */
const link = (text: string) =>
  [...document.querySelectorAll('a')].find((a) => a.textContent === text);

function setup() {
  const pool = mentionPool(new ObjectPool(PRODUCTION_MODELS));
  const app = {
    readyStore: { pool, connection: 'online' },
    session: { userId: MENTION_IDS.ada },
  } as unknown as AppModel;
  const show = (kind: 'user' | 'issue' | 'project' | 'document', id: string, linked = true) =>
    render(
      <AppContext value={app}>
        <MentionChip mention={{ kind, id }} linked={linked} />
      </AppContext>,
    );
  return { pool, show };
}

describe('MentionChip', () => {
  it('shows a person, marks you, and follows a new display name (E-4)', async () => {
    const { pool, show } = setup();
    show('user', MENTION_IDS.ada);
    expect(link('@ada')?.getAttribute('href')).toBe('/profiles/ada');
    expect(link('@ada')?.hasAttribute('data-me')).toBe(true);
    await act(async () => {
      pool.applyBase([
        {
          kind: 'upsert',
          model: 'User',
          row: { id: MENTION_IDS.ada, displayName: 'countess', name: 'Ada Vale', active: true },
        },
      ]);
      await Promise.resolve();
    });
    expect(link('@countess')).toBeDefined();
  });

  it('mutes a deactivated person (E-5)', () => {
    const { show } = setup();
    show('user', MENTION_IDS.gone);
    expect(link('@adrian')?.hasAttribute('data-muted')).toBe(true);
    expect(link('@adrian')?.getAttribute('title')).toBe('Adrian Gone (deactivated)');
  });

  it('shows an issue’s status, identifier and title, and a project’s name', () => {
    const { show } = setup();
    show('issue', MENTION_IDS.issue);
    expect(link('ENG-4 Fix sign-in')?.getAttribute('title')).toBe(
      'ENG-4 Fix sign-in (In Progress)',
    );
    expect(document.querySelector('[aria-label="In Progress"]')).not.toBeNull();
    // What makes a copied part of the chip paste as the chip.
    expect(link('ENG-4 Fix sign-in')?.getAttribute('data-mention-id')).toBe(MENTION_IDS.issue);
    show('project', MENTION_IDS.project);
    expect(link('Adoption')).toBeDefined();
  });

  it('is plain text in the editor, and when there is nothing to see', () => {
    const { show } = setup();
    show('issue', MENTION_IDS.issue, false);
    show('document', MENTION_IDS.issue);
    expect(document.querySelector('a')).toBeNull();
    expect(document.body.textContent).toContain('Inaccessible document');
  });

  it('cuts a long title at 40 characters', () => {
    expect(cutTitle('a'.repeat(40))).toBe('a'.repeat(40));
    expect(cutTitle('a'.repeat(41))).toBe(`${'a'.repeat(40)}…`);
  });
});
