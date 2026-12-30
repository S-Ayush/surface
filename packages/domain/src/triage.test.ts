// PLAN-042 S1: the pure triage rules (SPEC-042 §4, §5).
import { describe, expect, it } from 'vitest';
import { progressTotals } from './progress.js';
import { issueStatusProblem } from './issue.js';
import { STATUS_CATEGORIES } from './status-category.js';
import {
  canTriage,
  showsTriage,
  triageEntry,
  triageMoveEntry,
  triageOutcome,
  triageSideEffects,
} from './triage.js';

const BOTH = { triagedAt: 'then', snoozedUntil: 'later' };

describe('triageSideEffects', () => {
  it('clears both timestamps on the way in and stamps triagedAt on the way out', () => {
    expect(triageSideEffects(null, 'triage', 'now', BOTH)).toEqual({
      triagedAt: null,
      snoozedUntil: null,
    });
    expect(triageSideEffects('triage', 'backlog', 'now', BOTH)).toEqual({
      triagedAt: 'now',
      snoozedUntil: null,
    });
  });

  it('leaves them alone when Triage is on neither side, or on both', () => {
    expect(triageSideEffects('backlog', 'started', 'now', BOTH)).toEqual(BOTH);
    expect(triageSideEffects('triage', 'triage', 'now', BOTH)).toEqual(BOTH);
  });
});

it('maps the status left for to an outcome (§4.3)', () => {
  expect(STATUS_CATEGORIES.filter((c) => c !== 'triage').map(triageOutcome)).toEqual([
    'accepted',
    'accepted',
    'accepted',
    'accepted',
    'declined',
    'duplicate',
  ]);
});

it('lets members and Admins triage, and nobody else', () => {
  expect(canTriage({ role: 'member', memberOf: ['eng'] }, 'eng')).toBe(true);
  expect(canTriage({ role: 'admin', memberOf: [] }, 'eng')).toBe(true);
  expect(canTriage({ role: 'member', memberOf: ['des'] }, 'eng')).toBe(false);
});

it('sends a non-member to Triage only when triage is on', () => {
  expect(triageEntry({ triageEnabled: true, member: false })).toBe('triage');
  expect(triageEntry({ triageEnabled: true, member: true })).toBe('given');
  expect(triageEntry({ triageEnabled: false, member: false })).toBe('given');
});

it('decides where a moved issue lands', () => {
  const at = (targetTriage: boolean, member: boolean, fromTriage: boolean) =>
    triageMoveEntry({ targetTriage, member, fromTriage });
  expect(at(true, false, false)).toBe('triage');
  expect(at(true, true, false)).toBe('plan');
  expect(at(true, true, true)).toBe('triage');
  expect(at(false, true, true)).toBe('default');
  expect(at(false, false, false)).toBe('plan');
});

it('refuses Triage while it is off, naming the team', () => {
  expect(issueStatusProblem('triage', { key: 'ENG', triageEnabled: false })).toBe(
    'Triage is off for ENG. Turn it on in team settings, or pick another status.',
  );
  expect(issueStatusProblem('triage', { key: 'ENG', triageEnabled: true })).toBeUndefined();
  expect(issueStatusProblem('duplicate', { key: 'ENG', triageEnabled: true })).toBeDefined();
});

describe('showsTriage (§4.6)', () => {
  const statuses = [
    { id: 's-triage', name: 'Triage', category: 'triage' },
    { id: 's-todo', name: 'Todo', category: 'unstarted' },
  ];

  it.each([
    [{ field: 'status', op: 'eq', value: 's-triage' }],
    [{ field: 'status', op: 'in', value: ['s-todo', 's-triage'] }],
    [{ field: 'status', op: 'eq', value: 'triage' }],
    [{ field: 'status.category', op: 'in', value: ['triage'] }],
    [{ and: [{ or: [{ field: 'status.category', op: 'eq', value: 'triage' }] }] }],
  ] as const)('is true when the filter names Triage: %j', (filter) => {
    expect(showsTriage(filter as never, statuses)).toBe(true);
  });

  it.each([
    [{ field: 'status', op: 'neq', value: 's-triage' }],
    [{ field: 'status.category', op: 'nin', value: ['triage'] }],
    [{ field: 'status', op: 'eq', value: 's-todo' }],
    [{ field: 'title', op: 'eq', value: 'Triage' }],
    [{ and: [] }],
  ] as const)('is false otherwise: %j', (filter) => {
    expect(showsTriage(filter as never, statuses)).toBe(false);
  });
});

describe('Triage in progress (SPEC-042 §4.6)', () => {
  it('leaves Triage issues out of the totals', () => {
    const totals = progressTotals([
      { category: 'triage', points: 3 },
      { category: 'unstarted', points: 2 },
    ]);
    expect(totals.scope).toEqual({ count: 1, points: 2 });
  });
});

describe('review fixes', () => {
  it('shows Triage sub-issues to a filter that names a parent (§4.6)', () => {
    expect(showsTriage({ field: 'parent', op: 'eq', value: 'ENG-1' }, [])).toBe(true);
    expect(showsTriage({ field: 'parent', op: 'in', value: ['ENG-1'] }, [])).toBe(true);
    expect(showsTriage({ field: 'parent', op: 'neq', value: 'ENG-1' }, [])).toBe(false);
  });

  it('keeps a moved duplicate out of Triage (INV-11)', () => {
    const facts = { targetTriage: true, member: false, fromTriage: false, duplicate: true };
    expect(triageMoveEntry(facts)).toBe('plan');
  });
});

describe('triageSideEffects given a whole row', () => {
  it.each([
    ['backlog', 'backlog'],
    ['backlog', 'unstarted'],
  ] as const)('answers only the two timestamps, from %s to %s', (from, to) => {
    const row = { statusId: 'old', teamId: 'old', triagedAt: null, snoozedUntil: null };
    expect(triageSideEffects<string>(from, to, 'now', row)).toStrictEqual({
      triagedAt: null,
      snoozedUntil: null,
    });
  });
});
