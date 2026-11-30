// PLAN-020 S13: the props of the M1 markup checks (`m1-list-markup.test.tsx`). The expected markup
// in `fixtures/m1-list-markup.json` was rendered from these props by the code of commit 173812f.
import type { GroupHeaderProps } from '../src/components/GroupHeader/GroupHeader.js';
import type { IssueRowProps } from '../src/components/IssueRow/IssueRow.js';

const full: IssueRowProps = {
  rowIndex: 3,
  identifier: 'ENG-42',
  title: 'Fix login redirect after the session expires',
  priority: 2,
  status: { name: 'In Progress', category: 'started', color: 'amber' },
  labels: [
    { id: 'bug', name: 'Bug', color: 'red' },
    { id: 'web', name: 'Web', color: 'blue' },
  ],
  estimate: { label: '3' },
  dueDate: { label: 'Dec 3', overdue: true },
  assignee: { name: 'Ada Lovelace' },
  createdLabel: 'Nov 6',
  focused: true,
  selected: true,
  tabIndex: 0,
  level: 2,
};

const bare: IssueRowProps = {
  rowIndex: 4,
  identifier: 'ENG-…',
  title: 'Pending issue',
  priority: 0,
  status: { name: 'Backlog', category: 'backlog', color: 'gray' },
  pending: true,
};

export const ROW_CASES: Record<string, IssueRowProps> = {
  'every value set': full,
  'optional values missing': bare,
  'compact row': { ...full, compact: true },
  'estimate off-scale, no assignee': {
    ...full,
    estimate: { label: '7', offScale: true },
    assignee: null,
    dueDate: null,
  },
};

export const HEADER_CASES: Record<string, GroupHeaderProps> = {
  'defaults, expanded': {
    name: 'In Progress',
    count: 12,
    collapsed: false,
    onToggle: () => {},
    rowIndex: 1,
  },
  'collapsed with add and focus': {
    name: 'Done',
    count: 1,
    collapsed: true,
    onToggle: () => {},
    onAdd: () => {},
    rowIndex: 2,
    tabIndex: 0,
    focused: true,
  },
};
