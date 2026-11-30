import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { cardHeight } from '../../board-card-height.js';
import styles from './BoardCard.stories.module.css';
import { BoardCard, boardCardChips, type BoardCardProps } from './BoardCard.js';

const meta = { title: 'Primitives/BoardCard' } satisfies Meta;
export default meta;
type Story = StoryObj;

const full: BoardCardProps = {
  identifier: 'ENG-42',
  title: 'Fix login redirect after the session expires',
  status: { name: 'In Progress', category: 'started', color: 'amber' },
  priority: 2,
  labels: [
    { id: 'bug', name: 'Bug', color: 'red' },
    { id: 'web', name: 'Web', color: 'blue' },
  ],
  estimate: { label: '3' },
  dueDate: { label: 'Dec 3' },
  assignee: { name: 'Ada Lovelace' },
};

/** The sample cards: each line count and chip-row count, the bounds included. */
const SAMPLES: readonly { name: string; props: BoardCardProps }[] = [
  { name: 'Minimum', props: { identifier: 'ENG-1', title: 'Short title' } },
  { name: 'Full', props: full },
  {
    name: 'Two title lines',
    props: {
      ...full,
      identifier: 'ENG-2',
      title:
        'Fix the login redirect that sends people back to the sign-in page after the session expires',
      labels: [],
      estimate: null,
      dueDate: null,
    },
  },
  {
    name: 'Maximum',
    props: {
      ...full,
      identifier: 'ENG-3',
      title:
        'Fix the login redirect that sends people back to the sign-in page after the session expires',
      labels: [
        { id: 'a', name: 'Customer-reported', color: 'red' },
        { id: 'b', name: 'Authentication', color: 'blue' },
        { id: 'c', name: 'Regression', color: 'amber' },
        { id: 'd', name: 'Web', color: 'teal' },
      ],
      createdLabel: 'Nov 6',
      updatedLabel: 'Nov 30',
    },
  },
  {
    name: 'Unassigned, hidden id, no chips',
    props: { identifier: 'ENG-4', title: 'Unassigned', showIdentifier: false, assignee: null },
  },
  {
    name: 'Long word',
    props: { identifier: 'ENG-5', title: 'a'.repeat(120), status: full.status },
  },
];

function Column({ cards }: { cards: readonly { name: string; props: BoardCardProps }[] }) {
  return (
    <div className={styles['column']} data-testid="column">
      {cards.map(({ name, props }) => (
        <div
          key={name}
          data-name={name}
          data-expected={cardHeight({ title: props.title, chips: boardCardChips(props) })}
        >
          <BoardCard {...props} />
        </div>
      ))}
    </div>
  );
}

/** Done when (PLAN-020 S15): each card's rendered height equals `cardHeight`. */
export const Heights: Story = {
  render: () => <Column cards={SAMPLES} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const wrappers = canvas.getByTestId('column').children;
    await expect(wrappers.length).toBe(SAMPLES.length);
    for (const wrapper of Array.from(wrappers)) {
      const card = wrapper.firstElementChild;
      if (!(card instanceof HTMLElement)) throw new Error('no card');
      const expected = Number((wrapper as HTMLElement).dataset['expected']);
      await expect(
        card.getBoundingClientRect().height,
        (wrapper as HTMLElement).dataset['name'],
      ).toBe(expected);
    }
  },
};

export const States: Story = {
  render: () => (
    <Column
      cards={[
        { name: 'Focused', props: { ...full, focused: true } },
        { name: 'Selected', props: { ...full, identifier: 'ENG-43', selected: true } },
        { name: 'Pending', props: { ...full, identifier: 'ENG-…', pending: true } },
        {
          name: 'Overdue and off scale',
          props: {
            ...full,
            identifier: 'ENG-44',
            estimate: { label: '7', offScale: true },
            dueDate: { label: 'Nov 1', overdue: true },
          },
        },
      ]}
    />
  ),
};

/**
 * Chips that do not fit two rows: status, three labels called "Customer-reported", a fourth label
 * and an estimate. By the width rule the estimate is cut off. SPEC-020 §3.5 and §4.5 do not say
 * what happens to such chips (undecided, PLAN-020 S15 "As built"), so nothing here asserts it.
 */
export const ChipsThatDoNotFit: Story = {
  render: () => (
    <Column
      cards={[
        {
          name: 'Chips that do not fit',
          props: {
            identifier: 'ENG-6',
            title: 'Five chips and a label too many',
            status: full.status,
            labels: [
              { id: 'a', name: 'Customer-reported', color: 'red' },
              { id: 'b', name: 'Customer-reported', color: 'blue' },
              { id: 'c', name: 'Customer-reported', color: 'amber' },
              { id: 'd', name: 'Web', color: 'teal' },
            ],
            estimate: { label: '3' },
            assignee: full.assignee,
          },
        },
      ]}
    />
  ),
};
