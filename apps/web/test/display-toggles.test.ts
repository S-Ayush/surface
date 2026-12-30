// SPEC-020 §3.7, §3.8 and SPEC-021 §3.6: the one-step display commands, and the Updated day of a row.
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { displaySource } from '../src/command-menu/sources/display.js';
import { toRow, type ListLookups } from '../src/features/issues/list-model.js';
import { registerDisplay } from '../src/features/views/active-display.js';
import { displayControls } from '../src/features/views/display-options-model.js';

const ctx: CommandContext = {
  route: '/team/ENG/all',
  target: { kind: 'global' },
  actor: null,
  store: null,
  teams: () => [],
};

let unregister: (() => void) | undefined;
afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const titles = () => displaySource(ctx).map((command) => command.title);

describe('one-step display commands', () => {
  it('turns sub-issues off and offers the other direction next time', () => {
    let state: ViewState = DEFAULT_VIEW_STATE;
    unregister = registerDisplay(() =>
      displayControls(state, 'all', [], (next) => {
        state = next;
      }),
    );
    void displaySource(ctx)
      .find((command) => command.title === 'Hide sub-issues')
      ?.run?.(ctx);
    expect(state.showSubIssues).toBe(false);
    expect(titles()).toContain('Show sub-issues');
  });

  it('offers reset and set as default only where the page can', () => {
    const controls = displayControls(DEFAULT_VIEW_STATE, 'all', [], () => undefined);
    unregister = registerDisplay(() => controls);
    expect(titles()).not.toContain('Reset display options');
    expect(titles()).not.toContain('Set display as default for everyone');
    unregister();
    unregister = registerDisplay(() => ({
      ...controls,
      reset: () => undefined,
      setDefault: () => undefined,
    }));
    expect(titles()).toContain('Reset display options');
    expect(titles()).toContain('Set display as default for everyone');
  });
});

describe('a row’s updated day', () => {
  it('is read from the issue, with the full time for its tooltip', () => {
    const lookups: ListLookups = {
      statuses: [],
      teams: new Map([
        ['t', { key: 'ENG', estimate: { scale: 'off', extended: false, allowZero: false } }],
      ]),
      labels: new Map(),
      users: new Map(),
      today: '2026-12-30',
    };
    const row = toRow(
      {
        id: 'i',
        teamId: 't',
        number: 1,
        title: 'x',
        statusId: 's',
        priority: 0,
        assigneeId: null,
        creatorId: 'u',
        labelIds: [],
        estimate: null,
        dueDate: null,
        archivedAt: null,
        deletedAt: null,
        createdAt: '2026-12-01T12:00:00.000Z',
        updatedAt: '2026-12-20T12:00:00.000Z',
        sortOrder: 'a0',
        completedAt: null,
        canceledAt: null,
      },
      'active',
      lookups,
      new Map([
        ['s', { id: 's', name: 'Todo', category: 'unstarted', position: 'a', color: 'gray' }],
      ]),
    );
    expect(row?.updated?.label).toBe('Dec 20');
    expect(row?.updated?.title).toMatch(/^Updated /);
  });
});
