// PLAN-021 S13, AC-4 (multi-team values), D13 (ids fixed when the chip is built) and the "unknown"
// text (§3.3 item 3, E1). A private team the user isn't in has no row in the replica, so it can't
// appear in a choice, a count or a message.
import type { Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  assigneeChoices,
  chipFromChoices,
  chipText,
  choicesFor,
  creatorChoices,
  customDateValue,
  keptValues,
  labelChoices,
  statusChoices,
  teamChoices,
  type FilterLookups,
} from '../src/features/filters/filter-values.js';
import {
  BOB,
  BUG,
  DEFECT,
  DES,
  DES_BUG,
  DES_REVIEW,
  ENG,
  ENG_REVIEW,
  FEATURE,
  GONE,
  LOOKUPS,
  ME,
  PERF,
} from './filter-fixtures.js';

describe('AC-4: a status or label chosen by name stores every same-named id', () => {
  it('a status name shared by two teams is one choice holding both ids', () => {
    const choices = statusChoices(LOOKUPS, [ENG, DES]);
    const review = choices.find((c) => c.label === 'In Review');
    expect(review?.values).toEqual([ENG_REVIEW, DES_REVIEW]);
    expect(choices.filter((c) => c.label === 'In Review')).toHaveLength(1);
  });

  it('on one team the choice holds that team’s id only', () => {
    const review = statusChoices(LOOKUPS, [ENG]).find((c) => c.label === 'In Review');
    expect(review?.values).toEqual([ENG_REVIEW]);
  });

  it('a label name shared by two teams is one choice holding both ids', () => {
    const bug = labelChoices(LOOKUPS, [ENG, DES]).find((c) => c.label === 'Bug');
    expect(bug?.values).toEqual([BUG, DES_BUG]);
  });

  it('a label group stores its labels’ ids', () => {
    const group = labelChoices(LOOKUPS, [ENG]).find((c) => c.id === 'label-group:Type');
    expect(group?.values).toEqual([FEATURE, DEFECT]);
  });

  it('offers "No labels" and lists workspace labels', () => {
    const choices = labelChoices(LOOKUPS, [ENG]);
    expect(choices[0]).toMatchObject({ label: 'No labels', noValue: true, values: [] });
    expect(choices.find((c) => c.label === 'Perf')?.values).toEqual([PERF]);
  });

  it('the ids are fixed when the chip is built: a later team’s label is not in it', () => {
    const choices = labelChoices(LOOKUPS, [ENG, DES]);
    const bug = choices.filter((c) => c.label === 'Bug');
    const chip = chipFromChoices('labels', bug, choices);
    const later: FilterLookups = {
      ...LOOKUPS,
      labels: [
        ...LOOKUPS.labels,
        {
          id: 'new-label',
          teamId: DES,
          name: 'Bug',
          color: 'red',
          parentId: null,
          isGroup: false,
          archived: false,
        },
      ],
    };
    expect(chip).toMatchObject({ values: [BUG, DES_BUG] });
    // Reading the chip with later lookups doesn't add the new label's id.
    expect(chipText(chip as Chip, later).values).toBe('Bug');
    expect((chip as Extract<Chip, { kind: 'values' }>).values).not.toContain('new-label');
  });
});

describe('what the menu offers', () => {
  it('Assignee: No assignee, Me, then active users only', () => {
    const labels = assigneeChoices(LOOKUPS).map((c) => c.label);
    expect(labels).toEqual(['No assignee', 'Me', 'Bob']);
  });

  it('Created by: Me and every user, deactivated ones included', () => {
    const labels = creatorChoices(LOOKUPS).map((c) => c.label);
    expect(labels).toEqual(['Me', 'Bob', 'Gus']);
  });

  it('Me is stored as `me`', () => {
    const me = assigneeChoices(LOOKUPS).find((c) => c.label === 'Me');
    expect(me?.values).toEqual(['me']);
  });

  it('a team the replica doesn’t hold (a private team) is in no choice', () => {
    const without: FilterLookups = {
      ...LOOKUPS,
      teams: LOOKUPS.teams.filter((t) => t.id !== DES),
      statuses: LOOKUPS.statuses.filter((s) => s.teamId !== DES),
      labels: LOOKUPS.labels.filter((l) => l.id !== DES_BUG),
    };
    // Even a view that still lists DES among its teams offers nothing of it.
    expect(teamChoices(without, [ENG, DES]).map((c) => c.label)).toEqual(['ENG']);
    expect(statusChoices(without, [ENG, DES]).flatMap((c) => c.values)).not.toContain(DES_REVIEW);
    expect(labelChoices(without, [ENG, DES]).flatMap((c) => c.values)).not.toContain(DES_BUG);
  });

  it('choicesFor returns nothing for a date or title property', () => {
    expect(choicesFor('title', LOOKUPS, [ENG])).toEqual([]);
    expect(choicesFor('createdAt', LOOKUPS, [ENG])).toEqual([]);
  });
});

describe('reading a chip', () => {
  const chip = (
    values: string[],
    field: 'labels' | 'status' | 'team' | 'assignee' = 'labels',
  ): Chip => ({
    kind: 'values',
    field,
    negate: false,
    noValue: false,
    values,
  });

  it('reads names from the replica each time', () => {
    expect(chipText(chip([BUG]), LOOKUPS)).toMatchObject({
      name: 'Labels includes Bug',
      unknown: false,
    });
    const renamed: FilterLookups = {
      ...LOOKUPS,
      labels: LOOKUPS.labels.map((l) => (l.id === BUG ? { ...l, name: 'Defect!' } : l)),
    };
    expect(chipText(chip([BUG]), renamed).values).toBe('Defect!');
  });

  it('an id that can’t be found reads "Unknown …", never an older name (E1, E20)', () => {
    const gone = 'missing-id';
    expect(chipText(chip([gone]), LOOKUPS)).toMatchObject({
      values: 'Unknown label',
      unknown: true,
    });
    expect(chipText(chip([gone], 'status'), LOOKUPS).values).toBe('Unknown status');
    expect(chipText(chip([gone], 'team'), LOOKUPS).values).toBe('Unknown team');
    expect(chipText(chip([gone], 'assignee'), LOOKUPS).values).toBe('Unknown user');
  });

  it('a team that turns private (its rows leave the replica) reads "Unknown team"', () => {
    const left: FilterLookups = { ...LOOKUPS, teams: LOOKUPS.teams.filter((t) => t.id !== DES) };
    expect(chipText(chip([DES], 'team'), LOOKUPS).values).toBe('DES');
    const after = chipText(chip([DES], 'team'), left);
    expect(after.values).toBe('Unknown team');
    expect(after.name).not.toContain('DES');
    expect(after.name).not.toContain('Design');
  });

  it('a user who left the replica reads "Unknown user"', () => {
    const left: FilterLookups = { ...LOOKUPS, users: LOOKUPS.users.filter((u) => u.id !== BOB) };
    expect(chipText(chip([BOB], 'assignee'), left).values).toBe('Unknown user');
  });

  it('lists a name once when several ids share it', () => {
    expect(chipText(chip([BUG, DES_BUG]), LOOKUPS).values).toBe('Bug');
  });

  it('"No assignee" with other values reads in order', () => {
    const text = chipText(
      { kind: 'values', field: 'assignee', negate: false, noValue: true, values: ['me'] },
      LOOKUPS,
    );
    expect(text).toMatchObject({ values: 'No assignee, Me', operator: 'is either of' });
  });
});

describe('editing keeps what the user did not touch', () => {
  it('keeps ids no choice covers (an archived label) when values change', () => {
    const choices = labelChoices(LOOKUPS, [ENG]);
    const previous: Chip = {
      kind: 'values',
      field: 'labels',
      negate: true,
      noValue: false,
      values: ['archived-label', BUG],
    };
    expect(keptValues(previous, choices)).toEqual(['archived-label']);
    const perf = choices.filter((c) => c.label === 'Perf');
    expect(chipFromChoices('labels', perf, choices, previous)).toMatchObject({
      negate: true,
      values: [PERF, 'archived-label'],
    });
  });

  it('picking nothing builds no chip, so no unfinished chip exists', () => {
    const choices = statusChoices(LOOKUPS, [ENG]);
    expect(chipFromChoices('status', [], choices)).toBeUndefined();
  });

  it('"No assignee" alone is a finished chip', () => {
    const none = assigneeChoices(LOOKUPS).filter((c) => c.noValue === true);
    expect(chipFromChoices('assignee', none, assigneeChoices(LOOKUPS))).toMatchObject({
      noValue: true,
      values: [],
    });
  });
});

describe('label choice ids', () => {
  const label = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    teamId: ENG,
    name,
    color: 'gray',
    parentId: null,
    isGroup: false,
    archived: false,
    ...extra,
  });

  it('never repeat for group "a:b" with "c" and group "a" with "b:c"', () => {
    const lookups = {
      ...LOOKUPS,
      labels: [
        label('g1', 'a:b', { isGroup: true }),
        label('l1', 'c', { parentId: 'g1' }),
        label('g2', 'a', { isGroup: true }),
        label('l2', 'b:c', { parentId: 'g2' }),
      ],
    } as unknown as FilterLookups;
    const choices = labelChoices(lookups, [ENG]);
    const ids = choices.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const first = choices.find((c) => c.label === 'c');
    const second = choices.find((c) => c.label === 'b:c');
    expect(first?.values).toEqual(['l1']);
    expect(second?.values).toEqual(['l2']);
    expect(first?.id).not.toBe(second?.id);
  });

  it('are safe as DOM ids and as aria-activedescendant values', () => {
    const lookups = {
      ...LOOKUPS,
      labels: [label('g1', 'a b:c', { isGroup: true }), label('l1', 'd/e?f#g', { parentId: 'g1' })],
    } as unknown as FilterLookups;
    for (const choice of labelChoices(lookups, [ENG])) {
      expect(choice.id).not.toMatch(/\s/);
      expect(choice.id.includes('\u0000')).toBe(false);
    }
  });
});

describe('custom dates', () => {
  it('a due date keeps the day', () => {
    expect(customDateValue('dueDate', '2026-12-24')).toBe('2026-12-24');
  });
  it('an instant property gets the viewer’s local midnight as a UTC instant', () => {
    const value = customDateValue('createdAt', '2026-12-24');
    expect(value).toBe(new Date(2026, 11, 24).toISOString());
  });
  it('refuses text that is not a day', () => {
    expect(customDateValue('createdAt', 'tomorrow')).toBeUndefined();
  });
  it('keeps a year below 100: 0050-01-01 is year 50, never 1950', () => {
    expect(customDateValue('dueDate', '0050-01-01')).toBe('0050-01-01');
    const instant = customDateValue('createdAt', '0050-06-15');
    expect(instant).toBeDefined();
    expect(new Date(instant ?? '').getUTCFullYear()).toBe(50);
  });
  it('refuses a day that does not exist, instead of rolling it into the next month', () => {
    expect(customDateValue('dueDate', '2026-02-31')).toBeUndefined();
    expect(customDateValue('createdAt', '2026-13-01')).toBeUndefined();
    expect(customDateValue('dueDate', '0000-01-01')).toBeUndefined();
  });
});

describe('unused ids stay out', () => {
  it('a deactivated user is a creator choice but not an assignee choice', () => {
    expect(assigneeChoices(LOOKUPS).flatMap((c) => c.values)).not.toContain(GONE);
    expect(creatorChoices(LOOKUPS).flatMap((c) => c.values)).toContain(GONE);
    expect(ME).not.toBe(GONE);
  });
});
