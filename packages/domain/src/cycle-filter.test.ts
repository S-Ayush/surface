// SPEC-032 §6, AC-11: `current`, `next` and `previous` in a `cycle` filter become the ids they
// name, one cycle per team, and the filter engine then reads ids only.
import { describe, expect, it } from 'vitest';
import {
  cycleIdsOfWord,
  expandCycleWords,
  hasCycleWords,
  NO_CYCLE_ID,
  type CycleWordFacts,
} from './cycle-filter.js';
import type { Filter } from './filter/index.js';
import { filterIssues } from './issue-filter.js';
import { viewScopeProblems, viewScopeReferences } from './view-scope.js';
import { scanLookups } from './view-scope-world.js';

const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const ENG = id(1);
const OPS = id(2);

const cycle = (
  n: number,
  teamId: string,
  number: number,
  state: CycleWordFacts['state'],
): CycleWordFacts => ({ id: id(n), teamId, number, state, startsAt: number, endsAt: number + 1 });

const CYCLES: CycleWordFacts[] = [
  cycle(10, ENG, 1, 'completed'),
  cycle(11, ENG, 2, 'completed'),
  cycle(12, ENG, 3, 'active'),
  cycle(13, ENG, 4, 'upcoming'),
  cycle(14, ENG, 5, 'upcoming'),
  // OPS is in a cooldown: nothing active, one behind and one ahead.
  cycle(20, OPS, 7, 'completed'),
  cycle(21, OPS, 8, 'upcoming'),
];

const cond = (value: string | string[], op = 'in', field = 'cycle'): Filter =>
  ({ field, op, value }) as Filter;

describe('the ids a word names', () => {
  it('is one cycle per team: the active, the earliest upcoming, the latest past', () => {
    expect(cycleIdsOfWord('current', CYCLES)).toEqual([id(12)]);
    expect(cycleIdsOfWord('next', CYCLES)).toEqual([id(13), id(21)]);
    expect(cycleIdsOfWord('previous', CYCLES)).toEqual([id(11), id(20)]);
  });

  it('is nothing for a team with no such cycle', () => {
    expect(
      cycleIdsOfWord(
        'current',
        CYCLES.filter((c) => c.teamId === OPS),
      ),
    ).toEqual([]);
  });
});

describe('expandCycleWords', () => {
  it('replaces words in a list with ids and keeps the ids already there', () => {
    expect(expandCycleWords(cond(['current', id(14)]), CYCLES)).toEqual(cond([id(12), id(14)]));
  });

  it('turns one word into one id, or an `in` list when several teams have one', () => {
    expect(expandCycleWords(cond('current', 'eq'), CYCLES)).toEqual(cond(id(12), 'eq'));
    expect(expandCycleWords(cond('next', 'neq'), CYCLES)).toEqual(cond([id(13), id(21)], 'nin'));
    expect(expandCycleWords(cond('next', 'eq'), CYCLES)).toEqual(cond([id(13), id(21)], 'in'));
  });

  it('matches nothing for a word no cycle names, and everything for its negation', () => {
    expect(expandCycleWords(cond(['current'], 'in'), [])).toEqual(cond([NO_CYCLE_ID], 'in'));
    expect(expandCycleWords(cond(['current'], 'nin'), [])).toEqual(cond([NO_CYCLE_ID], 'nin'));
  });

  it('reaches words at every depth and leaves other fields and `exists` alone', () => {
    const filter: Filter = {
      and: [
        { or: [cond(['next'])] },
        { field: 'cycle', op: 'exists', value: true },
        cond('current', 'eq', 'project'),
      ],
    };
    expect(expandCycleWords(filter, CYCLES)).toEqual({
      and: [
        { or: [cond([id(13), id(21)])] },
        { field: 'cycle', op: 'exists', value: true },
        cond('current', 'eq', 'project'),
      ],
    });
    expect(hasCycleWords(filter)).toBe(true);
    expect(hasCycleWords(cond([id(12)]))).toBe(false);
  });

  it('never mutates its input', () => {
    const filter = cond(['current']);
    expandCycleWords(filter, CYCLES);
    expect(filter).toEqual(cond(['current']));
  });
});

describe('filtering issues by a cycle word', () => {
  const row = (cycleId: string | null) => ({
    teamId: ENG,
    number: 1,
    title: 't',
    statusId: id(90),
    priority: 0,
    assigneeId: null,
    creatorId: id(91),
    labelIds: [],
    estimate: null,
    dueDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    canceledAt: null,
    completedAt: null,
    archivedAt: null,
    cycleId,
  });
  const ctx = { now: 0, timeZone: 'UTC', me: null };
  const rows = [row(id(12)), row(id(13)), row(null)];

  it('keeps the rows in the current cycle, and those with no cycle for `nin`', () => {
    const current = expandCycleWords(cond(['current']), CYCLES);
    expect(filterIssues(rows, current, ctx, () => undefined)).toEqual([rows[0]]);
    const notCurrent = expandCycleWords(cond(['current'], 'nin'), CYCLES);
    expect(filterIssues(rows, notCurrent, ctx, () => undefined)).toEqual([rows[1], rows[2]]);
  });
});

describe('the scope check', () => {
  it('names no row for a word, so a word passes where an id of a hidden team would not', () => {
    const filter = cond(['current', 'next']);
    expect(viewScopeReferences(filter, null)).toEqual([]);
    expect(viewScopeProblems(filter, null, { kind: 'workspace' }, scanLookups([]))).toEqual([]);
  });
});
