import type { Meta, StoryObj } from '@storybook/react-vite';
import { Layers } from 'lucide-react';
import { FavoriteItem } from './FavoriteItem.js';

const meta = { title: 'Domain/FavoriteItem' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => (
    <div style={{ width: 'calc(var(--space-16) * 15)' }}>
      {['Open bugs', 'A favorite with a name far too long to fit in the sidebar'].map((name) => (
        <FavoriteItem
          key={name}
          name={name}
          menu={[{ type: 'item', label: 'Copy URL', onSelect: () => undefined }]}
          onRemove={() => undefined}
        >
          <a href="#favorite">
            <Layers aria-hidden="true" width="16" height="16" /> {name}
          </a>
        </FavoriteItem>
      ))}
    </div>
  ),
};
