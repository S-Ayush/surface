import type { Meta, StoryObj } from '@storybook/react-vite';
import { VIEW_COLOR_PRESETS } from '@surface/domain';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import panel from '../../stories/panel.module.css';
import type { PickerEmoji } from '../EmojiPicker/model.js';
import { ViewIcon } from './ViewIcon.js';
import { ViewIconPicker } from './ViewIconPicker.js';

const meta = { title: 'Domain/ViewIcon' } satisfies Meta;
export default meta;
type Story = StoryObj;

/** A sample of the bundled data: the picker itself never fetches (SPEC-021 AC-36). */
const SAMPLE: readonly PickerEmoji[] = [
  { unicode: '🚀', label: 'rocket', shortcodes: ['rocket'], group: 5 },
  { unicode: '🎉', label: 'party popper', shortcodes: ['tada'], group: 6 },
  { unicode: '💡', label: 'light bulb', shortcodes: ['bulb'], group: 7 },
];
const loadSample = () => Promise.resolve(SAMPLE);

/** The nine presets, a custom colour that has to move in each theme, an emoji and the default. */
export const Default: Story = {
  render: () => (
    <div style={{ display: 'flex', gap: 'var(--space-12)' }}>
      {VIEW_COLOR_PRESETS.map((hue) => (
        <ViewIcon key={hue} icon="rocket" color={hue} label={hue} />
      ))}
      <ViewIcon icon="bug" color="#fde68a" label="Pale custom" />
      <ViewIcon icon="bug" color="#1e3a8a" label="Dark custom" />
      <ViewIcon icon="🎉" label="Party popper" />
      <ViewIcon icon={null} />
    </div>
  ),
};

function Picker({ icon, color }: { icon: string | null; color: string | null }) {
  const [chosenIcon, setIcon] = useState(icon);
  const [chosenColor, setColor] = useState(color);
  return (
    <div className={panel['panel']}>
      <ViewIconPicker
        icon={chosenIcon}
        color={chosenColor}
        onIconChange={setIcon}
        onColorChange={setColor}
        loadEmoji={loadSample}
      />
    </div>
  );
}

export const Picked: Story = { render: () => <Picker icon="rocket" color="teal" /> };

export const CustomColor: Story = {
  render: () => <Picker icon="bug" color="#3b82f6" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByRole('textbox', { name: 'Custom colour' });
    await userEvent.clear(field);
    await userEvent.type(field, '#3b8');
    await expect(canvas.getByText('Enter a colour like #3b82f6.')).toBeInTheDocument();
  },
};

/** Search narrows the grid; a name picks. */
export const Search: Story = {
  render: () => <Picker icon={null} color={null} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByRole('textbox', { name: 'Search icons' }), 'chart');
    await userEvent.click(canvas.getByRole('button', { name: 'Chart bar' }));
    await expect(canvas.getByRole('button', { name: 'Chart bar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  },
};

/** The Emojis tab lists the bundled set. */
export const Emojis: Story = {
  render: () => <Picker icon="🚀" color={null} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: 'Emojis' }));
    // A pick from an earlier story shows under "Frequently used" too, so take the first match.
    const [popper] = await canvas.findAllByRole('option', { name: 'party popper' });
    if (popper === undefined) throw new Error('The emoji list has no party popper');
    await userEvent.click(popper);
  },
};
