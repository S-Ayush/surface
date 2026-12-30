/**
 * @vitest-environment jsdom
 */
// PLAN-015 S3, SPEC-015 §3.2, AC-16 (component half): the Automations page offers only 1, 3, 6, 9
// and 12 months; auto-archive defaults to 6 and has no off switch; auto-close is off by default,
// turns on at 6 months, and offers only the team's Canceled-category statuses; every change saves
// at once as one `team.updateAutomations` with only that field; the three parent and sub-issue
// toggles (SPEC-030 §6) follow auto-close's; a
// non-member sees the controls disabled with the reason.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TeamAutomationsScreen } from '../src/features/teams/TeamAutomationsScreen.js';
import { clearToasts, toasts } from './comment-harness.js';
import { ENG, EstimateApp, pageTree, status } from './estimate-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;
window.scrollTo = () => undefined;

let host: HTMLElement;
let root: Root | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  root = undefined;
  host.remove();
});

const CANCELED = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const WONT_DO = '0192f0c1-7e5a-7b3c-9d4e-0000000000c2';
const canceledStatuses = [
  status(WONT_DO, 'Won’t do', 'canceled', 'a1'),
  status(CANCELED, 'Canceled', 'canceled', 'a0'),
];

async function mount(app: EstimateApp, page: () => ReactNode): Promise<void> {
  const tree = await pageTree(app, page);
  root = createRoot(host);
  await act(async () => {
    root?.render(tree);
    await Promise.resolve();
  });
}

const page = () => <TeamAutomationsScreen params={{ key: 'ENG' }} />;
const selects = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter((el) =>
    el.textContent?.includes(', change'),
  );
const switches = () => [...document.querySelectorAll<HTMLElement>('[role="switch"]')];
const selectLabelled = (text: string) =>
  selects().find((el) => el.textContent?.startsWith(`${text}: `));
/** The value a pill shows. */
const shown = (el: HTMLButtonElement | undefined) =>
  [...(el?.querySelectorAll('[aria-hidden="true"]') ?? [])].at(-1)?.textContent;

async function open(el: HTMLButtonElement | undefined): Promise<HTMLElement[]> {
  if (el === undefined) throw new Error('no picker');
  await act(async () => {
    el.click();
    await Promise.resolve();
  });
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}

/** A closing picker gives focus back on the next tick, which would close one opened before it. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));

/** Opens a picker, reads its options and closes it. */
async function optionTexts(el: HTMLButtonElement | undefined): Promise<(string | null)[]> {
  const texts = (await open(el)).map((option) => option.textContent);
  await act(async () => {
    el?.click();
    await Promise.resolve();
  });
  await settle();
  return texts;
}

async function choose(el: HTMLButtonElement | undefined, label: string): Promise<void> {
  const option = (await open(el)).find((item) => item.textContent === label);
  if (option === undefined) throw new Error(`no option ${label}`);
  await act(async () => {
    option.click();
    await Promise.resolve();
  });
  await settle();
}

async function toggleAutoClose(): Promise<void> {
  const el = switches()[0];
  if (el === undefined) throw new Error('no switch');
  await act(async () => {
    el.click();
    await Promise.resolve();
  });
}

const MONTHS = ['1 month', '3 months', '6 months', '9 months', '12 months'];

describe('Settings → Team → Automations (SPEC-015 §3.2)', () => {
  it('offers auto-archive in 1, 3, 6, 9 and 12 months, defaulting to 6, with the spec’s copy and no off switch', async () => {
    await mount(new EstimateApp([ENG], {}, 'member', { statuses: canceledStatuses }), page);
    const archive = selectLabelled('Auto-archive closed items after');
    expect(await optionTexts(archive)).toEqual(MONTHS);
    expect(shown(archive)).toBe('6 months');
    expect(document.body.textContent).toContain(
      'Automatically archive closed issues (completed, canceled, or duplicate) after the selected period. Changes apply within a day.',
    );
    // Auto-close's switch and the three sub-issue ones: auto-archive has none.
    expect(switches()).toHaveLength(4);
  });

  it('describes the auto-archive control with its hint', async () => {
    await mount(new EstimateApp([ENG], {}, 'member', { statuses: canceledStatuses }), page);
    const pill = selectLabelled('Auto-archive closed items after');
    const hint = document.getElementById(pill?.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Automatically archive closed issues');
  });

  it('shows auto-close off by default, with its selects hidden and the sub-issue automations off', async () => {
    await mount(new EstimateApp([ENG], {}, 'member', { statuses: canceledStatuses }), page);
    expect(switches()[0]?.getAttribute('aria-checked')).toBe('false');
    expect(selectLabelled('Close after being stale for')).toBeUndefined();
    expect(selectLabelled('When closing stale issues, set status to')).toBeUndefined();
    expect(switches().map((s) => s.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'false',
      'false',
    ]);
  });

  it('turns auto-close on at 6 months with one team.updateAutomations', async () => {
    const app = new EstimateApp([ENG], {}, 'member', { statuses: canceledStatuses });
    await mount(app, page);
    await toggleAutoClose();
    expect(app.dispatched).toEqual([
      { op: 'team.updateAutomations', input: { team: 'ENG', autoCloseMonths: 6 } },
    ]);
  });

  it('shows the auto-close settings once on: months from the team, and only Canceled statuses, first by position', async () => {
    await mount(
      new EstimateApp([ENG], { autoCloseMonths: 9, autoCloseStatusId: WONT_DO }, 'member', {
        statuses: canceledStatuses,
      }),
      page,
    );
    expect(switches()[0]?.getAttribute('aria-checked')).toBe('true');
    const months = selectLabelled('Close after being stale for');
    expect(await optionTexts(months)).toEqual(MONTHS);
    expect(shown(months)).toBe('9 months');
    const statuses = selectLabelled('When closing stale issues, set status to');
    // Backlog, Todo, In Progress and Done are not offered.
    expect(await optionTexts(statuses)).toEqual(['Canceled', 'Won’t do']);
    expect(shown(statuses)).toBe('Won’t do');
  });

  it('saves each change at once with only its own field', async () => {
    const app = new EstimateApp(
      [ENG],
      { autoCloseMonths: 6, autoCloseStatusId: CANCELED },
      'member',
      { statuses: canceledStatuses },
    );
    await mount(app, page);
    await choose(selectLabelled('Auto-archive closed items after'), '3 months');
    await choose(selectLabelled('Close after being stale for'), '12 months');
    await choose(selectLabelled('When closing stale issues, set status to'), 'Won’t do');
    await toggleAutoClose();
    expect(app.dispatched.map((d) => d.input)).toEqual([
      { team: 'ENG', autoArchiveMonths: 3 },
      { team: 'ENG', autoCloseMonths: 12 },
      { team: 'ENG', autoCloseStatus: WONT_DO },
      { team: 'ENG', autoCloseMonths: null },
    ]);
  });

  it('reports a change the store did not take as a toast, with no inline alert', async () => {
    const app = new EstimateApp([ENG], {}, 'member', { statuses: canceledStatuses });
    app.failure.message = 'That change could not be saved. Try again.';
    await mount(app, page);
    await choose(selectLabelled('Auto-archive closed items after'), '1 month');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(app.dispatched).toEqual([]);
    expect(toasts()).toContain('That change could not be saved. Try again.');
    clearToasts();
  });

  it('cannot turn auto-close on in a team with no Canceled status, and says why', async () => {
    await mount(new EstimateApp([ENG]), page);
    expect(switches()[0]?.hasAttribute('disabled')).toBe(true);
    expect(document.body.textContent).toContain('Auto-close needs a Canceled status.');
  });

  it('disables the controls for a non-member and says who may change them', async () => {
    await mount(
      new EstimateApp([], { autoCloseMonths: 6, autoCloseStatusId: CANCELED }, 'member', {
        statuses: canceledStatuses,
      }),
      page,
    );
    expect(selects().every((s) => s.disabled)).toBe(true);
    expect(switches().every((s) => s.hasAttribute('disabled'))).toBe(true);
    expect(document.body.textContent).toContain(
      'Only members of ENG and Admins can change these settings.',
    );
  });
});
