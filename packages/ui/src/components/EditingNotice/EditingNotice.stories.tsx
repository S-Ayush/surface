import type { Meta, StoryObj } from '@storybook/react-vite';
import { EditingNotice } from './EditingNotice.js';

const meta = {
  title: 'Components/EditingNotice',
  component: EditingNotice,
} satisfies Meta<typeof EditingNotice>;
export default meta;

type Story = StoryObj<typeof meta>;

export const One: Story = { args: { names: ['Leo'] } };
export const Two: Story = { args: { names: ['Leo', 'Ana'] } };
export const Many: Story = { args: { names: ['Leo', 'Ana', 'Mira'] } };
export const Nobody: Story = { args: { names: [] } };
