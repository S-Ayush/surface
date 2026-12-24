import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { BulkActionBar, type BulkAction } from './BulkActionBar.js';

const meta = { title: 'Lists/BulkActionBar', parameters: { layout: 'padded' } } satisfies Meta;
export default meta;
type Story = StoryObj;

const onAction = fn();
const ACTIONS: readonly BulkAction[] = [
  { id: 'status', label: 'Status', shortcut: 'S', onAction },
  { id: 'priority', label: 'Priority', shortcut: 'P', onAction },
  { id: 'assignee', label: 'Assignee', shortcut: 'A', onAction },
  { id: 'labels', label: 'Labels', shortcut: 'L', onAction },
  { id: 'dueDate', label: 'Due date', shortcut: 'Shift+D', onAction },
  { id: 'delete', label: 'Delete', shortcut: 'Mod+Backspace', onAction, destructive: true },
];

/** Twelve issues selected: the picker buttons with their key hints, then Delete. */
export const Selection: Story = {
  render: () => (
    <BulkActionBar
      label="Bulk actions for 12 issues"
      summary="12 selected"
      actions={ACTIONS}
      onClear={fn()}
    />
  ),
  play: async ({ canvasElement }) => {
    const bar = within(canvasElement).getByRole('toolbar', { name: 'Bulk actions for 12 issues' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Status' }));
    await expect(onAction).toHaveBeenCalled();
  },
};

/** The archive page holds Restore, and Delete for archived issues only. */
export const Archive: Story = {
  render: () => (
    <BulkActionBar
      label="Bulk actions for 3 issues"
      summary="3 selected"
      actions={[
        { id: 'restore', label: 'Restore', shortcut: '#', onAction },
        { id: 'delete', label: 'Delete', onAction, destructive: true },
      ]}
      onClear={fn()}
    />
  ),
};
