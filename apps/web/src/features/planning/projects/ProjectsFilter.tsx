// The projects list's filter button and chips. A hook: the page places the two nodes in
// different spots and both open one menu.
import { PRIORITIES, PROJECT_STATUSES, PROJECT_STATUS_NAMES } from '@surface/domain';
import { FilterChip, IconButton, Menu, type MenuEntry } from '@surface/ui';
import { ListFilter } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { NO_CONDITIONS, type Conditions } from '../project-conditions.js';
import styles from './projects.module.css';

interface Named {
  readonly id: string;
  readonly name: string;
}

export function useProjectsFilter({
  conditions,
  onChange,
  leads,
  teams,
}: {
  conditions: Conditions;
  onChange: (next: Conditions) => void;
  leads: readonly { id: string; displayName: string }[];
  /** Empty on a team's page: the team is already chosen. */
  teams: readonly Named[];
}): { button: ReactNode; chips: ReactNode; open: () => void; isOpen: boolean } {
  const [open, setOpen] = useState(false);
  const show = () => {
    setOpen(true);
  };
  const single = (
    label: string,
    value: string,
    options: readonly { value: string; label: string }[],
    set: (value: string) => void,
  ): MenuEntry => ({
    type: 'submenu',
    label,
    items: [
      {
        type: 'radio',
        label,
        value,
        options: [{ value: '', label: `Any ${label.toLowerCase()}` }, ...options],
        onValueChange: set,
      },
    ],
  });
  const items: MenuEntry[] = [
    {
      type: 'submenu',
      label: 'Status',
      items: PROJECT_STATUSES.map((status) => ({
        type: 'checkbox',
        label: PROJECT_STATUS_NAMES[status],
        checked: conditions.statuses.includes(status),
        onCheckedChange: (checked) => {
          onChange({
            ...conditions,
            statuses: checked
              ? [...conditions.statuses, status]
              : conditions.statuses.filter((s) => s !== status),
          });
        },
      })),
    },
    single(
      'Lead',
      conditions.lead,
      leads.map((u) => ({ value: u.id, label: u.displayName })),
      (lead) => {
        onChange({ ...conditions, lead });
      },
    ),
    single(
      'Priority',
      conditions.priority,
      PRIORITIES.map((p) => ({ value: String(p.value), label: p.label })),
      (priority) => {
        onChange({ ...conditions, priority });
      },
    ),
    ...(teams.length === 0
      ? []
      : [
          single(
            'Team',
            conditions.team,
            teams.map((t) => ({ value: t.id, label: t.name })),
            (team) => {
              onChange({ ...conditions, team });
            },
          ),
        ]),
  ];

  const chip = (property: string, operator: string, values: string, clear: Partial<Conditions>) => (
    <FilterChip
      key={property}
      name={`${property} ${operator} ${values}`}
      property={property}
      operator={operator}
      values={values}
      onValuesClick={show}
      onRemove={() => {
        onChange({ ...conditions, ...clear });
      }}
    />
  );
  const chips = [
    conditions.statuses.length > 0 &&
      chip(
        'Status',
        conditions.statuses.length > 1 ? 'is either of' : 'is',
        PROJECT_STATUSES.filter((s) => conditions.statuses.includes(s))
          .map((s) => PROJECT_STATUS_NAMES[s])
          .join(', '),
        { statuses: NO_CONDITIONS.statuses },
      ),
    conditions.lead !== '' &&
      chip('Lead', 'is', leads.find((u) => u.id === conditions.lead)?.displayName ?? 'Unknown', {
        lead: '',
      }),
    conditions.priority !== '' &&
      chip(
        'Priority',
        'is',
        PRIORITIES.find((p) => String(p.value) === conditions.priority)?.label ?? 'Unknown',
        { priority: '' },
      ),
    conditions.team !== '' &&
      chip('Team', 'is', teams.find((t) => t.id === conditions.team)?.name ?? 'Unknown', {
        team: '',
      }),
  ];

  return {
    open: show,
    isOpen: open,
    chips,
    button: (
      <Menu
        align="end"
        open={open}
        onOpenChange={setOpen}
        items={items}
        trigger={
          <IconButton
            size="sm"
            className={styles.round}
            aria-label="Filter"
            aria-keyshortcuts="F"
            icon={<ListFilter />}
          />
        }
      />
    ),
  };
}
