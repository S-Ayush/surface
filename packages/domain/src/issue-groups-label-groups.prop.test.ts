// SPEC-020 AC-23 (user decision 2026-12-01): combined label groups. The oracle is written from the
// spec's words (an issue is in the column of each label name it carries, an exclusive group gives at
// most one), not from the code: names are read straight off the generated labels.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NOW, issue, label, lookups, state, team } from '../test/support/display-fixtures.js';
import { groupIssues, type DisplayIssue, type LookupLabel } from './issue-groups.js';

const NAMES = ['Bug', 'bug', 'Chore', 'Docs'] as const;

/** Three groups called "Type" (ENG, DES, workspace), all multiple choice, sharing some names. */
const family: LookupLabel[] = [
  label('g-a', 'Type', { teamId: 't1', isGroup: true, exclusive: false }),
  label('g-b', 'Type', { teamId: 't2', isGroup: true, exclusive: false }),
  label('g-w', 'Type', { teamId: null, isGroup: true, exclusive: false }),
  ...(['a', 'b', 'w'] as const).flatMap((scope) =>
    NAMES.map((name, i) =>
      label(`${scope}-${i}`, name, {
        teamId: scope === 'a' ? 't1' : scope === 'b' ? 't2' : null,
        parentId: `g-${scope}`,
        archivedAt: scope === 'b' && i === 2 ? '2026-01-01T00:00:00Z' : null,
      }),
    ),
  ),
];
const familyIds = family.filter((l) => !l.isGroup).map((l) => l.id);
const nameOf = new Map(family.map((l) => [l.id, l.name]));

const several = (labels: readonly LookupLabel[]) =>
  lookups({ teamView: false, teams: [team('t1', 'ENG'), team('t2', 'DES')], labels: [...labels] });

const issues = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 3 }), { maxLength: 10 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          id: fc.constant(id),
          labelIds: fc.uniqueArray(fc.constantFrom(...familyIds, 'gone'), { maxLength: 4 }),
        }),
      ),
    ),
  )
  .map((rows) => rows.map((row) => issue(row.id, { labelIds: row.labelIds })));

const byType = state({ grouping: { labelGroup: 'g-a' } });

/** The group keys each issue is in, from the groups' output. */
function columnsOf(list: readonly DisplayIssue[], lookup = several(family)) {
  const groups = groupIssues(list, byType, lookup, NOW);
  return new Map(
    list.map((i) => [
      i.id,
      groups.filter((g) => g.issues.some((x) => x.id === i.id)).map((g) => g.key),
    ]),
  );
}

describe('combined label groups (properties)', () => {
  it('puts an issue in the column of each label name it carries, once, and in none only without any', () => {
    fc.assert(
      fc.property(issues, (list) => {
        const columns = columnsOf(list);
        for (const i of list) {
          const names = [...new Set(i.labelIds.flatMap((id) => nameOf.get(id) ?? []))];
          const expected = names.length === 0 ? ['none'] : names.map((n) => `label:${n}`);
          expect([...(columns.get(i.id) ?? [])].sort()).toEqual(expected.sort());
        }
      }),
      propertyParameters({ seed: 20_231, numRuns: 300 }),
    );
  });

  it('is not changed by groups and labels of a team outside the view', () => {
    const hidden = [
      label('g-h', 'Type', { teamId: 't3', isGroup: true }),
      ...NAMES.map((name, i) => label(`h-${i}`, name, { teamId: 't3', parentId: 'g-h' })),
    ];
    fc.assert(
      fc.property(
        issues,
        fc.uniqueArray(fc.constantFrom('h-0', 'h-1', 'h-2', 'h-3'), { maxLength: 3 }),
        (list, extra) => {
          const withExtra = list.map((i) => ({ ...i, labelIds: [...i.labelIds, ...extra] }));
          const plain = groupIssues(withExtra, byType, several(family), NOW);
          const seen = groupIssues(withExtra, byType, several([...family, ...hidden]), NOW);
          expect(seen).toEqual(plain);
        },
      ),
      propertyParameters({ seed: 20_232, numRuns: 200 }),
    );
  });

  it('keeps the keys of the columns an issue is in when another team adds a group of the same name', () => {
    const onlyA = family.filter((l) => l.id === 'g-a' || l.parentId === 'g-a');
    const labelsOfA = onlyA.filter((l) => !l.isGroup).map((l) => l.id);
    fc.assert(
      fc.property(fc.uniqueArray(fc.constantFrom(...labelsOfA), { maxLength: 3 }), (labelIds) => {
        const one = [issue('1', { labelIds })];
        const alone = groupIssues(one, byType, several(onlyA), NOW).map((g) => g.key);
        const joined = groupIssues(one, byType, several(family), NOW).map((g) => g.key);
        expect(joined).toEqual(alone);
      }),
      propertyParameters({ seed: 20_233, numRuns: 100 }),
    );
  });

  it('gives an exclusive group at most one column per issue, whatever else the issue carries', () => {
    const sizes = [
      label('g-s', 'Size', { teamId: 't1', isGroup: true, exclusive: true }),
      label('s-1', 'Small', { teamId: 't1', parentId: 'g-s' }),
      label('s-2', 'Medium', { teamId: 't1', parentId: 'g-s' }),
      label('s-3', 'Large', { teamId: 't1', parentId: 'g-s' }),
    ];
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom('s-1', 's-2', 's-3'), { minLength: 1, maxLength: 3 }),
        (labelIds) => {
          const groups = groupIssues(
            [issue('1', { labelIds })],
            state({ grouping: { labelGroup: 'g-s' } }),
            several(sizes),
            NOW,
          );
          expect(groups.filter((g) => g.issues.length > 0)).toHaveLength(1);
        },
      ),
      propertyParameters({ seed: 20_234, numRuns: 50 }),
    );
  });
});
