/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.4, §4.4, §7.2 (PLAN-021 S18): the view page, a new view and their dialog.
import { DEFAULT_VIEW_STATE, type Filter } from '@surface/domain';
import { runInAction } from 'mobx';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { EditViewDialog } from '../src/features/views/EditViewDialog.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import { DES, ENG, ME, uuid } from './issue-list-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;

const VIEW = uuid(900);
const all: Filter = { field: 'priority', op: 'eq', value: 0 };
const view = (extra: Record<string, unknown> = {}) => ({
  id: VIEW,
  model: 'issue',
  name: 'Quiet',
  description: '',
  icon: null,
  color: null,
  scope: 'personal',
  teamId: null,
  ownerId: ME,
  creatorId: ME,
  filters: { and: [all] },
  display: DEFAULT_VIEW_STATE,
  ...extra,
});

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
async function open(app: IssueApp, path: string): Promise<Mounted> {
  mounted = await mountLists(app, path);
  await settle();
  return mounted;
}
const run = async (command: 'view:save-as') => {
  await act(async () => {
    mounted?.commands().run(command);
    await Promise.resolve();
  });
  await settle();
};
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const press = async (name: string) => {
  const target = button(name);
  if (target === undefined) throw new Error(`no button ${name}`);
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
  await settle();
};
const createView = async () => {
  const name = document.querySelector<HTMLInputElement>('input[aria-label="Name"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(name, 'N');
    name?.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  await press('Create view');
};
const text = () => document.body.textContent ?? '';
const created = (app: IssueApp) =>
  app.dispatched.filter((d) => d.op === 'view.create').map((d) => d.input) as {
    scope: unknown;
  }[];

describe('the scope a saved copy starts with (§3.4 item 2)', () => {
  it('keeps a personal view personal', async () => {
    const app = new IssueApp([issue()]);
    app.setViews([view()]);
    await open(app, `/view/${VIEW}`);
    await run('view:save-as');
    await createView();
    expect(created(app).map((input) => input.scope)).toEqual(['personal']);
  });

  it('keeps a workspace view in the workspace', async () => {
    const app = new IssueApp([issue()]);
    app.setViews([view({ scope: 'workspace' })]);
    await open(app, `/view/${VIEW}`);
    await run('view:save-as');
    await createView();
    expect(created(app).map((input) => input.scope)).toEqual(['workspace']);
  });
});

describe('a view that cannot be saved (§4.4, §7.2)', () => {
  const desOnly = { and: [{ field: 'team', op: 'in', value: [DES] }] };

  it('refuses a private team in a workspace view before sending', async () => {
    const app = new IssueApp([issue()]);
    app.privateTeams.add(DES);
    app.setViews([view({ scope: 'workspace', filters: desOnly })]);
    await open(app, `/view/${VIEW}`);
    await run('view:save-as');
    await createView();
    expect(text()).toContain("A workspace view can't name DES, a private team.");
    expect(button('Create view')).toBeDefined();
    expect(created(app)).toEqual([]);
  });

  it('keeps the dialog open with the message when the server refuses', async () => {
    const app = new IssueApp([issue()]);
    app.setViews([view()]);
    await open(app, `/view/${VIEW}`);
    await run('view:save-as');
    app.refuseNext = { code: 'INVALID_INPUT', message: 'The owner must be able to see DES.' };
    await createView();
    expect(text()).toContain('The owner must be able to see DES.');
    expect(button('Create view')).toBeDefined();
    expect(text()).not.toContain('This view was deleted or is no longer shared with you.');
  });
});

describe('editing a view (§3.4 item 5, §4.4)', () => {
  const choose = async (label: string) => {
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) =>
      o.textContent?.startsWith(label),
    );
    await act(async () => {
      option?.click();
      await Promise.resolve();
    });
    await settle();
  };

  async function move(app: IssueApp) {
    mounted = await mountLists(
      app,
      '/views',
      <EditViewDialog viewId={VIEW} onClose={() => undefined} />,
    );
    await settle();
    await act(async () => {
      [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.startsWith('Save to'))
        ?.click();
      await Promise.resolve();
    });
    await settle();
    await choose('Design');
    await press('Save view');
  }

  it('refuses a private team whose owner cannot see it', async () => {
    const app = new IssueApp([]);
    app.privateTeams.add(DES);
    app.setViews([view({ scope: 'workspace', ownerId: 'u-bob' })]);
    await move(app);
    expect(text()).toContain('The owner must be able to see DES. Pick a member of DES.');
    expect(app.dispatched).toEqual([]);
  });

  it('refuses a filter the new scope cannot name', async () => {
    const app = new IssueApp([]);
    app.privateTeams.add(ENG);
    app.privateTeams.add(DES);
    app.setViews([view({ filters: { and: [{ field: 'team', op: 'in', value: [ENG] }] } })]);
    await move(app);
    expect(text()).toContain("A team view can't name ENG, a private team.");
    expect(app.dispatched).toEqual([]);
  });
});

describe('saving a view whose filter named something gone (§4.4 item 4)', () => {
  it('sets the bar to what was saved', async () => {
    const app = new IssueApp([issue()]);
    app.setViews([view({ scope: 'workspace' })]);
    const link = btoa(
      JSON.stringify({ and: [{ field: 'labels', op: 'in', value: [uuid(1), uuid(999)] }] }),
    ).replaceAll('=', '');
    await open(app, `/view/${VIEW}?filter=${link}`);
    await press('Save');
    await press('Save');
    const saved = app.dispatched.map((d) => (d.input as { filters: unknown }).filters);
    const kept = { and: [{ field: 'labels', op: 'in', value: [uuid(1)] }] };
    expect(saved).toEqual([kept, kept]);
    expect(text()).not.toContain('2 labels');
  });
});

describe('a view over several teams', () => {
  it('counts issues grouped twice once each', async () => {
    const app = new IssueApp([issue(), issue()]);
    app.setViews([view({ display: { ...DEFAULT_VIEW_STATE, subGrouping: 'priority' } })]);
    await open(app, `/view/${VIEW}`);
    expect(text()).toContain('2 issues');
  });

  it('names the teams it leaves out', async () => {
    const app = new IssueApp([issue()], [ENG]);
    app.setViews([view()]);
    await open(app, `/view/${VIEW}`);
    expect(text()).toContain(
      "Showing issues from your teams: Engineering. Issues from Design aren't included yet.",
    );
  });

  it('can be saved as a new view with Alt+V on /views/new and on a label page', async () => {
    const app = new IssueApp([issue()]);
    app.workspaceLabels = [{ id: uuid(7), name: 'Bug', color: 'red', teamId: null }];
    await open(app, `/views/new`);
    expect(mounted?.commands().isAvailable('view:save-as')).toBe(false);
    await mounted?.navigate(`/label/${uuid(7)}?filter=`);
    await settle();
    expect(text()).toContain('Bug');
    expect(mounted?.commands().isAvailable('view:save-as')).toBe(false);
    await mounted?.unmount();
    const link = btoa(JSON.stringify({ and: [all] })).replaceAll('=', '');
    await open(app, `/label/${uuid(7)}?filter=${link}`);
    expect(mounted?.commands().isAvailable('view:save-as')).toBe(true);
  });
});

describe('a new view', () => {
  it.each([
    ['/views/new', 'workspace'],
    ['/views/new?team=ENG', { team: ENG }],
  ])('at %s is saved to %o', async (path, scope) => {
    const app = new IssueApp([issue()]);
    await open(
      app,
      `${path}${path.includes('?') ? '&' : '?'}filter=${btoa(JSON.stringify({ and: [all] })).replaceAll('=', '')}`,
    );
    await press('Save view');
    await createView();
    expect(created(app).map((input) => input.scope)).toEqual([scope]);
  });

  it('asks before leaving with filters unsaved', async () => {
    const app = new IssueApp([issue()]);
    await open(
      app,
      `/views/new?filter=${btoa(JSON.stringify({ and: [all] })).replaceAll('=', '')}`,
    );
    // The blocker holds the navigation, so it is not awaited.
    await mounted?.leave('/views');
    await settle();
    expect(text()).toContain('Discard this view?');
    await press('Keep editing');
    expect(text()).not.toContain('Discard this view?');
  });
});

describe('a view that is gone (§7.2)', () => {
  it('that was never here does not say it was deleted', async () => {
    await open(new IssueApp([]), `/view/${VIEW}`);
    expect(text()).toContain("This view doesn't exist, or you don't have access to it.");
  });

  it('that is deleted while open says so, and keeps unsaved filters saveable (E6)', async () => {
    const app = new IssueApp([issue()]);
    app.setViews([view({ scope: 'workspace' })]);
    const link = btoa(JSON.stringify({ and: [{ field: 'priority', op: 'eq', value: 1 }] }));
    await open(app, `/view/${VIEW}?filter=${link.replaceAll('=', '')}`);
    await act(async () => {
      app.setViews([]);
      await Promise.resolve();
    });
    await settle();
    expect(text()).toContain('This view was deleted or is no longer shared with you.');
    await run('view:save-as');
    expect(button('Create view')).toBeDefined();
  });
});

describe('a view moved out of reach (§3.4 item 8, E5)', () => {
  it('reads as deleted, and saves unsaved filters as a personal view', async () => {
    const app = new IssueApp([issue()]);
    app.setViews([view({ scope: 'team', teamId: DES })]);
    const link = btoa(
      JSON.stringify({ and: [{ field: 'priority', op: 'eq', value: 1 }] }),
    ).replaceAll('=', '');
    await open(app, `/view/${VIEW}?filter=${link}`);
    await act(async () => {
      runInAction(() => app.lostTeams.add(DES));
      app.setViews([]);
      await Promise.resolve();
    });
    await settle();
    expect(text()).toContain('This view was deleted or is no longer shared with you.');
    await run('view:save-as');
    await createView();
    expect(created(app).at(-1)?.scope).toBe('personal');
  });
});

describe('a workspace label page (AC-29)', () => {
  const LABEL = uuid(7);

  it('shows exactly the issues with the label', async () => {
    const app = new IssueApp([
      issue({ title: 'With it', labelIds: [LABEL] }),
      issue({ title: 'Without it' }),
    ]);
    app.workspaceLabels = [{ id: LABEL, name: 'Bug', color: 'red', teamId: null }];
    await open(app, `/label/${LABEL}`);
    expect(text()).toContain('With it');
    expect(text()).not.toContain('Without it');
  });

  it('says an unknown label does not exist, the same as an invisible one', async () => {
    await open(new IssueApp([issue()]), `/label/${uuid(8)}`);
    expect(text()).toContain("This label doesn't exist, or you don't have access to it.");
  });
});
