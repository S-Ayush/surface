import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { PSEUDO_STATES, Row, Stack, StateCell } from '../../stories/helpers.js';
import { Avatar } from '../Avatar/Avatar.js';
import { FilterChip } from './FilterChip.js';

const meta = { title: 'Patterns/FilterChip' } satisfies Meta;
export default meta;
type Story = StoryObj;

const noop = () => undefined;

export const Variants: Story = {
  render: () => (
    <Stack>
      <Row label="Values">
        <FilterChip
          name="Assignee is Ada"
          property="Assignee"
          operator="is"
          values="Ada"
          valuesIcon={<Avatar name="Ada" size={16} />}
          onOperatorClick={noop}
          onValuesClick={noop}
          onRemove={noop}
        />
        <FilterChip
          name="Labels include neither of Bug, Perf"
          property="Labels"
          operator="includes neither of"
          values="Bug, Perf"
          onOperatorClick={noop}
          onValuesClick={noop}
          onRemove={noop}
        />
      </Row>
      <Row label="No operator toggle (title contains)">
        <FilterChip
          name="Title contains login"
          property="Title"
          operator="contains"
          values="login"
          onValuesClick={noop}
          onRemove={noop}
        />
      </Row>
      <Row label="A long value is cut, the full text is its title">
        <FilterChip
          name="Labels include a very long label name that never fits"
          property="Labels"
          operator="includes"
          values="A very long label name that never fits in the chip, Another long name"
          onOperatorClick={noop}
          onValuesClick={noop}
          onRemove={noop}
        />
      </Row>
      <Row label="Advanced filter">
        <FilterChip
          variant="advanced"
          name="Any of 3 conditions"
          summary="Any of 3 conditions"
          onOpen={noop}
          onRemove={noop}
        />
      </Row>
      <Row label="Unreadable (icon and words, not colour alone)">
        <FilterChip
          variant="error"
          name="Assignee is Ada"
          message="This filter can't be read. Remove it."
          onRemove={noop}
        />
      </Row>
      <Row label="Read only (below 768 px)">
        <FilterChip
          readOnly
          name="Status is Todo"
          property="Status"
          operator="is"
          values="Todo"
          onValuesClick={noop}
          onRemove={noop}
        />
      </Row>
    </Stack>
  ),
};

export const States: Story = {
  parameters: PSEUDO_STATES,
  render: () => (
    <Row label="Rest, hover, focus">
      {(['rest', 'hover', 'focus'] as const).map((id) => (
        <StateCell key={id} id={id} label={id}>
          <FilterChip
            name="Priority is High"
            property="Priority"
            operator="is"
            values="High"
            onOperatorClick={noop}
            onValuesClick={noop}
            onRemove={noop}
          />
        </StateCell>
      ))}
    </Row>
  ),
};

/** Each part is a button with a full name; the property is plain text. */
export const Parts: Story = {
  render: function Render() {
    return (
      <FilterChip
        name="Assignee is Ada"
        property="Assignee"
        operator="is"
        values="Ada"
        onOperatorClick={fn()}
        onValuesClick={fn()}
        onRemove={fn()}
      />
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('group', { name: 'Assignee is Ada' })).toBeInTheDocument();
    await userEvent.tab();
    await expect(
      canvas.getByRole('button', { name: 'Assignee is Ada, change operator' }),
    ).toHaveFocus();
    await userEvent.tab();
    await expect(
      canvas.getByRole('button', { name: 'Assignee is Ada, change values' }),
    ).toHaveFocus();
    await userEvent.tab();
    await expect(
      canvas.getByRole('button', { name: 'Remove filter Assignee is Ada' }),
    ).toHaveFocus();
  },
};
