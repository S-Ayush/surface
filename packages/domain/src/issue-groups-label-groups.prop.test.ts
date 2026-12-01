// SPEC-020 AC-23 (user decisions 2026-12-01): combined label groups, on views of several teams and
// on a team's own page. The oracle is written from the spec's words (an issue is in the column of
// each label name it carries, an exclusive group gives at most one, each original group on its own),
// not from the code: names are read straight off the generated labels and no helper of
// `issue-groups.ts` is used.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  NOW,
  issue,
  label,
  lookups,
  state,
  status,
  team,
} from '../test/support/display-fixtures.js';
import { groupIssues, type DisplayIssue, type LookupLabel } from './issue-groups.js';

interface Spec {
  readonly id: string;
  readonly teamId: string | null;
  readonly exclusive: boolean;
  readonly names: readonly string[];
}

// Names are unique within one group, case included (SPEC-010 §4.2), so `Bug` and `bug` sit in
// different groups, and no two groups of one scope are both called "Type". The workspace's group
// is single choice or not, as generated, so that a team page sees exclusive with exclusive and
// exclusive with multiple choice.
const specs = (workspaceExclusive: boolean): readonly Spec[] => [
  { id: 'g-a', teamId: 't1', exclusive: true, names: ['Bug', 'Chore', 'Docs', 'Feature'] },
  { id: 'g-b', teamId: 't2', exclusive: false, names: ['bug', 'Chore', 'Docs', 'Feature'] },
  { id: 'g-w', teamId: null, exclusive: workspaceExclusive, names: ['Bug', 'Docs', 'Extra'] },
];
/** A group of another name in ENG: never combined with the others. */
const OTHER: Spec = { id: 'g-o', teamId: 't1', exclusive: false, names: ['Bug', 'Chore'] };
/** A group of a team outside the view, same name as the others. */
const HIDDEN: Spec = { id: 'g-h', teamId: 't3', exclusive: false, names: ['Bug', 'Secret'] };
/** The order of names inside an exclusive group (the group's own order, D20): alphabetical. */
const ORDER = ['Bug', 'bug', 'Chore', 'Docs', 'Extra', 'Feature', 'Secret'];

/** Each team has its own status; an issue uses its own team's (INV-06). */
const STATUS_OF: Readonly<Record<string, string>> = { t1: 's-todo', t2: 's2-todo', t3: 's3-todo' };
const STATUSES = [
  status('s-todo', 'Todo', 'unstarted', 'a0', 't1'),
  status('s2-todo', 'Todo', 'unstarted', 'a0', 't2'),
  status('s3-todo', 'Todo', 'unstarted', 'a0', 't3'),
];
const made = (id: string, teamId: string, labelIds: readonly string[]): DisplayIssue =>
  issue(id, { teamId, statusId: STATUS_OF[teamId] ?? 's-todo', labelIds: [...labelIds] });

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

const everyLabel = (archived: ReadonlySet<string>, workspaceExclusive: boolean): LookupLabel[] => [
  ...specs(workspaceExclusive).flatMap((spec) => groupLabels(spec, archived)),
  ...groupLabels(OTHER, archived, 'Other'),
  ...groupLabels(HIDDEN, archived),
];

const several = (labels: readonly LookupLabel[]) =>
  lookups({
    teamView: false,
    statuses: STATUSES,
    teams: [team('t1', 'ENG'), team('t2', 'DES')],
    labels: [...labels],
  });

const page = (labels: readonly LookupLabel[]) =>
  lookups({
    teamView: true,
    statuses: STATUSES,
    teams: [team('t1', 'ENG')],
    labels: [...labels],
  });

/** The labels an issue of this team may carry (INV-06): its team's and the workspace's. */
const carryable = (
  teamId: string,
  archived: ReadonlySet<string>,
  workspaceExclusive: boolean,
): LookupLabel[] =>
  everyLabel(archived, workspaceExclusive).filter(
    (l) => !l.isGroup && (l.teamId === teamId || l.teamId === null),
  );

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

/** What the oracle says about the columns of an issue, from its labels alone. */
function expectedKeys(
  carriedLabels: readonly LookupLabel[],
  groupsUsed: readonly Spec[],
): string[] {
  const expected = new Set<string>();
  for (const spec of groupsUsed) {
    const mine = carriedLabels.filter((l) => l.parentId === spec.id);
    const kept = spec.exclusive
      ? [...mine].sort((x, y) => ORDER.indexOf(x.name) - ORDER.indexOf(y.name)).slice(0, 1)
      : mine;
    for (const l of kept) expected.add(`label:${l.name}`);
  }
  if (expected.size === 0) expected.add('none');
  return [...expected].sort();
}

function build(
  rows: readonly { team: string; picks: readonly number[] }[],
  archived: ReadonlySet<string>,
  workspaceExclusive: boolean,
) {
  const list: DisplayIssue[] = [];
  const carried = new Map<string, LookupLabel[]>();
  rows.forEach((row, n) => {
    const id = `i${n}`;
    const pool = carryable(row.team, archived, workspaceExclusive);
    const labelsOfIssue = [
      ...new Set(row.picks.map((pick) => pool[pick % pool.length]).filter((l) => l !== undefined)),
    ];
    carried.set(id, labelsOfIssue);
    list.push(
      made(
        id,
        row.team,
        labelsOfIssue.map((l) => l.id),
      ),
    );
  });
  return { list, carried };
}

/**
 * Status grouping, worked out by hand: every test status is called "Todo" (unstarted), so there is
 * one column holding exactly the issues of the view's teams, and no label group column.
 */
function expectStatusOnly(
  groups: readonly {
    key: string;
    issues: readonly DisplayIssue[];
    ref: { type: string };
  }[],
  list: readonly DisplayIssue[],
  teams: readonly string[],
  key: string,
): void {
  const shown = list.filter((i) => teams.includes(i.teamId)).map((i) => i.id);
  expect(groups.map((g) => g.key)).toEqual(shown.length === 0 ? [] : [key]);
  expect(groups.flatMap((g) => g.issues.map((i) => i.id)).sort()).toEqual([...shown].sort());
  expect(groups.some((g) => g.ref.type === 'labelGroup')).toBe(false);
}

describe('combined label groups (properties)', () => {
  it('puts an issue in the column of each label name it carries, group by group', () => {
    fc.assert(
      fc.property(
        issueRows,
        archivedSets,
        fc.boolean(),
        fc.constantFrom('g-a', 'g-b', 'g-w', 'g-h'),
        (rows, archivedIds, workspaceExclusive, saved) => {
          const archived = new Set(archivedIds);
          const { list, carried } = build(rows, archived, workspaceExclusive);
          const groups = groupIssues(
            list,
            state({ grouping: { labelGroup: saved } }),
            several(everyLabel(archived, workspaceExclusive)),
            NOW,
          );
          if (saved === 'g-h') {
            // The saved group belongs to t3, which is not in the view: the view uses Status.
            expectStatusOnly(groups, list, ['t1', 't2'], 'status:unstarted:Todo');
            return;
          }
          for (const i of list) {
            const inColumns = groups.filter((g) => g.issues.some((x) => x.id === i.id));
            if (i.teamId === 't3') {
              expect(inColumns).toEqual([]); // outside the view: left out
              continue;
            }
            expect(inColumns.map((g) => g.key).sort()).toEqual(
              expectedKeys(carried.get(i.id) ?? [], specs(workspaceExclusive)),
            );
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
        fc.boolean(),
        fc.constantFrom('g-a', 'g-w', 'g-b', 'g-h'),
        (rows, archivedIds, workspaceExclusive, saved) => {
          const archived = new Set(archivedIds);
          const { list, carried } = build(rows, archived, workspaceExclusive);
          const groups = groupIssues(
            list,
            state({ grouping: { labelGroup: saved } }),
            page(everyLabel(archived, workspaceExclusive)),
            NOW,
          );
          if (saved === 'g-b' || saved === 'g-h') {
            // DES's and t3's groups are not this page's: the page uses Status.
            expectStatusOnly(groups, list, ['t1'], 'id:s-todo');
            return;
          }
          // ENG's group and the workspace's; DES's group g-b is another team's and is never read.
          const used = specs(workspaceExclusive).filter(
            (x) => x.teamId === 't1' || x.teamId === null,
          );
          for (const i of list) {
            const inColumns = groups.filter((g) => g.issues.some((x) => x.id === i.id));
            if (i.teamId !== 't1') {
              expect(inColumns).toEqual([]); // not a team of this page: left out
              continue;
            }
            expect(inColumns.map((g) => g.key).sort()).toEqual(
              expectedKeys(carried.get(i.id) ?? [], used),
            );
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
        fc.uniqueArray(fc.constantFrom(...carryable('t1', new Set(), true).map((l) => l.id)), {
          maxLength: 4,
        }),
        (labelIds) => {
          const one = [made('1', 't1', labelIds)];
          const run = (saved: string) =>
            groupIssues(
              one,
              state({ grouping: { labelGroup: saved } }),
              several(everyLabel(new Set(), true)),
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
    const onlyA = groupLabels(specs(true)[0] as Spec, new Set());
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...onlyA.filter((l) => !l.isGroup).map((l) => l.id)), {
          maxLength: 3,
        }),
        (labelIds) => {
          const one = [made('1', 't1', labelIds)];
          const saved = state({ grouping: { labelGroup: 'g-a' } });
          const alone = groupIssues(one, saved, several(onlyA), NOW).map((g) => g.key);
          const joined = groupIssues(one, saved, several(everyLabel(new Set(), true)), NOW).map(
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
      ...specs(true).flatMap((spec) => groupLabels(spec, new Set())),
      ...groupLabels(OTHER, new Set(), 'Other'),
    ];
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.constantFrom(
            ...visible.filter((l) => !l.isGroup && l.teamId !== 't2').map((l) => l.id),
          ),
          { maxLength: 4 },
        ),
        fc.uniqueArray(fc.constantFrom('g-h-0', 'g-h-1'), { maxLength: 2 }),
        (labelIds, secret) => {
          const list = [made('1', 't1', labelIds), made('2', 't3', secret)];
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
