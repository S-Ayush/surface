// SPEC-020 AC-23 (user decision 2026-12-01): combined label groups. The oracle is written from the
// spec's words (an issue is in the column of each label name it carries, an exclusive group gives at
// most one, each original group on its own), not from the code: names are read straight off the
// generated labels and no helper of `issue-groups.ts` is used.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NOW, issue, label, lookups, state, team } from '../test/support/display-fixtures.js';
import { groupIssues, type DisplayIssue, type LookupLabel } from './issue-groups.js';

// Names are unique within one group, case included (SPEC-010 §4.2), so `Bug` and `bug` sit in
// different groups. Every group below is called "Type" unless said otherwise.
const SPECS = [
  {
    id: 'g-a',
    teamId: 't1' as string | null,
    exclusive: true,
    names: ['Bug', 'Chore', 'Docs', 'Feature'],
  },
  {
    id: 'g-b',
    teamId: 't2' as string | null,
    exclusive: false,
    names: ['bug', 'Chore', 'Docs', 'Feature'],
  },
  { id: 'g-w', teamId: null as string | null, exclusive: true, names: ['Bug', 'Docs', 'Extra'] },
] as const;
/** A group of another name in ENG: never combined with the others. */
const OTHER = { id: 'g-o', teamId: 't1', exclusive: false, names: ['Bug', 'Chore'] } as const;
/** A group of a team outside the view, same name as the others. */
const HIDDEN = { id: 'g-h', teamId: 't3', exclusive: false, names: ['Bug', 'Secret'] } as const;
/** The order of names inside an exclusive group (the group's own order, D20): alphabetical. */
const ORDER = ['Bug', 'bug', 'Chore', 'Docs', 'Extra', 'Feature', 'Secret'];

type Spec = { id: string; teamId: string | null; exclusive: boolean; names: readonly string[] };

const groupLabels = (
  spec: Spec,
  archived: ReadonlySet<string>,
  groupName = 'Type',
): LookupLabel[] => [
  label(spec.id, groupName, { teamId: spec.teamId, isGroup: true, exclusive: spec.exclusive }),
  ...spec.names.map((name, i) =>
    label(`${spec.id}-${i}`, name, {
      teamId: spec.teamId,
      parentId: spec.id,
      archivedAt: archived.has(`${spec.id}-${i}`) ? '2026-01-01T00:00:00Z' : null,
    }),
  ),
];

const everyLabel = (archived: ReadonlySet<string>): LookupLabel[] => [
  ...SPECS.flatMap((spec) => groupLabels(spec, archived)),
  ...groupLabels(OTHER, archived, 'Other'),
  ...groupLabels(HIDDEN, archived),
];

const several = (labels: readonly LookupLabel[]) =>
  lookups({ teamView: false, teams: [team('t1', 'ENG'), team('t2', 'DES')], labels: [...labels] });

/** The labels an issue of this team may carry (INV-06): its team's and the workspace's. */
const carryable = (teamId: string, archived: ReadonlySet<string>): LookupLabel[] =>
  everyLabel(archived).filter((l) => !l.isGroup && (l.teamId === teamId || l.teamId === null));

const archivedSets = fc.uniqueArray(fc.constantFrom('g-a-1', 'g-b-2', 'g-w-2', 'g-a-3', 'g-o-0'), {
  maxLength: 3,
});

/** Per issue: a team (ENG, DES, or the hidden one) and which of its carryable labels it has. */
const issueRows = fc.array(
  fc.record({
    team: fc.constantFrom('t1', 't2', 't3'),
    picks: fc.uniqueArray(fc.nat(30), { maxLength: 5 }),
  }),
  { maxLength: 8 },
);

describe('combined label groups (properties)', () => {
  it('puts an issue in the column of each label name it carries, group by group', () => {
    fc.assert(
      fc.property(
        issueRows,
        archivedSets,
        fc.constantFrom('g-a', 'g-b', 'g-w'),
        (rows, archivedIds, saved) => {
          const archived = new Set(archivedIds);
          const list: DisplayIssue[] = [];
          const carried = new Map<string, LookupLabel[]>();
          rows.forEach((row, n) => {
            const id = `i${n}`;
            const pool = carryable(row.team, archived);
            const labelsOfIssue = [
              ...new Set(
                row.picks.map((pick) => pool[pick % pool.length]).filter((l) => l !== undefined),
              ),
            ];
            carried.set(id, labelsOfIssue);
            list.push(issue(id, { teamId: row.team, labelIds: labelsOfIssue.map((l) => l.id) }));
          });
          const groups = groupIssues(
            list,
            state({ grouping: { labelGroup: saved } }),
            several(everyLabel(archived)),
            NOW,
          );
          for (const i of list) {
            const inColumns = groups.filter((g) => g.issues.some((x) => x.id === i.id));
            if (i.teamId === 't3') {
              expect(inColumns).toEqual([]); // outside the view: left out
              continue;
            }
            // Expected columns, from the labels alone: for each "Type" group, its labels; an
            // exclusive group keeps one (the first in the group's own name order).
            const expected = new Set<string>();
            for (const spec of SPECS) {
              const mine = (carried.get(i.id) ?? []).filter((l) => l.parentId === spec.id);
              const kept = spec.exclusive
                ? mine.sort((x, y) => ORDER.indexOf(x.name) - ORDER.indexOf(y.name)).slice(0, 1)
                : mine;
              for (const l of kept) expected.add(`label:${l.name}`);
            }
            if (expected.size === 0) expected.add('none');
            expect(inColumns.map((g) => g.key).sort()).toEqual([...expected].sort());
            // Once per column.
            for (const g of inColumns) {
              expect(g.issues.filter((x) => x.id === i.id)).toHaveLength(1);
            }
          }
        },
      ),
      propertyParameters({ seed: 20_241, numRuns: 400 }, { full: true }),
    );
  });

  it("combines the team's group with the workspace's on a team's own page, and never another team's", () => {
    fc.assert(
      fc.property(
        issueRows,
        archivedSets,
        fc.constantFrom('g-a', 'g-w'),
        (rows, archivedIds, saved) => {
          const archived = new Set(archivedIds);
          const list: DisplayIssue[] = [];
          const carried = new Map<string, LookupLabel[]>();
          rows.forEach((row, n) => {
            const id = `i${n}`;
            const pool = carryable(row.team, archived);
            const labelsOfIssue = [
              ...new Set(
                row.picks.map((pick) => pool[pick % pool.length]).filter((l) => l !== undefined),
              ),
            ];
            carried.set(id, labelsOfIssue);
            list.push(issue(id, { teamId: row.team, labelIds: labelsOfIssue.map((l) => l.id) }));
          });
          const page = lookups({
            teamView: true,
            teams: [team('t1', 'ENG')],
            labels: everyLabel(archived),
          });
          const groups = groupIssues(list, state({ grouping: { labelGroup: saved } }), page, NOW);
          for (const i of list) {
            const inColumns = groups.filter((g) => g.issues.some((x) => x.id === i.id));
            if (i.teamId !== 't1') {
              expect(inColumns).toEqual([]); // not a team of this page: left out
              continue;
            }
            // ENG's group (single choice) and the workspace's (single choice too in SPECS); DES's
            // group g-b is another team's and is never read.
            const expected = new Set<string>();
            for (const spec of SPECS.filter((x) => x.teamId === 't1' || x.teamId === null)) {
              const mine = (carried.get(i.id) ?? []).filter((l) => l.parentId === spec.id);
              const kept = spec.exclusive
                ? mine.sort((x, y) => ORDER.indexOf(x.name) - ORDER.indexOf(y.name)).slice(0, 1)
                : mine;
              for (const l of kept) expected.add(`label:${l.name}`);
            }
            if (expected.size === 0) expected.add('none');
            expect(inColumns.map((g) => g.key).sort()).toEqual([...expected].sort());
          }
          // No column of the page is keyed by an id.
          expect(groups.some((g) => g.key.startsWith('id:'))).toBe(false);
        },
      ),
      propertyParameters({ seed: 20_251, numRuns: 400 }, { full: true }),
    );
  });

  it('is the same whichever combined group is saved', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...carryable('t1', new Set()).map((l) => l.id)), {
          maxLength: 4,
        }),
        (labelIds) => {
          const one = [issue('1', { teamId: 't1', labelIds })];
          const run = (saved: string) =>
            groupIssues(
              one,
              state({ grouping: { labelGroup: saved } }),
              several(everyLabel(new Set())),
              NOW,
            ).map((g) => [g.key, g.issues.map((x) => x.id)]);
          expect(run('g-b')).toEqual(run('g-a'));
          expect(run('g-w')).toEqual(run('g-a'));
        },
      ),
      propertyParameters({ seed: 20_242, numRuns: 100 }),
    );
  });

  it('keeps the keys of the columns an issue is in when another team adds a group of the same name', () => {
    const onlyA = groupLabels(SPECS[0], new Set());
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...onlyA.filter((l) => !l.isGroup).map((l) => l.id)), {
          maxLength: 3,
        }),
        (labelIds) => {
          const one = [issue('1', { teamId: 't1', labelIds })];
          const saved = state({ grouping: { labelGroup: 'g-a' } });
          const alone = groupIssues(one, saved, several(onlyA), NOW).map((g) => g.key);
          const joined = groupIssues(one, saved, several(everyLabel(new Set())), NOW).map(
            (g) => g.key,
          );
          expect(joined).toEqual(alone);
        },
      ),
      propertyParameters({ seed: 20_243, numRuns: 100 }),
    );
  });

  it('is not changed by groups and labels of a team outside the view', () => {
    const visible = [
      ...SPECS.flatMap((spec) => groupLabels(spec, new Set())),
      ...groupLabels(OTHER, new Set(), 'Other'),
    ];
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.constantFrom(
            ...visible.filter((l) => !l.isGroup && l.teamId !== 't2').map((l) => l.id),
          ),
          {
            maxLength: 4,
          },
        ),
        fc.uniqueArray(fc.constantFrom('g-h-0', 'g-h-1'), { maxLength: 2 }),
        (labelIds, secret) => {
          const list = [
            issue('1', { teamId: 't1', labelIds }),
            issue('2', { teamId: 't3', labelIds: secret }),
          ];
          const saved = state({ grouping: { labelGroup: 'g-a' } });
          const without = groupIssues(list, saved, several(visible), NOW);
          const seen = groupIssues(
            list,
            saved,
            several([...visible, ...groupLabels(HIDDEN, new Set())]),
            NOW,
          );
          expect(seen).toEqual(without);
          expect(JSON.stringify(seen)).not.toContain('Secret');
        },
      ),
      propertyParameters({ seed: 20_244, numRuns: 100 }, { full: true }),
    );
  });
});
