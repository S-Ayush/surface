import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { Button } from '../Button/Button.js';
import { Harness } from '../DisplayOptions/DisplayOptions.stories.js';
import type { DisplayLayout } from '../DisplayOptions/DisplayOptions.js';
import { ViewToolbar } from './ViewToolbar.js';

const meta = { title: 'Patterns/ViewToolbar' } satisfies Meta;
export default meta;
type Story = StoryObj;

function Toolbar({ narrow, defaultOpen = false }: { narrow?: boolean; defaultOpen?: boolean }) {
  const [layout, setLayout] = useState<DisplayLayout>('list');
  const [open, setOpen] = useState(defaultOpen);
  return (
    <ViewToolbar
      narrow={narrow}
      layout={layout}
      onLayoutChange={setLayout}
      displayOpen={open}
      onDisplayOpenChange={setOpen}
      filter={
        <Button variant="ghost" size="sm">
          Filter
        </Button>
      }
      displayOptions={<Harness initial={layout} narrow={narrow} />}
    />
  );
}

export const Default: Story = { render: () => <Toolbar /> };
export const Narrow: Story = { render: () => <Toolbar narrow /> };
export const DisplayOpen: Story = { render: () => <Toolbar defaultOpen /> };

/** Esc closes the popover and returns focus to the Display button. */
export const Keyboard: Story = {
  render: () => <Toolbar />,
  play: async ({ canvasElement }) => {
    const display = within(canvasElement).getByRole('button', { name: /Display/ });
    await userEvent.click(display);
    await screen.findByRole('dialog', { name: 'Display options' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(display).toHaveFocus());
  },
};
