import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import panel from '../../stories/panel.module.css';
import { MemberRow, type MemberRowProps } from './MemberRow.js';

const meta = { title: 'Primitives/MemberRow' } satisfies Meta;
export default meta;
type Args = { onOpen: () => void };
type Story = StoryObj<Args>;

const base: Omit<MemberRowProps, 'rowIndex'> = {
  name: 'Ada Lovelace',
  displayName: 'ada',
  email: 'ada@example.com',
  teams: [
    { id: 'eng', key: 'ENG', color: 'blue' },
    { id: 'des', key: 'DES', color: 'violet' },
  ],
};

function Grid({ children, count }: { children: React.ReactNode; count: number }) {
  return (
    <div role="treegrid" aria-label="Members" aria-rowcount={count} className={panel['listBox']}>
      {children}
    </div>
  );
}

export const Rows: Story = {
  render: () => (
    <Grid count={5}>
      <MemberRow {...base} rowIndex={1} tabIndex={0} admin onOpen={() => {}} />
      <MemberRow
        {...base}
        rowIndex={2}
        name="Grace Hopper"
        displayName="grace"
        email="grace@example.com"
        focused
        onOpen={() => {}}
      />
      <MemberRow
        {...base}
        rowIndex={3}
        name="Alan Turing"
        displayName="alan"
        email="alan@example.com"
        teams={[]}
      />
      <MemberRow
        {...base}
        rowIndex={4}
        name="Many Teams"
        displayName="many"
        email="many@example.com"
        teams={['ENG', 'DES', 'OPS', 'WEB', 'API', 'QA'].map((key) => ({
          id: key,
          key,
          color: 'teal' as const,
        }))}
      />
      <MemberRow {...base} rowIndex={5} name="Former Member" displayName="former" deactivated />
    </Grid>
  ),
};

/** Below 768 px (SPEC-023 §7.3): avatar, name and team chips only (no badges). */
export const Compact: Story = {
  render: () => (
    <div style={{ maxWidth: 375 }}>
      <Grid count={3}>
        <MemberRow {...base} rowIndex={1} compact tabIndex={0} admin />
        <MemberRow {...base} rowIndex={2} compact name="Grace Hopper" displayName="grace" />
        <MemberRow
          {...base}
          rowIndex={3}
          compact
          name="Many Teams"
          teams={['ENG', 'DES', 'OPS', 'WEB'].map((key) => ({
            id: key,
            key,
            color: 'teal' as const,
          }))}
        />
      </Grid>
    </div>
  ),
};

export const Interactions: Story = {
  args: { onOpen: fn() },
  render: (args) => (
    <Grid count={1}>
      <MemberRow {...base} rowIndex={1} tabIndex={0} onOpen={args.onOpen} />
    </Grid>
  ),
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.tab();
    await expect(canvas.getByRole('row')).toHaveFocus();
    await userEvent.click(canvas.getByText('Ada Lovelace'));
    await expect(args.onOpen).toHaveBeenCalledOnce();
  },
};
