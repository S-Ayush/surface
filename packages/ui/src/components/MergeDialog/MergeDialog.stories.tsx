import type { DocNodeJSON } from '@surface/domain';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MergeDialog } from './MergeDialog.js';

const paragraph = (text: string): DocNodeJSON => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

const text = (node: DocNodeJSON): string => node.text ?? (node.content ?? []).map(text).join('');

const meta = {
  title: 'Components/MergeDialog',
  component: MergeDialog,
  args: {
    open: true,
    onOpenChange: () => undefined,
    onSave: () => undefined,
    renderBlocks: (blocks) => blocks.map((block, i) => <p key={i}>{text(block)}</p>),
    parts: [
      { kind: 'merged', blocks: [paragraph('Goal: ship the new checkout.')] },
      {
        kind: 'conflict',
        base: [paragraph('Risks: the old cart.')],
        mine: [paragraph('Risks: the old cart. Clear it on deploy.')],
        theirs: [paragraph('Risks: the old cart. Ask support first.')],
      },
    ],
  },
} satisfies Meta<typeof MergeDialog>;
export default meta;

type Story = StoryObj<typeof meta>;

export const OneChange: Story = {};
export const CannotSave: Story = {
  args: { problem: () => 'Both versions together are too long. Choose what to keep.' },
};
