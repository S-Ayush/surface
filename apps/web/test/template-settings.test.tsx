/**
 * @vitest-environment jsdom
 */
// PLAN-044 S3 (SPEC-044 §7, AC-1): the template settings pages over a fake store: list, create,
// edit with a status (the update names the team), stale values, leaving with changes, delete and
// duplicate.
import { OverlayProvider, overlayManager } from '@surface/ui';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext } from '../src/app/context.js';
import { TeamTemplateScreen } from '../src/features/templates/settings/TemplateEditorScreen.js';
import { TeamTemplatesScreen } from '../src/features/templates/settings/TemplatesScreen.js';
import { ShellContext } from '../src/shell/ShellContext.js';
import { ShellStore } from '../src/shell/ShellStore.js';
import { ShortcutProvider } from '../src/shortcuts/ShortcutProvider.js';
import {
  buttonNamed,
  ComposerApp,
  dialogNamed,
  ENG,
  ENG_TODO,
  id,
  SEC,
} from './composer-harness.js';
import { inAct, setValue } from './issue-fixtures.js';
import { templateRow } from './template-fixtures.js';

vi.mock('../src/features/comments/editor-host.js', () => import('./comment-editor-fake.js'));

const BUG = templateRow(1, 'Bug report', { title: 'Bug: ' }, { note: 'Broken things' });
const STALE = templateRow(2, 'Stale', { labelIds: ['0192f0c1-7e5a-7b3c-9d4e-000000000999'] });

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  overlayManager.clear();
  document.body.innerHTML = '';
});

async function mount(
  path: string,
  templates: readonly Record<string, unknown>[] = [BUG, STALE],
  options: ConstructorParameters<typeof ComposerApp>[0] = {},
) {
  const app = new ComposerApp({ ...options, templates });
  const root = createRootRoute();
  function useParam(): Record<string, string> {
    return useParams({ strict: false });
  }
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: 'settings/teams/$key/templates',
        component: function List() {
          return <TeamTemplatesScreen params={useParam()} />;
        },
      }),
      createRoute({
        getParentRoute: () => root,
        path: 'settings/teams/$key/templates/$templateId',
        component: function Edit() {
          return <TeamTemplateScreen params={useParam()} />;
        },
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    origin: 'http://localhost',
    isServer: false,
    scrollRestoration: false,
  });
  await router.load();
  const host = document.createElement('div');
  document.body.append(host);
  const mounted = createRoot(host);
  await act(async () => {
    mounted.render(
      <AppContext value={app}>
        <ShellContext value={new ShellStore(null)}>
          <OverlayProvider>
            <ShortcutProvider>
              <RouterProvider router={router} />
            </ShortcutProvider>
          </OverlayProvider>
        </ShellContext>
      </AppContext>,
    );
    await Promise.resolve();
  });
  unmount = () => {
    act(() => {
      mounted.unmount();
    });
  };
  return { app, path: () => router.state.location.pathname };
}

const click = (element: Element) =>
  inAct(() => {
    (element as HTMLElement).click();
  });
const field = (label: string): HTMLInputElement => {
  const found =
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) ??
    [...document.querySelectorAll('label')]
      .filter((l) => l.textContent === label)
      .map((l) => document.getElementById(l.htmlFor) as HTMLInputElement | null)[0];
  if (!found) throw new Error(`no field ${label}`);
  return found;
};
const list = '/settings/teams/ENG/templates';
const editor = (id: string) => `${list}/${id}`;

describe('team template settings', () => {
  it('lists the team’s templates with their notes', async () => {
    await mount(list);
    expect(document.body.textContent).toContain('Bug report');
    expect(document.body.textContent).toContain('Broken things');
  });

  it('creates a template', async () => {
    const { app } = await mount(editor('new'));
    await setValue(field('Name'), 'Chore');
    await click(buttonNamed('Save template'));
    expect(app.dispatched[0]).toMatchObject({
      op: 'template.create',
      input: { team: ENG, name: 'Chore' },
    });
  });

  it('asks for a name', async () => {
    const { app } = await mount(editor('new'));
    await click(buttonNamed('Save template'));
    expect(document.body.textContent).toContain('required');
    expect(app.ops()).toEqual([]);
  });

  it('sends only what changed, and names the team for the status', async () => {
    const { app } = await mount(editor(BUG.id));
    const status = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('Status'),
    );
    if (!status) throw new Error('no status pill');
    await click(status);
    const todo = [...document.querySelectorAll('[role="option"]')].find((o) =>
      o.textContent?.includes('Todo'),
    );
    if (!todo) throw new Error('no Todo');
    await click(todo);
    await click(buttonNamed('Save template'));
    expect(app.dispatched[0]?.input).toEqual({ template: BUG.id, team: ENG, status: ENG_TODO });
  });

  it('shows a deleted label as unknown and removes it on save', async () => {
    const { app } = await mount(editor(STALE.id));
    expect(document.body.textContent).toContain('Unknown label');
    await click(buttonNamed('Save template'));
    expect(app.dispatched[0]?.input).toEqual({ template: STALE.id, team: ENG, labels: [] });
  });

  it('asks before leaving with changes', async () => {
    const { path } = await mount(editor(BUG.id));
    await setValue(field('Name'), 'Renamed');
    await click(buttonNamed('Cancel'));
    expect(dialogNamed('Discard changes to this template?')).toBeDefined();
    expect(path()).toBe(editor(BUG.id));
    await click(buttonNamed('Discard changes'));
    expect(path()).toBe(list);
  });

  it('leaves without asking when nothing changed', async () => {
    const { path } = await mount(editor(BUG.id));
    await click(buttonNamed('Cancel'));
    expect(path()).toBe(list);
  });

  it('duplicates and deletes from the row menu', async () => {
    const { app } = await mount(list, [BUG]);
    const menu = async (item: string) => {
      // A key press while the last menu is still closing is lost.
      await vi.waitFor(() => {
        expect(document.querySelector('[role="menu"]')).toBeNull();
      });
      await inAct(() => {
        buttonNamed('Bug report options').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      // The menu opens and the dialog follows a render or two later, more under load.
      const entry = await vi.waitFor(() => {
        const found = [...document.querySelectorAll('[role="menuitem"]')].find((m) =>
          m.textContent?.startsWith(item),
        );
        if (!found) throw new Error(`no ${item}`);
        return found;
      });
      await click(entry);
    };
    await menu('Duplicate');
    await vi.waitFor(() => {
      expect(app.dispatched).toHaveLength(1);
    });
    expect(app.dispatched[0]).toMatchObject({
      op: 'template.create',
      input: { name: 'Bug report (copy)', title: 'Bug: ' },
    });
    await menu('Delete');
    await click(await vi.waitFor(() => buttonNamed('Delete template')));
    await vi.waitFor(() => {
      expect(app.dispatched).toHaveLength(2);
    });
    expect(app.dispatched[1]).toMatchObject({
      op: 'template.delete',
      input: { template: BUG.id },
    });
  });

  it.each([
    ['trashed', { teamId: ENG, deletedAt: '2026-12-01T00:00:00.000Z' }],
    ['private', { teamId: SEC, deletedAt: null }],
    ['not held here', undefined],
  ])('duplicates a mention of an issue that is %s as plain words, and says so', async (_w, row) => {
    const mention = { type: 'mention', attrs: { kind: 'issue', id: id(950) } };
    const template = templateRow(3, 'Linked', {
      description: { type: 'doc', content: [{ type: 'paragraph', content: [mention] }] },
    });
    const { app } = await mount(list, [template], {
      privateTeam: true,
      issues: row === undefined ? [] : [{ id: id(950), ...row }],
    });
    await inAct(() => {
      buttonNamed('Linked options').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    const entry = [...document.querySelectorAll('[role="menuitem"]')].find((m) =>
      m.textContent?.startsWith('Duplicate'),
    );
    if (!entry) throw new Error('no Duplicate');
    await click(entry);
    expect(JSON.stringify(app.dispatched[0]?.input)).toContain('Inaccessible issue');
    expect(JSON.stringify(app.dispatched[0]?.input)).not.toContain('mention');
    await inAct(() => {
      app.dispatched[0]?.settle({ status: 'confirmed' });
    });
    expect(document.body.textContent).toContain('Duplicated without a mention.');
  });
});
