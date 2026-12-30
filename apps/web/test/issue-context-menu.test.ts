/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.5 (AC-30 menu half, E22): how the issue and selection commands are drawn in the
// context menu, and that a submenu's choice acts on the menu's ids.
import type { MenuEntry } from '@surface/ui';
import { describe, expect, it } from 'vitest';
import {
  duePresets,
  presentIssue,
  propertyOptions,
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

  it('names the copies of a selection in the plural and groups them last', () => {
    const { store } = setup();
    const shown = presentIssue({ id: 'issue:copy-id', title: 'Copy ID' }, [a.id, b.id], store, ME);
    expect(shown?.label).toBe('Copy IDs');
    expect(shown?.group).toMatchObject({ label: 'Copy', atEnd: true });
  });

  it('offers no project or cycle choices for a selection until the bulk pickers have them', () => {
    const { store } = setup();
    expect(labels(propertyOptions(store, ME, [a.id, b.id], 'project'))).toEqual([]);
    expect(labels(propertyOptions(store, ME, [a.id, b.id], 'cycle'))).toEqual([]);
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
