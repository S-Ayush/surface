// SPEC-032 §6, SPEC-033 §6 (M3): the filter menu offers Project, Cycle and Milestone once there is
// something to pick, a chip reads their names, and the page's filter reads `current`, `next` and
// `previous` from the replica's cycles.
import { chipsFromFilter, filterFromChips, type Chip, type Filter } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { applyFilterPasses } from '../src/features/filters/filter-eval.js';
import {
  filterProperties,
  menuItems,
  offersPlanning,
  quickFilters,
  type MenuContext,
} from '../src/features/filters/filter-menu-model.js';
import {
  chipFromChoices,
  chipText,
  choicesFor,
  type FilterLookups,
} from '../src/features/filters/filter-values.js';
import { CATEGORY_OF, CTX, DES, ENG, LOOKUPS, row } from './filter-fixtures.js';

const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;
const ALPHA = id(501);
const BETA = id(502);
const MILE = id(511);
const C_PAST = id(521);
const C_NOW = id(522);
const C_NEXT = id(523);
const D_NOW = id(531);

const WITH_PLANNING: FilterLookups = {
  ...LOOKUPS,
  projects: [
    { id: BETA, name: 'Beta' },
    { id: ALPHA, name: 'Alpha' },
  ],
  cycles: [
    { id: C_PAST, teamId: ENG, number: 1, name: 'Cycle 1', state: 'completed' },
    { id: C_NEXT, teamId: ENG, number: 3, name: 'Cycle 3', state: 'upcoming' },
    { id: C_NOW, teamId: ENG, number: 2, name: 'Cycle 2', state: 'active' },
    { id: D_NOW, teamId: DES, number: 9, name: 'Sprint', state: 'active' },
  ],
  milestones: [{ id: MILE, projectId: ALPHA, name: 'Beta launch', sortOrder: 'a0' }],
};
const single: MenuContext = { lookups: WITH_PLANNING, teamIds: [ENG] };

const picked = (property: 'project' | 'cycle' | 'milestone', choiceId: string, ctx = single) => {
  const choices = choicesFor(property, ctx.lookups, ctx.teamIds);
  const choice = choices.find((c) => c.id === choiceId);
  if (choice === undefined) throw new Error(`no choice ${choiceId}`);
  const chip = chipFromChoices(property, [choice], choices);
  if (chip === undefined) throw new Error('no chip');
  return chip;
};

describe('the planning properties in the menu', () => {
  it('are offered only when there is something to pick', () => {
    expect(filterProperties(false)).not.toContain('project');
    expect(offersPlanning({ lookups: LOOKUPS, teamIds: [ENG] }).size).toBe(0);
    expect([...offersPlanning(single)].sort()).toEqual([
      'blocked',
      'cycle',
      'milestone',
      'parent',
      'project',
    ]);
    expect(filterProperties(false, true, offersPlanning(single))).toEqual(
      expect.arrayContaining(['project', 'cycle', 'milestone']),
    );
    // DES alone has one cycle and the projects, but no milestone's project is missing: still offered.
    expect(offersPlanning({ lookups: WITH_PLANNING, teamIds: [DES] }).has('cycle')).toBe(true);
    expect(
      offersPlanning({ lookups: { ...WITH_PLANNING, cycles: [] }, teamIds: [ENG] }).has('cycle'),
    ).toBe(false);
  });

  it('list in the menu after Labels, and are found by name', () => {
    const labels = menuItems('', single)
      .filter((item) => item.kind === 'property')
      .map((item) => item.label);
    expect(labels.slice(labels.indexOf('Labels'), labels.indexOf('Labels') + 4)).toEqual([
      'Labels',
      'Project',
      'Cycle',
      'Milestone',
    ]);
    expect(menuItems('cyc', single).map((item) => item.label)).toContain('Cycle');
  });

  it('offer quick filters for projects and cycles', () => {
    expect(quickFilters('alp', single).map((item) => item.label)).toEqual(['Project is Alpha']);
    expect(quickFilters('current', single).map((item) => item.label)).toEqual([
      'Cycle is Current cycle',
    ]);
  });
});

describe('the choices', () => {
  it('list projects by name after "No project"', () => {
    expect(choicesFor('project', WITH_PLANNING, [ENG]).map((c) => c.label)).toEqual([
      'No project',
      'Alpha',
      'Beta',
    ]);
  });

  it('list cycles: none, the three moving ones, then current, upcoming and past of the page teams', () => {
    expect(choicesFor('cycle', WITH_PLANNING, [ENG]).map((c) => c.label)).toEqual([
      'No cycle',
      'Current cycle',
      'Next cycle',
      'Previous cycle',
      'Cycle 2',
      'Cycle 3',
      'Cycle 1',
    ]);
    expect(choicesFor('cycle', WITH_PLANNING, [ENG, DES]).map((c) => c.label)).toContain(
      'DES Sprint',
    );
  });

  it("list a milestone under its project's name", () => {
    const [none, milestone] = choicesFor('milestone', WITH_PLANNING, [ENG]);
    expect(none?.label).toBe('No milestone');
    expect(milestone).toMatchObject({ label: 'Beta launch', group: 'Alpha' });
  });
});

describe('the chips', () => {
  it('read names, the moving cycles and "No …"', () => {
    expect(chipText(picked('project', `project:${ALPHA}`), WITH_PLANNING).name).toBe(
      'Project is Alpha',
    );
    expect(chipText(picked('cycle', 'cycle:current'), WITH_PLANNING).name).toBe(
      'Cycle is Current cycle',
    );
    expect(chipText(picked('cycle', 'cycle:none'), WITH_PLANNING).name).toBe('Cycle is No cycle');
    expect(chipText(picked('milestone', `milestone:${MILE}`), WITH_PLANNING).name).toBe(
      'Milestone is Beta launch',
    );
  });

  it('say "Unknown …" for a project that is gone, never an old name', () => {
    const chip: Chip = {
      kind: 'values',
      field: 'project',
      negate: false,
      noValue: false,
      values: [id(599)],
    };
    expect(chipText(chip, WITH_PLANNING)).toMatchObject({
      name: 'Project is Unknown project',
      unknown: true,
    });
  });

  it('become the filter of their field, and read back as the same chip', () => {
    const chip = picked('cycle', 'cycle:current');
    expect(filterFromChips([chip])).toEqual({
      and: [{ field: 'cycle', op: 'eq', value: 'current' }],
    });
    const none = picked('project', 'project:none');
    expect(filterFromChips([none])).toEqual({
      and: [{ field: 'project', op: 'exists', value: false }],
    });
    for (const held of [chip, none]) {
      const filter = filterFromChips([held]);
      expect(filter === undefined ? [] : chipsFromFilter(filter)).toEqual([held]);
    }
  });
});

describe('filtering the page by a cycle', () => {
  const facts = (WITH_PLANNING.cycles ?? []).map((c, i) => ({
    id: c.id,
    teamId: c.teamId,
    number: c.number,
    state: c.state,
    startsAt: i,
    endsAt: i + 1,
  }));
  const now = row({ cycleId: C_NOW });
  const next = row({ cycleId: C_NEXT });
  const none = row({ cycleId: null });
  const rows = [now, next, none];
  const run = (filter: Filter, cycles = facts) =>
    applyFilterPasses(rows, { kind: 'ok', parts: [filter], ctx: CTX }, CATEGORY_OF, cycles);

  it('reads `current` from the replica cycles', () => {
    expect(run({ field: 'cycle', op: 'in', value: ['current'] })).toEqual({
      ok: true,
      rows: [now],
    });
    expect(run({ field: 'cycle', op: 'in', value: ['next'] })).toEqual({ ok: true, rows: [next] });
  });

  it('keeps issues with no cycle for "is not current", and none for "current" with no cycles', () => {
    expect(run({ field: 'cycle', op: 'nin', value: ['current'] })).toEqual({
      ok: true,
      rows: [next, none],
    });
    expect(run({ field: 'cycle', op: 'in', value: ['current'] }, [])).toEqual({
      ok: true,
      rows: [],
    });
  });
});

describe('the Parent issue and Blocked filters (SPEC-030 §6)', () => {
  const noParent = (): Chip => {
    const choices = choicesFor('parent', single.lookups, single.teamIds);
    const chip = chipFromChoices('parent', choices.slice(0, 1), choices);
    if (chip === undefined) throw new Error('no chip');
    return chip;
  };
  const blocked = (negate = false): Chip => {
    const choices = choicesFor('blocked', single.lookups, single.teamIds);
    const chip = chipFromChoices('blocked', choices.slice(0, 1), choices);
    if (chip?.kind !== 'values') throw new Error('no chip');
    return { ...chip, negate };
  };

  it('are listed in the menu and found by name', () => {
    const names = menuItems('', single).flatMap((item) =>
      item.kind === 'property' ? [item.label] : [],
    );
    expect(names).toContain('Parent issue');
    expect(names).toContain('Blocked');
    expect(
      menuItems('block', single).flatMap((item) => (item.kind === 'property' ? [item.label] : [])),
    ).toEqual(['Blocked']);
  });

  it('read "Parent issue is No parent issue", "Blocked is Yes" and "Blocked is not Yes"', () => {
    const text = (chip: Chip) => {
      const { property, operator, values } = chipText(chip, WITH_PLANNING);
      return `${property} ${operator} ${values}`;
    };
    expect(text(noParent())).toBe('Parent issue is No parent issue');
    expect(text(blocked())).toBe('Blocked is Yes');
    expect(text(blocked(true))).toBe('Blocked is not Yes');
  });

  it('keep the issues with no parent, and the blocked ones', () => {
    const top = row({});
    const child = row({ parentId: id(900) });
    const stuck = row({ blocked: true });
    const rows = [top, child, stuck];
    const run = (chip: Chip) => {
      const filter = filterFromChips([chip]);
      if (filter === undefined) throw new Error('no filter');
      return applyFilterPasses(rows, { kind: 'ok', parts: [filter], ctx: CTX }, CATEGORY_OF, []);
    };
    expect(run(noParent())).toEqual({ ok: true, rows: [top, stuck] });
    expect(run(blocked())).toEqual({ ok: true, rows: [stuck] });
    expect(run(blocked(true))).toEqual({ ok: true, rows: [top, child] });
  });
});
