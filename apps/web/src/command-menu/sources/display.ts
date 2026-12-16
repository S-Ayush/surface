// "Group by…", "Sub-group by…", "Order by…" and "Completed issues…" (SPEC-020 §3.7; PLAN-020 S22):
// one sub-page each, over the controls the page's own Display button shows.
import { activeDisplay } from '../../features/views/active-display.js';
import type { DisplayControls } from '../../features/views/display-options-model.js';
import type { Command, CommandSource } from '../model.js';

type Control = {
  readonly value: string;
  readonly choices: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
};

const ROWS: readonly {
  id: string;
  title: string;
  keywords: readonly string[];
  read: (controls: DisplayControls) => Control | undefined;
}[] = [
  { id: 'group-by', title: 'Group by…', keywords: ['grouping'], read: (c) => c.grouping },
  {
    id: 'sub-group-by',
    title: 'Sub-group by…',
    keywords: ['swimlanes'],
    read: (c) => c.subGrouping,
  },
  { id: 'order-by', title: 'Order by…', keywords: ['sort', 'ordering'], read: (c) => c.ordering },
  {
    id: 'completed',
    title: 'Completed issues…',
    keywords: ['done', 'closed'],
    read: (c) => c.completed,
  },
];

/** "Show or hide property…": one row per property, saying what choosing it does. */
const propertyCommand: Command = {
  id: 'display:property',
  title: 'Show or hide property…',
  section: 'settings',
  keywords: ['columns', 'display properties'],
  when: () => activeDisplay() !== null,
  page: () => ({
    title: 'Show or hide property…',
    items: () =>
      (activeDisplay()?.properties ?? []).map((property) => ({
        id: property.id,
        title: `${property.shown ? 'Hide' : 'Show'} ${property.label}`,
        run: () => {
          activeDisplay()?.onPropertyToggle(property.id, !property.shown);
        },
      })),
  }),
};

export const displaySource: CommandSource = () => [
  propertyCommand,
  ...ROWS.map((row): Command => {
    const control = () => {
      const controls = activeDisplay();
      return controls === null ? undefined : row.read(controls);
    };
    return {
      id: `display:${row.id}`,
      title: row.title,
      section: 'settings',
      keywords: row.keywords,
      when: () => control() !== undefined,
      page: () => ({
        title: row.title,
        // Read again when the page renders, so it shows the current choices.
        items: () =>
          (control()?.choices ?? []).map((choice) => ({
            id: choice.value,
            title: choice.label,
            run: () => {
              control()?.onChange(choice.value);
            },
          })),
      }),
    };
  }),
];
