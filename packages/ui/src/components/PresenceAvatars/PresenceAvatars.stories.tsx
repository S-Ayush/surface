import type { Meta, StoryObj } from '@storybook/react-vite';
import { PresenceAvatars } from './PresenceAvatars.js';

const people = ['Ana Ruiz', 'Leo Park', 'Mira Shah', 'Noah Kim', 'Ivy Chen', 'Omar Ali'].map(
  (name, i) => ({ id: name, name, editing: i === 1 }),
);

const meta = {
  title: 'Components/PresenceAvatars',
  component: PresenceAvatars,
} satisfies Meta<typeof PresenceAvatars>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Two: Story = { args: { people: people.slice(0, 2) } };
export const Overflow: Story = { args: { people } };
