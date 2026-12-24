// PLAN-020 S13, AC-16 (the row half): display properties show and hide exactly their columns,
// the defaults equal M1's columns, Title is never hidden, narrow rows ignore the set.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ISSUE_ROW_COLUMNS, IssueRow } from '../src/components/IssueRow/IssueRow.js';
import type { IssueRowColumn, IssueRowProps } from '../src/components/IssueRow/IssueRow.js';
import { PlatformProvider } from '../src/platform.js';

const base: IssueRowProps = {
  rowIndex: 2,
  identifier: 'ENG-42',
  title: 'Fix the sync loop',
  priority: 2,
  status: { name: 'In Progress', category: 'started', color: 'amber' },
  labels: [{ id: 'l1', name: 'Bug', color: 'red' }],
  estimate: { label: '3' },
  dueDate: { label: 'Dec 4' },
  project: 'Alpha',
  cycle: 'Cycle 3',
  milestone: 'Beta',
  assignee: { name: 'Ada Lovelace' },
  createdLabel: 'Nov 6',
  updatedLabel: '2h ago',
  updatedTitle: 'Nov 30, 2026, 10:12',
};

const render = (props: Partial<IssueRowProps> = {}) =>
  renderToStaticMarkup(
    <PlatformProvider platform="mac">
      <IssueRow {...base} {...props} />
    </PlatformProvider>,
  );

const cellCount = (html: string) => html.match(/role="gridcell"/g)?.length ?? 0;

/** What each column puts in the markup that no other column does. */
const MARKERS: Record<IssueRowColumn, string> = {
  priority: 'Priority: High',
  id: 'ENG-42',
  status: 'Status: In Progress',
  labels: 'Bug',
  estimate: 'Estimate: 3',
  dueDate: 'Dec 4',
  project: 'Project: Alpha',
  cycle: 'Cycle: Cycle 3',
  milestone: 'Milestone: Beta',
  assignee: 'Assignee: Ada Lovelace',
  createdAt: 'Nov 6',
  updatedAt: '2h ago',
};

describe('IssueRow columns', () => {
  it('renders the M1 row with no columns prop (updated stays off)', () => {
    expect(render()).toBe(render({ columns: DEFAULT_ISSUE_ROW_COLUMNS }));
    expect(render()).not.toContain('2h ago');
    expect(cellCount(render())).toBe(9);
  });

  it('keeps M1 behaviour for a team without estimates and a missing created date', () => {
    const html = render({ estimate: undefined, createdLabel: undefined });
    expect(html).not.toContain('Estimate');
    expect(cellCount(html)).toBe(7);
  });

  it.each(Object.keys(MARKERS) as IssueRowColumn[])(
    'shows %s only when it is a column',
    (column) => {
      const all = Object.keys(MARKERS) as IssueRowColumn[];
      const without = render({ columns: all.filter((c) => c !== column) });
      const only = render({ columns: [column] });
      const full = render({ columns: all });
      expect(full).toContain(MARKERS[column]);
      expect(without).not.toContain(MARKERS[column]);
      expect(only).toContain(MARKERS[column]);
      for (const other of all.filter((c) => c !== column)) {
        // the assignee name is also the aria-label of nothing else, and the id is not in a label
        expect(only, `${column} alone hides ${other}`).not.toContain(MARKERS[other]);
      }
    },
  );

  it('leaves Project, Cycle and Milestone out of the M1 row and shows each name in its own cell', () => {
    for (const column of ['project', 'cycle', 'milestone'] as const) {
      expect(DEFAULT_ISSUE_ROW_COLUMNS).not.toContain(column);
      expect(render()).not.toContain(MARKERS[column]);
      expect(cellCount(render({ columns: [column] }))).toBe(2);
    }
  });

  it('shows an empty cell, not a placeholder, for an issue with no project, cycle or milestone', () => {
    const html = render({
      columns: ['project', 'cycle', 'milestone'],
      project: null,
      cycle: null,
      milestone: null,
    });
    expect(cellCount(html)).toBe(4);
    for (const marker of [MARKERS.project, MARKERS.cycle, MARKERS.milestone]) {
      expect(html).not.toContain(marker);
    }
    expect(html).not.toContain('Set project');
  });

  it('shows the blocked icon with the blockers as its name, whatever the columns are', () => {
    const blocked = 'Blocked by ENG-9 Fix the loop';
    for (const columns of [[], DEFAULT_ISSUE_ROW_COLUMNS] as const) {
      const html = render({ blocked, columns });
      expect(html).toContain(`aria-label="${blocked}"`);
      expect(html).toContain(`title="${blocked}"`);
    }
    expect(render({ blocked, compact: true })).toContain('role="img"');
    expect(render()).not.toContain('Blocked by');
  });

  it('never hides the title, even with no columns', () => {
    const html = render({ columns: [] });
    expect(html).toContain('Fix the sync loop');
    expect(cellCount(html)).toBe(1);
  });

  it('keeps the order of §3.8 whatever the order of the array', () => {
    const shuffled = render({ columns: ['updatedAt', 'assignee', 'id', 'priority'] });
    const sorted = render({ columns: ['priority', 'id', 'assignee', 'updatedAt'] });
    expect(shuffled).toBe(sorted);
    const order = [
      'Priority: High',
      'ENG-42',
      'Fix the sync loop',
      'Assignee: Ada Lovelace',
      '2h ago',
    ];
    const at = order.map((marker) => shuffled.indexOf(marker));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at).not.toContain(-1);
  });

  it('puts the full time of the updated column in a tooltip', () => {
    expect(render({ columns: ['updatedAt'] })).toContain('title="Nov 30, 2026, 10:12"');
  });

  it('hides updated without a label, and estimate without a value, even when they are columns', () => {
    const html = render({
      columns: ['estimate', 'updatedAt'],
      estimate: undefined,
      updatedLabel: undefined,
    });
    expect(cellCount(html)).toBe(1);
  });

  it('shows the narrow set (priority, id, title, status, assignee) whatever the columns say', () => {
    const narrow = render({ compact: true, columns: [] });
    expect(narrow).toBe(render({ compact: true }));
    expect(cellCount(narrow)).toBe(5);
    for (const marker of [MARKERS.priority, MARKERS.id, MARKERS.status, MARKERS.assignee]) {
      expect(narrow).toContain(marker);
    }
    for (const marker of [MARKERS.labels, MARKERS.dueDate, MARKERS.createdAt, MARKERS.updatedAt]) {
      expect(narrow).not.toContain(marker);
    }
  });

  it('shows the number alone when the team key is off, and the whole identifier by default', () => {
    expect(render()).toContain('ENG-42');
    const html = render({ showTeamKey: false });
    expect(html).not.toContain('ENG-42');
    expect(html).toContain('>42<');
  });

  it('carries the row key for the group path', () => {
    expect(render({ rowKey: 'status:s1/issue-1' })).toContain('data-row-key="status:s1/issue-1"');
    expect(render()).not.toContain('data-row-key');
  });
});
