// SPEC-020 §3.5, §3.8, §4.5 (AC-16 card half, AC-24, E26): the server-rendered card. The rendered
// pixel height is checked in the browser by the story `Heights` (`pnpm test:storybook`).
import { readdirSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { cardHeight } from '../src/board-card-height.js';
import {
  BoardCard,
  boardCardChips,
  type BoardCardProps,
} from '../src/components/BoardCard/BoardCard.js';

const render = (props: Partial<BoardCardProps> = {}) =>
  renderToStaticMarkup(<BoardCard identifier="ENG-1" title="A title" {...props} />);
const heightOf = (html: string) => /height:(\d+)px/.exec(html)?.[1];

const status = { name: 'Todo', category: 'unstarted', color: 'gray' } as const;
const labels = [
  { id: 'a', name: 'Bug', color: 'red' },
  { id: 'b', name: 'Web', color: 'blue' },
  { id: 'c', name: 'API', color: 'teal' },
  { id: 'd', name: 'Docs', color: 'amber' },
  { id: 'e', name: 'Perf', color: 'green' },
] as const;

describe('BoardCard height', () => {
  it('is set to exactly cardHeight, for the card with and without chips', () => {
    const bare = render();
    expect(heightOf(bare)).toBe(String(cardHeight({ title: 'A title', chips: [] })));
    const full = {
      status,
      priority: 2,
      labels,
      estimate: { label: '3' },
      dueDate: { label: 'Dec 3' },
    } as const;
    const title = 'word '.repeat(12);
    expect(heightOf(render({ ...full, title }))).toBe(
      String(cardHeight({ title, chips: boardCardChips(full) })),
    );
  });

  it('clamps a title over two lines and keeps the two-line height (E26)', () => {
    const long = 'word '.repeat(500);
    const html = render({ title: long });
    expect(heightOf(html)).toBe(String(cardHeight({ title: 'word '.repeat(12), chips: [] })));
    expect(html).toContain('--title-lines:2');
  });

  it('keeps the same height whether or not there is an assignee', () => {
    expect(heightOf(render({ assignee: { name: 'Ada Lovelace' } }))).toBe(
      heightOf(render({ assignee: null })),
    );
  });
});

describe('BoardCard fields follow the display properties (AC-16)', () => {
  it('shows only the identifier and title when no property is chosen', () => {
    const html = render();
    expect(html).toContain('ENG-1');
    expect(html).toContain('A title');
    expect(html).not.toContain('Status:');
    expect(boardCardChips({})).toEqual([]);
  });

  it('breaks the line it reserves a second row for (SPEC-020 §4.5 item 2)', () => {
    const project = 'Onboarding redo';
    const html = render({ status, project, cycle: project, milestone: project });
    expect(html.match(/<span aria-hidden="true" class="[^"]*"><\/span>/g)).toHaveLength(1);
  });

  it('shows a chip only for a property with a value', () => {
    expect(boardCardChips({ status, priority: 0, estimate: null, dueDate: null })).toEqual([
      { kind: 'status', text: 'Todo' },
    ]);
    const html = render({
      status,
      priority: 3,
      estimate: { label: '5' },
      dueDate: { label: 'Dec 3' },
    });
    for (const text of ['Status: Todo', 'Priority: Medium', 'Estimate: 5', 'Due date: Dec 3']) {
      expect(html).toContain(text);
    }
    expect(render({ status, priority: 0 })).not.toContain('Priority:');
  });

  it('shows three labels and a "+n" chip for the rest', () => {
    const html = render({ labels });
    for (const name of ['Bug', 'Web', 'API']) expect(html).toContain(name);
    expect(html).not.toContain('Docs');
    expect(html).toContain('+2');
  });

  it('reserves the identifier line when the identifier is hidden', () => {
    const shown = render();
    const hidden = render({ showIdentifier: false });
    expect(heightOf(hidden)).toBe(heightOf(shown));
    expect(hidden).toContain('ENG-1');
  });

  it('shows the assignee at the right end and has no interactive children', () => {
    const html = render({
      status,
      labels,
      dueDate: { label: 'Dec 3' },
      assignee: { name: 'Ada Lovelace' },
    });
    expect(html).toContain('AL');
    expect(html).not.toMatch(/<(button|a|input)[\s>]/);
  });
});

describe('BoardCard chip order (SPEC-020 §3.8)', () => {
  const everyChip = {
    status,
    priority: 2,
    labels,
    estimate: { label: '5' },
    dueDate: { label: 'Dec 3' },
    createdLabel: 'Nov 6',
    updatedLabel: 'Nov 30',
  } as const;

  it('lists the chips as priority, status, labels, estimate, due date, created, updated', () => {
    expect(boardCardChips(everyChip).map((chip) => chip.kind)).toEqual([
      'priority',
      'status',
      'label',
      'label',
      'label',
      'label',
      'label',
      'estimate',
      'due',
      'created',
      'updated',
    ]);
  });

  it('draws the chips in the order cardHeight counts them', () => {
    const html = render(everyChip);
    const at = [
      'Priority: High',
      'Status: Todo',
      'Bug',
      'Web',
      'API',
      '+2',
      'Estimate: 5',
      'Due date: Dec 3',
      'Created: Nov 6',
      'Updated: Nov 30',
    ].map((text) => html.indexOf(text));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('says "overdue" to screen readers, and shows only the date', () => {
    const html = render({ dueDate: { label: 'Nov 1', overdue: true } });
    expect(html).toContain('Due date: Nov 1, overdue');
    expect(render({ dueDate: { label: 'Nov 1' } })).not.toContain('overdue');
  });
});

describe('BoardCard states and role', () => {
  it('marks focus, selection and pending, and takes its option role from the column', () => {
    const html = render({
      focused: true,
      selected: true,
      pending: true,
      role: 'option',
      'aria-posinset': 2,
      'aria-setsize': 9,
    });
    expect(html).toContain('data-focus-visible="true"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('data-pending="true"');
    expect(html).toContain('role="option"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-posinset="2"');
  });

  it('draws no focus treatment before the first key press', () => {
    expect(render({ focused: true, showFocus: false })).not.toContain('data-focus-visible');
  });

  it('has a story file (light and dark axe, and the rendered-height check)', () => {
    expect(readdirSync(new URL('../src/components/BoardCard/', import.meta.url))).toContain(
      'BoardCard.stories.tsx',
    );
  });
});

describe('BoardCard planning chips (SPEC-020 §3.8)', () => {
  it('draws the project, cycle and milestone names after the due date, and counts them in the height', () => {
    const planning = { project: 'Alpha', cycle: 'Cycle 3', milestone: 'Beta' } as const;
    const html = render({ dueDate: { label: 'Dec 3' }, ...planning });
    const at = ['Dec 3', 'Project: Alpha', 'Cycle: Cycle 3', 'Milestone: Beta'].map((text) =>
      html.indexOf(text),
    );
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(boardCardChips({ dueDate: { label: 'Dec 3' }, ...planning }).map((c) => c.kind)).toEqual(
      ['due', 'project', 'cycle', 'milestone'],
    );
    expect(heightOf(html)).toBe(
      String(
        cardHeight({
          title: 'A title',
          chips: boardCardChips({ dueDate: { label: 'Dec 3' }, ...planning }),
        }),
      ),
    );
  });

  it('draws nothing for an issue with no project, cycle or milestone', () => {
    const html = render({ project: null, cycle: null, milestone: null });
    expect(html).not.toContain('Project:');
    expect(boardCardChips({ project: null, cycle: null, milestone: null })).toEqual([]);
  });
});

describe('BoardCard blocked icon (SPEC-030 §4.2)', () => {
  it('names the blockers, keeps the height and shows even when the identifier is hidden', () => {
    const blocked = 'Blocked by ENG-9 Fix the loop';
    const plain = render({ dueDate: { label: 'Dec 3' } });
    const withIcon = render({ dueDate: { label: 'Dec 3' }, blocked, showIdentifier: false });
    expect(withIcon).toContain(`aria-label="${blocked}"`);
    expect(heightOf(withIcon)).toBe(heightOf(plain));
    expect(plain).not.toContain('Blocked by');
  });
});
