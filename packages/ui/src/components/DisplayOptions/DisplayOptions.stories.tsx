import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, within, screen } from 'storybook/test';
import { DisplayOptions, type DisplayLayout, type DisplayOptionsProps } from './DisplayOptions.js';

const meta = { title: 'Overlays/DisplayOptions' } satisfies Meta;
export default meta;
type Story = StoryObj;

const GROUPING = [
  { value: 'none', label: 'None' },
  { value: 'status', label: 'Status' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'priority', label: 'Priority' },
];
const ORDERING = [
  { value: 'manual', label: 'Manual' },
  { value: 'updated', label: 'Last updated' },
  { value: 'priority', label: 'Priority' },
];
const COMPLETED = [
  { value: 'all', label: 'All' },
  { value: 'week', label: 'Past week' },
  { value: 'none', label: 'None' },
];
const PROPERTIES = ['Priority', 'ID', 'Status', 'Labels', 'Assignee'].map((label, i) => ({
  id: label.toLowerCase(),
  label,
  shown: i !== 3,
}));

export function Harness({
  initial = 'list',
  ...rest
}: { initial?: DisplayLayout } & Partial<DisplayOptionsProps>) {
  const [layout, setLayout] = useState<DisplayLayout>(initial);
  const [grouping, setGrouping] = useState('status');
  const [ordering, setOrdering] = useState('manual');
  const [reversed, setReversed] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [props, setProps] = useState(PROPERTIES);
  return (
    <DisplayOptions
      layout={layout}
      onLayoutChange={setLayout}
      grouping={{ value: grouping, choices: GROUPING, onChange: setGrouping }}
      subGrouping={{ value: 'none', choices: GROUPING, onChange: fn() }}
      ordering={{ value: ordering, choices: ORDERING, onChange: setOrdering }}
      reversed={reversed}
      onReversedChange={setReversed}
      reverseDisabled={ordering === 'manual'}
      completed={{ value: 'all', choices: COMPLETED, onChange: fn() }}
      showEmpty={{ checked: empty, onCheckedChange: setEmpty }}
      properties={props}
      onPropertyToggle={(id, shown) => {
        setProps((all) => all.map((p) => (p.id === id ? { ...p, shown } : p)));
      }}
      showReset
      onReset={fn()}
      showSetDefault
      onSetDefault={fn()}
      {...rest}
    />
  );
}

export const List: Story = { render: () => <Harness /> };
export const Board: Story = { render: () => <Harness initial="board" /> };
export const Narrow: Story = { render: () => <Harness narrow /> };
export const MyIssues: Story = {
  render: () => <Harness showSetDefault={false} completed={undefined} />,
};

export const Interaction: Story = {
  render: () => <Harness />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const reverse = canvas.getByRole('button', { name: 'Reverse order' });
    await expect(reverse).toHaveAttribute('aria-disabled', 'true');
    const chip = canvas.getByRole('button', { name: 'Show Labels' });
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(chip);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(canvas.getByRole('button', { name: /^Ordering:/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Updated' }));
    await expect(reverse).not.toHaveAttribute('aria-disabled');
    await userEvent.click(canvas.getByRole('radio', { name: 'Board' }));
    await expect(canvas.getByRole('button', { name: /^Columns:/ })).toBeInTheDocument();
    await expect(canvas.getByRole('switch', { name: 'Show empty columns' })).toBeInTheDocument();
  },
};
