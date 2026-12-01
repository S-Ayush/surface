// PLAN-021 S13, AC-2: the menu offers exactly §3.2 item 4's M2 properties (Team only on multi-team
// views), quick filters find values by typing, and each choice produces its table's Filter, which
// `filterIssues` matches.
import { filterFromChips, filterIssues, type Chip } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  filterProperties,
  menuItems,
  offersEstimate,
  quickFilters,
  type MenuContext,
} from '../src/features/filters/filter-menu-model.js';
import { PROPERTY_NAMES, chipText } from '../src/features/filters/filter-values.js';
import {
  BOB,
  CATEGORY_OF,
  CTX,
  DES,
  ENG,
  ENG_REVIEW,
  LOOKUPS,
  ME,
  row,
} from './filter-fixtures.js';

const single: MenuContext = { lookups: LOOKUPS, teamIds: [ENG] };
const multi: MenuContext = { lookups: LOOKUPS, teamIds: [ENG, DES] };

describe('the properties (AC-2)', () => {
  it('are exactly the M2 properties, in the order of §3.2 item 4', () => {
    expect(filterProperties(false).map((p) => PROPERTY_NAMES[p])).toEqual([
      'Status',
      'Priority',
      'Assignee',
      'Created by',
      'Labels',
      'Estimate',
      'Due date',
      'Created date',
      'Updated date',
      'Started date',
      'Completed date',
      'Canceled date',
      'Title',
    ]);
  });

  it('offer Team only on a view that can hold several teams', () => {
    expect(filterProperties(true)).toContain('team');
    expect(filterProperties(false)).not.toContain('team');
    expect(menuItems('', single).map((i) => i.label)).not.toContain('Team');
    expect(menuItems('', multi).map((i) => i.label)).toContain('Team');
  });

  it('offer nothing of M3 or M4', () => {
    const labels = menuItems('', multi).map((i) => i.label.toLowerCase());
    for (const later of [
      'project',
      'cycle',
      'milestone',
      'parent',
      'sub-issues',
      'relations',
      'subscriber',
    ]) {
      expect(labels).not.toContain(later);
    }
  });

  it('are listed first, with extras (the Advanced filter row of S15) last', () => {
    const items = menuItems('', {
      ...single,
      extras: [{ id: 'advanced', label: 'Advanced filter', onSelect: () => undefined }],
    });
    expect(items[0]?.label).toBe('Status');
    expect(items.at(-1)).toMatchObject({ kind: 'extra', label: 'Advanced filter' });
  });

  it('narrow by typing a property name', () => {
    expect(
      menuItems('prio', single)
        .filter((i) => i.kind === 'property')
        .map((i) => i.label),
    ).toEqual(['Priority']);
  });
});

describe('quick filters by typing (§3.2 item 3)', () => {
  const labelsOf = (query: string, ctx = single) => quickFilters(query, ctx).map((i) => i.label);

  it('"high" offers Priority is High', () => {
    expect(labelsOf('high')).toContain('Priority is High');
  });
  it('"ada" offers Assignee is Me and Created by Me, which hold her name as a keyword', () => {
    const found = labelsOf('ada');
    expect(found).toContain('Assignee is Me');
    expect(found).toContain('Created by Me');
  });
  it('"bob" offers Assignee is Bob and Created by Bob', () => {
    expect(labelsOf('bob')).toEqual(expect.arrayContaining(['Assignee is Bob', 'Created by Bob']));
  });
  it('"bug" offers Labels include Bug', () => {
    expect(labelsOf('bug')).toContain('Labels include Bug');
  });
  it('"in review" offers Status is In Review', () => {
    expect(labelsOf('in review')).toContain('Status is In Review');
  });
  it('"des" offers Team is DES only where Team exists', () => {
    expect(labelsOf('des', multi)).toContain('Team is DES');
    expect(labelsOf('des')).not.toContain('Team is DES');
  });
  it('offers nothing for an empty query', () => {
    expect(quickFilters('  ', single)).toEqual([]);
  });
  it('never offers a name the replica does not hold', () => {
    const lookups = { ...LOOKUPS, teams: LOOKUPS.teams.filter((t) => t.id !== DES) };
    expect(labelsOf('des', { lookups, teamIds: [ENG, DES] })).toEqual([]);
  });
});

describe('each choice produces its table Filter, and filterIssues matches it (AC-2)', () => {
  const chipOf = (query: string, label: string): Chip => {
    const item = quickFilters(query, multi).find((i) => i.label === label);
    if (item?.kind !== 'quick') throw new Error(`no quick filter ${label}`);
    return item.chip;
  };
  const run = (chip: Chip, rows: ReturnType<typeof row>[]) => {
    const filter = filterFromChips([chip]);
    if (filter === undefined) throw new Error('no filter');
    return filterIssues(rows, filter, CTX, CATEGORY_OF);
  };

  it('Priority is High → priority eq 2', () => {
    const chip = chipOf('high', 'Priority is High');
    expect(filterFromChips([chip])).toEqual({ and: [{ field: 'priority', op: 'eq', value: 2 }] });
    const high = row({ priority: 2 });
    expect(run(chip, [high, row({ priority: 3 })])).toEqual([high]);
  });

  it('Assignee is Me → assignee eq me, matched against the viewer', () => {
    const chip = chipOf('ada', 'Assignee is Me');
    expect(filterFromChips([chip])).toEqual({
      and: [{ field: 'assignee', op: 'eq', value: 'me' }],
    });
    const mine = row({ assigneeId: ME });
    expect(run(chip, [mine, row({ assigneeId: BOB }), row()])).toEqual([mine]);
  });

  it('Status is In Review in a multi-team view → in over both ids', () => {
    const chip = chipOf('in review', 'Status is In Review');
    const inReview = row({ statusId: ENG_REVIEW });
    expect(run(chip, [inReview, row()])).toEqual([inReview]);
    expect(filterFromChips([chip])).toMatchObject({ and: [{ field: 'status', op: 'in' }] });
  });

  it('Team is DES → team eq the id', () => {
    const chip = chipOf('des', 'Team is DES');
    const design = row({ teamId: DES });
    expect(run(chip, [design, row()])).toEqual([design]);
  });

  it('No assignee → assignee exists false', () => {
    const none = quickFilters('no assignee', single).find(
      (i) => i.label === 'Assignee is No assignee',
    );
    if (none?.kind !== 'quick') throw new Error('missing');
    expect(filterFromChips([none.chip])).toEqual({
      and: [{ field: 'assignee', op: 'exists', value: false }],
    });
  });
});

describe('Estimate is offered only where a team uses estimates (SPEC-010 §3)', () => {
  const off = { scale: 'off', extended: false, allowZero: false } as const;
  const lookupsWith = (eng: 'on' | 'off', des: 'on' | 'off') => ({
    ...LOOKUPS,
    teams: LOOKUPS.teams.map((team) => {
      const state = team.id === ENG ? eng : des;
      return state === 'on' ? team : { ...team, estimate: off };
    }),
  });
  const names = (ctx: MenuContext) => menuItems('', ctx).map((item) => item.label);
  const run = (chip: Chip, rows: ReturnType<typeof row>[]) => {
    const filter = filterFromChips([chip]);
    if (filter === undefined) throw new Error('no filter');
    return filterIssues(rows, filter, CTX, CATEGORY_OF);
  };

  it('is not listed when every team on the page has estimates off', () => {
    const ctx = { lookups: lookupsWith('off', 'off'), teamIds: [ENG, DES] };
    expect(names(ctx)).not.toContain('Estimate');
    expect(offersEstimate(ctx)).toBe(false);
  });

  it('is listed when one of the page’s teams has estimates on', () => {
    const ctx = { lookups: lookupsWith('off', 'on'), teamIds: [ENG, DES] };
    expect(names(ctx)).toContain('Estimate');
  });

  it('looks only at the page’s teams: another team’s estimates do not count', () => {
    const ctx = { lookups: lookupsWith('off', 'on'), teamIds: [ENG] };
    expect(names(ctx)).not.toContain('Estimate');
  });

  it('still shows, applies and removes a filter that is already there', () => {
    const lookups = lookupsWith('off', 'off');
    const chip: Chip = {
      kind: 'values',
      field: 'estimate',
      values: [2],
      negate: false,
      noValue: false,
    };
    expect(chipText(chip, lookups, [ENG]).values).toBe('2');
    const two = row({ estimate: 2 });
    expect(run(chip, [two, row({ estimate: 3 }), row()])).toEqual([two]);
  });
});

describe('quick filters with one name', () => {
  it('never list the same name twice, whatever the query', () => {
    for (const ctx of [single, multi]) {
      for (const query of ['bug', 'a', 'e', 'o', 'in', 'todo', 'ada', 'high']) {
        const labels = quickFilters(query, ctx, 100).map((item) => item.label);
        expect(new Set(labels).size, `${query}: ${labels.join(' | ')}`).toBe(labels.length);
      }
    }
  });

  it('list a name once when the choices build the same chip', () => {
    const items = quickFilters('bug', multi, 100).filter((i) => i.label.startsWith('Labels'));
    const chips = items.map((i) => JSON.stringify(i.kind === 'quick' ? i.chip : null));
    expect(new Set(chips).size).toBe(chips.length);
  });
});
