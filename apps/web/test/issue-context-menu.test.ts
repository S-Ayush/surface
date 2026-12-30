/**
 * @vitest-environment jsdom
 */
// SPEC-022 §3.5 (AC-30 menu half, E22): the entries of the issue and selection context menu, and
// that each acts on the menu's ids.
import type { MenuEntry } from '@surface/ui';
import { describe, expect, it } from 'vitest';
import { duePresets, issueMenu } from '../src/features/context-menu/issue-menu.js';
import { ENG_DOING, ME } from './issue-list-fixtures.js';
import { IssueApp, issue } from './issue-list-harness.js';

const a = issue();
const b = issue();

const labels = (entries: readonly MenuEntry[]) =>
  entries.flatMap((e) => (e.type === 'separator' || e.type === 'radio' ? [] : [e.label]));

const sub = (entries: readonly MenuEntry[], label: string) => {
  const found = entries.find((e) => e.type === 'submenu' && e.label === label);
  if (found?.type !== 'submenu') throw new Error(`no ${label} submenu`);
  return found.items;
};

function menuOf(ids: readonly string[]) {
  const app = new IssueApp([a, b]);
  const store = app.readyStore;
  if (store === null) throw new Error('no store');
  return { app, entries: issueMenu(store, ME, ids) };
}

describe('issue context menu', () => {
  it('lists the single-issue submenus and actions, Delete last', () => {
    const { entries } = menuOf([a.id]);
    const names = labels(entries);
    expect(names).toEqual(
      expect.arrayContaining(['Status', 'Assignee', 'Priority', 'Due date', 'Copy']),
    );
    expect(names.indexOf('Due date')).toBeGreaterThan(names.indexOf('Priority'));
    expect(names.at(-1)).toBe('Delete…');
    expect(labels(sub(entries, 'Copy'))).toContain('Copy git branch name');
  });

  it('sends a status change for the menu target, not another issue', () => {
    const { app, entries } = menuOf([b.id]);
    const doing = sub(entries, 'Status').find(
      (e) => e.type === 'item' && e.label === 'In Progress',
    );
    if (doing?.type !== 'item') throw new Error('no In Progress');
    doing.onSelect();
    expect(app.dispatched).toEqual([
      { op: 'issue.update', input: { issue: b.id, status: ENG_DOING } },
    ]);
  });

  it('on a selection counts the issues and drops the one-issue items', () => {
    const { entries } = menuOf([a.id, b.id]);
    const names = labels(entries);
    expect(names.at(-1)).toBe('Delete 2 issues…');
    expect(names).not.toContain('Rename…');
    expect(names).not.toContain('Move to team…');
    expect(labels(sub(entries, 'Copy'))).toEqual([
      'Copy IDs',
      'Copy URLs',
      'Copy titles',
      'Copy titles as links',
      'Copy issues as Markdown',
      'Copy git branch names',
    ]);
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
