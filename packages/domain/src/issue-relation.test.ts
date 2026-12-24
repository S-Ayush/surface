// SPEC-030 §4.2, §5.1: relation normalisation, groups, history sides and the blocked definition.
import { describe, expect, it } from 'vitest';
import {
  blockedIssueIds,
  finalCanonicalId,
  isBlocked,
  isSourceOpen,
  normalizeRelation,
  openBlockerIds,
  relationHistorySides,
  relationSyncGroups,
  type BlockingRelation,
} from './issue-relation.js';

const LOW = '0190f0c0-0000-7000-8000-000000000001';
const HIGH = '0190f0c0-0000-7000-8000-0000000000ff';

describe('normalizeRelation', () => {
  it('stores related with the smaller id as the source, whichever way it was asked', () => {
    expect(normalizeRelation('related', HIGH, LOW)).toEqual({ sourceId: LOW, targetId: HIGH });
    expect(normalizeRelation('related', LOW, HIGH)).toEqual({ sourceId: LOW, targetId: HIGH });
  });

  it('compares ids lower-cased', () => {
    expect(normalizeRelation('related', HIGH.toUpperCase(), LOW)).toEqual({
      sourceId: LOW,
      targetId: HIGH,
    });
  });

  it.each(['blocks', 'duplicate'] as const)('keeps the direction of %s', (type) => {
    expect(normalizeRelation(type, HIGH, LOW)).toEqual({ sourceId: HIGH, targetId: LOW });
  });
});

describe('relation groups and history (SPEC-030 §5.1)', () => {
  const pub = (id: string) => ({ id, private: false });
  const priv = (id: string) => ({ id, private: true });

  it.each([
    ['same public team', pub('t'), pub('t'), ['team:t'], true, true],
    ['same private team', priv('t'), priv('t'), ['team:t'], true, true],
    ['two public teams', pub('a'), pub('b'), ['team:a', 'team:b'], true, true],
    ['private source, public target', priv('p'), pub('b'), ['team:p'], true, false],
    ['public source, private target', pub('b'), priv('p'), ['team:p'], false, true],
    ['two private teams', priv('p'), priv('q'), undefined, false, false],
  ])('%s', (_case, source, target, groups, onSource, onTarget) => {
    expect(relationSyncGroups(source, target)).toEqual(groups);
    expect(relationHistorySides(source, target)).toEqual({ source: onSource, target: onTarget });
  });
});

describe('isSourceOpen', () => {
  const open = { archivedAt: null, deletedAt: null };

  it.each(['triage', 'backlog', 'unstarted', 'started'] as const)('is true in %s', (category) => {
    expect(isSourceOpen({ ...open, category })).toBe(true);
  });

  it.each(['completed', 'canceled', 'duplicate'] as const)('is false in %s', (category) => {
    expect(isSourceOpen({ ...open, category })).toBe(false);
  });

  it('is false for an archived or deleted issue', () => {
    expect(isSourceOpen({ ...open, category: 'started', archivedAt: new Date() })).toBe(false);
    expect(isSourceOpen({ ...open, category: 'started', deletedAt: '2026-12-16' })).toBe(false);
  });
});

describe('isBlocked', () => {
  const rows: BlockingRelation[] = [
    { type: 'blocks', targetId: 'a', sourceOpen: true },
    { type: 'blocks', targetId: 'b', sourceOpen: false },
    { type: 'related', targetId: 'c', sourceOpen: true },
    { type: 'duplicate', targetId: 'd', sourceOpen: true },
  ];

  it.each([
    ['a', true],
    ['b', false],
    ['c', false],
    ['d', false],
    ['e', false],
  ])('is %s → %s', (id, expected) => {
    expect(isBlocked(id, rows)).toBe(expected);
    expect(blockedIssueIds(rows).has(id)).toBe(expected);
  });
});

describe("openBlockerIds (the blocked icon's blockers)", () => {
  const rows = [
    { type: 'blocks', sourceId: 'x', targetId: 'a', sourceOpen: true },
    { type: 'blocks', sourceId: 'y', targetId: 'a', sourceOpen: true },
    { type: 'blocks', sourceId: 'z', targetId: 'a', sourceOpen: false },
    { type: 'blocks', sourceId: 'x', targetId: 'b', sourceOpen: false },
    { type: 'related', sourceId: 'x', targetId: 'c', sourceOpen: true },
  ] as const;

  it('lists the open blockers of each blocked issue and leaves out a closed one', () => {
    expect(openBlockerIds(rows)).toEqual(new Map([['a', ['x', 'y']]]));
  });

  it('has exactly the issues that blockedIssueIds has, so the icon and the filter agree (AC-10)', () => {
    expect(new Set(openBlockerIds(rows).keys())).toEqual(blockedIssueIds(rows));
  });
});

describe('finalCanonicalId', () => {
  const of = (map: Record<string, string>) => (id: string) => map[id];

  it('is the target itself when the target is no duplicate', () => {
    expect(finalCanonicalId('a', of({}))).toBe('a');
  });

  it('follows a chain to its end', () => {
    expect(finalCanonicalId('a', of({ a: 'b', b: 'c' }))).toBe('c');
  });

  it('ends on a loop', () => {
    expect(finalCanonicalId('a', of({ a: 'b', b: 'a' }))).toBe('b');
  });
});
