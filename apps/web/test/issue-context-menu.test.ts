/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.5 (AC-30 menu half, E22): how the issue and selection commands are drawn in the
// context menu, and that a submenu's choice acts on the menu's ids.
import type { MenuEntry } from '@surface/ui';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { contextTargets } from '../src/command-menu/context-targets.js';
import { AppContext } from '../src/app/context.js';
import {
  duePresets,
  presentIssue,
  propertyOptions,
  useIssueMenuSource,
} from '../src/features/context-menu/issue-menu.js';
import { ENG_DOING, ME } from './issue-list-fixtures.js';
import { IssueApp, issue } from './issue-list-harness.js';

const a = issue();
const b = issue();

const labels = (entries: readonly MenuEntry[]) =>
  entries.flatMap((e) => (e.type === 'separator' || e.type === 'radio' ? [] : [e.label]));

function setup() {
  const app = new IssueApp([a, b]);
  const store = app.readyStore;
  if (store === null) throw new Error('no store');
  return { app, store };
}

describe('issue context menu presentation', () => {
  it('draws the property commands as submenus with short names', () => {
    const { store } = setup();
    for (const [id, label] of [
      ['prop:issue.status', 'Status'],
      ['prop:issue.priority', 'Priority'],
      ['prop:issue.assignee', 'Assignee'],
      ['prop:issue.due-date', 'Due date'],
    ] as const) {
      const shown = presentIssue({ id, title: id }, [a.id], store, ME);
      expect(shown?.label).toBe(label);
      expect(shown?.options?.length).toBeGreaterThan(0);
    }
  });

  it('numbers the status and priority choices', () => {
    const { store } = setup();
    const priorities = propertyOptions(store, ME, [a.id], 'priority');
    expect(priorities.map((e) => (e.type === 'item' ? e.quickKey : null))).toEqual(
      expect.arrayContaining(['0', '1', '2', '3', '4']),
    );
    const [first] = propertyOptions(store, ME, [a.id], 'status');
    expect(first?.type === 'item' ? first.quickKey : null).toBe('1');
  });

  it('sends a status change for the menu target, not another issue', () => {
    const { app, store } = setup();
    const doing = propertyOptions(store, ME, [b.id], 'status').find(
      (e) => e.type === 'item' && e.label === 'In Progress',
    );
    if (doing?.type !== 'item') throw new Error('no In Progress');
    doing.onSelect();
    expect(app.dispatched).toEqual([
      { op: 'issue.update', input: { issue: b.id, status: ENG_DOING } },
    ]);
  });

  it('groups the copies last', () => {
    const { store } = setup();
    const shown = presentIssue({ id: 'issue:copy-id', title: 'Copy IDs' }, [a.id, b.id], store, ME);
    expect(shown?.group).toMatchObject({ label: 'Copy', atEnd: true });
  });

  it('offers project and cycle choices for a selection, with the “none” choice first', () => {
    const { store } = setup();
    expect(labels(propertyOptions(store, ME, [a.id, b.id], 'project'))[0]).toBe('No project');
    expect(labels(propertyOptions(store, ME, [a.id, b.id], 'cycle'))[0]).toBe('No cycle');
  });

  // SPEC-040 §7: the Subscribed tab lists issues the device doesn't hold.
  it('says how many of a selection the menu leaves out because the device lacks them', () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const { app, store } = setup();
    const elsewhere = '0192f0c1-7e5a-7b3c-9d4e-0000000000ee';
    function List() {
      useIssueMenuSource({
        selection: () => [a.id, b.id, elsewhere],
        row: (id) => (id === elsewhere ? { identifier: 'ENG-9', title: 'Away' } : undefined),
      });
      return null;
    }
    const away = [1, 2, 3].map((n) => `0192f0c1-7e5a-7b3c-9d4e-00000000000${n}`);
    function Away() {
      useIssueMenuSource({
        selection: () => away,
        row: () => ({ identifier: 'ENG-9', title: 'Away' }),
      });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => {
      root.render(createElement(AppContext, { value: app }, createElement(List)));
    });
    const target = contextTargets.get('issue')?.describe(a.id, { store });
    expect(target).toMatchObject({
      ids: [a.id, b.id],
      label: '2 issues · 1 not on this device, skipped',
    });
    // Opened on the row the device lacks (the bulk bar opens it on the first selected one): it is
    // counted as skipped, and the menu acts on the ones held.
    const onMissing = contextTargets.get('issue')?.describe(elsewhere, { store });
    expect(onMissing).toMatchObject({
      ids: [a.id, b.id],
      label: '2 issues · 1 not on this device, skipped',
    });
    expect(propertyOptions(store, ME, onMissing?.ids ?? [], 'status').length).toBeGreaterThan(0);
    // Several selected and none held: the clicked one is skipped too.
    act(() => {
      root.render(createElement(AppContext, { value: app }, createElement(Away)));
    });
    expect(contextTargets.get('issue')?.describe(away[0] ?? '', { store })).toMatchObject({
      ids: [away[0]],
      label: 'ENG-9 · 3 not on this device, skipped',
    });
    act(() => {
      root.unmount();
    });
  });

  it('ends this week on Friday', () => {
    // 2026-12-30 is a Wednesday.
    expect(duePresets(new Date(2026, 11, 30)).map((p) => p.value)).toEqual([
      '2026-12-31',
      '2027-01-01',
      '2027-01-06',
    ]);
  });
});
