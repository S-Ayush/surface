// Display options of the projects list (SPEC-034 §4): grouping, ordering and columns.
import {
  PROJECT_GROUPINGS,
  PROJECT_ORDERING_FIELDS,
  PROJECT_PROPERTIES,
  type ProjectProperty,
  type ProjectViewState,
} from '@surface/domain';
import {
  DisplayOptions,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Switch,
} from '@surface/ui';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useCommand } from '../../../shortcuts/ShortcutProvider.js';
import styles from './projects.module.css';

const GROUPING_NAMES = {
  none: 'No grouping',
  status: 'Status',
  lead: 'Lead',
  priority: 'Priority',
  team: 'Team',
} as const;
const ORDERING_NAMES = {
  name: 'Name',
  status: 'Status',
  priority: 'Priority',
  targetDate: 'Target date',
  updatedAt: 'Last updated',
  createdAt: 'Last created',
} as const;
const PROPERTY_NAMES: Readonly<Record<ProjectProperty, string>> = {
  lead: 'Lead',
  status: 'Status',
  priority: 'Priority',
  targetDate: 'Target date',
  teams: 'Teams',
  progress: 'Progress',
};

export function ProjectsDisplay({
  state,
  onChange,
}: {
  state: ProjectViewState;
  onChange: (next: ProjectViewState) => void;
}) {
  const [open, setOpen] = useState(false);
  useCommand('view:display-options', () => {
    setOpen(true);
  });
  const set = (patch: Partial<ProjectViewState>) => {
    onChange({ ...state, ...patch });
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <IconButton
          size="sm"
          className={styles.round}
          aria-label="Display options"
          icon={<SlidersHorizontal />}
        />
      </PopoverTrigger>
      <PopoverContent aria-label="Display options" align="end">
        <DisplayOptions
          layout="list"
          layoutToggle={false}
          onLayoutChange={() => undefined}
          grouping={{
            value: state.grouping,
            choices: PROJECT_GROUPINGS.map((g) => ({ value: g, label: GROUPING_NAMES[g] })),
            onChange: (value) => {
              const grouping = PROJECT_GROUPINGS.find((g) => g === value);
              if (grouping !== undefined) set({ grouping });
            },
          }}
          ordering={{
            value: state.ordering.field,
            choices: PROJECT_ORDERING_FIELDS.map((f) => ({ value: f, label: ORDERING_NAMES[f] })),
            onChange: (value) => {
              const field = PROJECT_ORDERING_FIELDS.find((f) => f === value);
              if (field !== undefined) set({ ordering: { ...state.ordering, field } });
            },
          }}
          reversed={state.ordering.reversed}
          onReversedChange={(reversed) => {
            set({ ordering: { ...state.ordering, reversed } });
          }}
          {...(state.grouping === 'none'
            ? {}
            : {
                showEmpty: {
                  checked: state.showEmptyGroups,
                  onCheckedChange: (showEmptyGroups: boolean) => {
                    set({ showEmptyGroups });
                  },
                },
              })}
          properties={PROJECT_PROPERTIES.map((id) => ({
            id,
            label: PROPERTY_NAMES[id],
            shown: state.properties.includes(id),
          }))}
          onPropertyToggle={(id, shown) => {
            set({
              properties: PROJECT_PROPERTIES.filter((p) =>
                p === id ? shown : state.properties.includes(p),
              ),
            });
          }}
          footer={
            <Switch
              label="Show completed and canceled"
              checked={state.showClosed}
              onCheckedChange={(showClosed) => {
                set({ showClosed });
              }}
            />
          }
        />
      </PopoverContent>
    </Popover>
  );
}
