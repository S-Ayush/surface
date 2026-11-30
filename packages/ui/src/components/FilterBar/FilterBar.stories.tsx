import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Button } from '../Button/Button.js';
import { FilterChip } from '../FilterChip/FilterChip.js';
import { FilterBar } from './FilterBar.js';

const meta = { title: 'Patterns/FilterBar' } satisfies Meta;
export default meta;
type Story = StoryObj;

const noop = () => undefined;

const chip = (property: string, operator: string, values: string) => (
  <FilterChip
    key={`${property}${values}`}
    name={`${property} ${operator} ${values}`}
    property={property}
    operator={operator}
    values={values}
    onOperatorClick={noop}
    onValuesClick={noop}
    onRemove={noop}
  />
);

export const Default: Story = {
  render: () => (
    <FilterBar
      trailing={
        <Button variant="ghost" size="sm" data-filter-part="">
          Clear
        </Button>
      }
    >
      {chip('Assignee', 'is', 'Ada')}
      {chip('Priority', 'is either of', 'Urgent, High')}
    </FilterBar>
  ),
  play: async ({ canvasElement }) => {
    const bar = within(canvasElement).getByRole('toolbar', { name: 'Filters' });
    await expect(bar).toHaveAttribute('data-shortcut-scope', 'filter-bar');
  },
};

export const ManyChips: Story = {
  render: () => (
    <div style={{ inlineSize: '40rem' }}>
      <FilterBar>
        {Array.from({ length: 14 }, (_, i) => chip(`Labels ${String(i + 1)}`, 'includes', 'Bug'))}
      </FilterBar>
    </div>
  ),
};

export const Narrow: Story = {
  render: () => (
    <div style={{ inlineSize: '23rem' }}>
      <FilterBar narrow>
        {chip('Assignee', 'is', 'Ada')}
        {chip('Status', 'is', 'In Review')}
        {chip('Labels', 'includes', 'Bug')}
      </FilterBar>
    </div>
  ),
};
