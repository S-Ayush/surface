import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConflictBanner } from './ConflictBanner.js';

const nothing = () => undefined;

const meta = {
  title: 'Components/ConflictBanner',
  component: ConflictBanner,
  args: { onReview: nothing, onOverwrite: nothing, onDiscard: nothing },
} satisfies Meta<typeof ConflictBanner>;
export default meta;

type Story = StoryObj<typeof meta>;

export const SomeoneElse: Story = {
  args: { message: 'Someone else changed this while you were editing.' },
};
export const TooLong: Story = {
  args: { message: 'Both versions together are too long. Choose what to keep.' },
};
export const NewerVersion: Story = {
  args: { message: 'This was changed by a newer version of Surface. Reload the page to see it.' },
  render: ({ message }) => (
    <ConflictBanner message={message} onCopy={nothing} onDiscard={nothing} />
  ),
};
