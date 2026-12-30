// Which display controls a team tab shows, and what each change does to the view state
// (SPEC-020 §3.1; PLAN-020 S19). Every change builds a full `ViewState` for the sender.
import {
  COMPLETED_WINDOWS,
  VIEW_ORDERING_FIELDS,
  VIEW_PROPERTIES,
  sameGrouping,
  type BuiltInTab,
  type ViewState,
} from '@surface/domain';
import type { DisplayOptionsProps } from '@surface/ui';

type Grouping = ViewState['grouping'];

export interface LabelGroupChoice {
  readonly id: string;
  readonly name: string;
}

const PLAIN_GROUPINGS = [
  { value: 'none', label: 'No grouping' },
  { value: 'status', label: 'Status' },
  { value: 'statusType', label: 'Status type' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'priority', label: 'Priority' },
  { value: 'label', label: 'Label' },
  { value: 'project', label: 'Project' },
  { value: 'cycle', label: 'Cycle' },
  { value: 'parent', label: 'Parent issue' },
] as const;

const ORDERING_LABELS: Readonly<Record<(typeof VIEW_ORDERING_FIELDS)[number], string>> = {
  manual: 'Manual',
  title: 'Title',
  status: 'Status',
  priority: 'Priority',
  assignee: 'Assignee',
  createdAt: 'Created',
  updatedAt: 'Updated',
  dueDate: 'Due date',
  estimate: 'Estimate',
};

const COMPLETED_LABELS: Readonly<Record<(typeof COMPLETED_WINDOWS)[number], string>> = {
  all: 'All',
  pastDay: 'Past day',
  pastWeek: 'Past week',
  pastMonth: 'Past month',
  none: 'None',
};

const PROPERTY_LABELS: Readonly<Record<(typeof VIEW_PROPERTIES)[number], string>> = {
  priority: 'Priority',
  id: 'ID',
  status: 'Status',
  labels: 'Labels',
  estimate: 'Estimate',
  dueDate: 'Due date',
  project: 'Project',
  cycle: 'Cycle',
  milestone: 'Milestone',
  assignee: 'Assignee',
  createdAt: 'Created',
  updatedAt: 'Updated',
};

const groupingValue = (grouping: Grouping): string =>
  typeof grouping === 'string' ? grouping : `labelGroup:${grouping.labelGroup.toLowerCase()}`;

/** A team tab holds one team, so Team is not offered as a grouping. */
function groupingsFor(groups: readonly LabelGroupChoice[]) {
  return [
    ...PLAIN_GROUPINGS.map((choice) => ({
      value: choice.value,
      label: choice.label,
      grouping: choice.value,
    })),
    ...groups.map((group) => {
      const grouping: Grouping = { labelGroup: group.id };
      return { value: groupingValue(grouping), label: group.name, grouping };
    }),
  ];
}

export type DisplayControls = Pick<
  DisplayOptionsProps,
  | 'grouping'
  | 'subGrouping'
  | 'ordering'
  | 'reversed'
  | 'onReversedChange'
  | 'reverseDisabled'
  | 'completed'
  | 'showEmpty'
  | 'properties'
  | 'onPropertyToggle'
  | 'subIssues'
> & {
  // For the command menu; the page adds those it can offer (SPEC-020 §3.7, SPEC-021 §3.6).
  readonly groupCount?: { readonly estimate: boolean; readonly toggle: () => void };
  readonly reset?: () => void;
  readonly setDefault?: () => void;
};

export function displayControls(
  state: ViewState,
  tab: BuiltInTab,
  groups: readonly LabelGroupChoice[],
  change: (next: ViewState) => void,
): DisplayControls {
  const all = groupingsFor(groups);
  const find = (value: string) => all.find((choice) => choice.value === value)?.grouping;
  const grouped = state.grouping !== 'none';
  return {
    grouping: {
      value: groupingValue(state.grouping),
      choices: all.map(({ value, label }) => ({ value, label })),
      onChange: (value) => {
        const grouping = find(value);
        if (grouping === undefined) return;
        // A sub-grouping never equals the grouping, and there is none without a grouping.
        const subGrouping =
          grouping === 'none' || sameGrouping(grouping, state.subGrouping)
            ? 'none'
            : state.subGrouping;
        change({ ...state, grouping, subGrouping });
      },
    },
    ...(grouped
      ? {
          subGrouping: {
            value: groupingValue(state.subGrouping),
            choices: all
              .filter(
                (choice) =>
                  choice.grouping === 'none' || !sameGrouping(choice.grouping, state.grouping),
              )
              .map(({ value, label }) => ({ value, label })),
            onChange: (value: string) => {
              const subGrouping = find(value);
              if (subGrouping !== undefined) change({ ...state, subGrouping });
            },
          },
          showEmpty: {
            checked: state.showEmptyGroups[state.layout],
            onCheckedChange: (checked: boolean) => {
              change({
                ...state,
                showEmptyGroups: { ...state.showEmptyGroups, [state.layout]: checked },
              });
            },
          },
        }
      : {}),
    ordering: {
      value: state.ordering.field,
      choices: VIEW_ORDERING_FIELDS.map((field) => ({
        value: field,
        label: ORDERING_LABELS[field],
      })),
      onChange: (value) => {
        const field = VIEW_ORDERING_FIELDS.find((candidate) => candidate === value);
        if (field === undefined) return;
        change({
          ...state,
          ordering: { field, reversed: field === 'manual' ? false : state.ordering.reversed },
        });
      },
    },
    subIssues: {
      checked: state.showSubIssues,
      onCheckedChange: (showSubIssues) => {
        change({ ...state, showSubIssues });
      },
    },
    reversed: state.ordering.reversed,
    reverseDisabled: state.ordering.field === 'manual',
    onReversedChange: (reversed) => {
      change({ ...state, ordering: { ...state.ordering, reversed } });
    },
    // Active and Backlog hold no completed issues.
    ...(tab === 'all'
      ? {
          completed: {
            value: state.completedIssues,
            choices: COMPLETED_WINDOWS.map((window) => ({
              value: window,
              label: COMPLETED_LABELS[window],
            })),
            onChange: (value: string) => {
              const completedIssues = COMPLETED_WINDOWS.find((candidate) => candidate === value);
              if (completedIssues !== undefined) change({ ...state, completedIssues });
            },
          },
        }
      : {}),
    properties: VIEW_PROPERTIES.map((property) => ({
      id: property,
      label: PROPERTY_LABELS[property],
      shown: state.properties.includes(property),
    })),
    onPropertyToggle: (id, shown) => {
      change({
        ...state,
        properties: VIEW_PROPERTIES.filter((property) =>
          property === id ? shown : state.properties.includes(property),
        ),
      });
    },
  };
}
