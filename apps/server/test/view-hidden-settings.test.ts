// PLAN-021 S7a (SPEC-021 §5.2, changed 2026-12-01; permissions.md §3.5): the rule that hides a
// view's `filters` and `display` from an API key limited to some teams, for every kind of value a
// filter or display can name. The lookups here are what the KEY sees: ENG (public) and its rows,
// the workspace label, and nothing of HR (private) or of anything deleted.
//
// Mutations to check (nobody has run these tests or shown they fail with them): (1) in
// `readStoredSettings` leave user refs out of `refs` (the made-up user cases fail); (2) in
// `settingsHidden` call `viewScopeProblems` with `filters` replaced by `readableFilter(...)`'s
// output for an unreadable stored filter: "an unreadable stored filter hides" fails; (3) in
// `hasUnexpectedCondition` return false (the damaged-filter cases fail); (4) have `settingsHidden`
// drop the `display` argument (every display case fails).
import { randomUUID } from 'node:crypto';
import { DEFAULT_VIEW_STATE, type Filter, type ViewScopeLookups } from '@surface/domain';
import { propertyParameters } from '@surface/config/properties';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  HIDDEN_SETTINGS,
  readStoredSettings,
  settingsHidden,
} from '../src/handlers/views/hidden-settings.js';

const ENG = randomUUID();
const HR = randomUUID();
const engStatus = randomUUID();
const hrStatus = randomUUID();
const engLabel = randomUUID();
const hrLabel = randomUUID();
const workspaceLabel = randomUUID();
const engLabelGroup = randomUUID();
const someUser = randomUUID();
const gone = randomUUID();
const engProject = randomUUID();
const hrProject = randomUUID();
const engCycle = randomUUID();
const engMilestone = randomUUID();
const engIssue = randomUUID();

/** What the key sees: ENG, its status and labels, the workspace label. HR does not exist for it. */
const lookups: ViewScopeLookups = {
  team: (id) =>
    id === ENG ? { id: ENG, key: 'ENG', name: 'Engineering', private: false } : undefined,
  status: (id) => (id === engStatus ? { teamId: ENG } : undefined),
  label: (id) =>
    id === engLabel || id === engLabelGroup
      ? { teamId: ENG }
      : id === workspaceLabel
        ? { teamId: null }
        : undefined,
  user: (id) => id === someUser,
  // The key sees ENG's project, cycle and milestone; HR's project does not exist for it.
  project: (id) => (id === engProject ? { teamId: ENG } : undefined),
  cycle: (id) => (id === engCycle ? { teamId: ENG } : undefined),
  milestone: (id) => (id === engMilestone ? { teamId: ENG } : undefined),
  issue: (id) => (id === engIssue ? { teamId: ENG } : undefined),
  // "Review" (started) is in ENG and also in HR, which the key can't see: only ENG is returned.
  statusNameTeams: (category, name) => (category === 'started' && name === 'Review' ? [ENG] : []),
  labelNameTeams: (name) => (name === 'Bug' ? [ENG] : name === 'Ops' ? [null] : []),
};

const hidden = (filters: unknown, display: unknown = DEFAULT_VIEW_STATE): boolean =>
  settingsHidden(readStoredSettings({ filters, display }), lookups);
const cond = (field: string, value: string | string[], op = 'in'): unknown => ({
  field,
  op,
  value,
});
const withHiddenColumns = (hiddenColumns: Record<string, string[]>) => ({
  ...DEFAULT_VIEW_STATE,
  hiddenColumns,
});

describe('what a key limited to some teams is shown of a view (SPEC-021 §5.2)', () => {
  it('shows a filter and display that name only its own teams, workspace labels and plain values', () => {
    const filters = {
      and: [
        cond('team', [ENG]),
        cond('status', [engStatus]),
        cond('labels', [engLabel, workspaceLabel]),
        cond('priority', '1', 'eq'),
        cond('title', 'a uuid-looking text ' + randomUUID(), 'contains'),
        cond('assignee', 'me', 'eq'),
        { or: [cond('status.category', ['started'])] },
      ],
    };
    expect(hidden(filters)).toBe(false);
    expect(hidden({ and: [] })).toBe(false);
  });

  it.each([
    ['a team id of a team the key does not see', cond('team', [HR])],
    ['a status of another team', cond('status', [hrStatus])],
    ['a label of another team', cond('labels', [engLabel, hrLabel])],
    ['a team the key does not see, negated', cond('team', [HR], 'nin')],
    ['a value that does not exist', cond('labels', [gone])],
    ['a value that is no id', cond('labels', ['Bug'])],
    ['a user that does not exist', cond('creator', gone, 'eq')],
  ])('hides both fields for %s', (_name, condition) => {
    expect(hidden({ and: [condition] })).toBe(true);
  });

  it("shows a project, cycle or milestone filter the key can resolve and hides one it can't", () => {
    expect(hidden({ and: [cond('project', [engProject]), cond('cycle', [engCycle])] })).toBe(false);
    expect(hidden(cond('milestone', [engMilestone]))).toBe(false);
    expect(hidden(cond('project', [hrProject]))).toBe(true);
    expect(hidden({ and: [cond('cycle', [engCycle]), cond('milestone', [gone])] })).toBe(true);
    expect(hidden(cond('project', [hrProject]))).toBe(hidden(cond('project', [gone])));
  });

  it('hides a parent filter the key cannot resolve, and shows one it can', () => {
    expect(hidden(cond('parent', [engIssue]))).toBe(false);
    expect(hidden(cond('parent', [gone]))).toBe(true);
    expect(hidden(cond('parent', [gone]))).toBe(hidden(cond('project', [gone])));
    expect(hidden({ field: 'parent', op: 'exists', value: true })).toBe(false);
  });

  it('shows a filter that names another person, since these keys read users', () => {
    expect(hidden({ and: [cond('assignee', [someUser])] })).toBe(false);
    expect(hidden({ and: [cond('assignee', [someUser]), cond('team', [HR])] })).toBe(true);
    expect(hidden(cond('assignee', [HR]))).toBe(true);
  });

  it('answers a hidden id, a deleted one and one that never existed the same', () => {
    expect(hidden(cond('team', [HR]))).toBe(hidden(cond('team', [randomUUID()])));
    expect(hidden(cond('labels', [hrLabel]))).toBe(hidden(cond('labels', [gone])));
  });

  it('judges a condition at every depth and no `or` excuses a hidden id', () => {
    let node: unknown = cond('team', [HR]);
    for (let i = 0; i < 7; i++)
      node = i % 2 === 0 ? { or: [cond('team', [ENG]), node] } : { and: [node] };
    expect(hidden(node)).toBe(true);
    expect(hidden({ or: [cond('team', [ENG]), cond('team', [HR])] })).toBe(true);
  });

  it('checks display grouping, sub-grouping and every hiddenColumns kind', () => {
    const display = (patch: object) => ({ ...DEFAULT_VIEW_STATE, ...patch });
    expect(hidden({ and: [] }, display({ grouping: { labelGroup: engLabelGroup } }))).toBe(false);
    expect(hidden({ and: [] }, display({ grouping: { labelGroup: hrLabel } }))).toBe(true);
    expect(
      hidden({ and: [] }, display({ grouping: 'priority', subGrouping: { labelGroup: hrLabel } })),
    ).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ status: [`id:${engStatus}`, 'none'] }))).toBe(
      false,
    );
    expect(hidden({ and: [] }, withHiddenColumns({ status: [`id:${hrStatus}`] }))).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ team: [`id:${HR}`] }))).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ label: [`id:${hrLabel}`] }))).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ assignee: [`id:${someUser}`] }))).toBe(false);
    expect(hidden({ and: [] }, withHiddenColumns({ assignee: [`id:${gone}`] }))).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ priority: ['value:1', 'none'] }))).toBe(false);
    // An `id:` key under priority names nothing, so it is unknown.
    expect(hidden({ and: [] }, withHiddenColumns({ priority: [`id:${engStatus}`] }))).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ status: ['nonsense'] }))).toBe(true);
    expect(
      hidden(
        { and: [] },
        withHiddenColumns({ [`labelGroup:${engLabelGroup}`]: [`id:${engLabel}`] }),
      ),
    ).toBe(false);
    expect(
      hidden({ and: [] }, withHiddenColumns({ [`labelGroup:${hrLabel}`]: [`id:${engLabel}`] })),
    ).toBe(true);
  });

  it('reads names exactly, with a colon in them, and shows one that a visible team has', () => {
    expect(hidden({ and: [] }, withHiddenColumns({ status: ['status:started:Review'] }))).toBe(
      false,
    );
    // HR also has "Review" (started), but the key's lookups don't return it: nothing shows that.
    expect(hidden({ and: [] }, withHiddenColumns({ status: ['status:started:Review'] }))).toBe(
      hidden({ and: [] }, withHiddenColumns({ status: ['status:started:Review'] })),
    );
    // A name only a hidden team has, and one nobody has, are the same answer.
    expect(hidden({ and: [] }, withHiddenColumns({ status: ['status:started:Legal hold'] }))).toBe(
      true,
    );
    expect(hidden({ and: [] }, withHiddenColumns({ status: ['status:started:No such'] }))).toBe(
      true,
    );
    expect(hidden({ and: [] }, withHiddenColumns({ status: ['status:completed:Review'] }))).toBe(
      true,
    );
    expect(hidden({ and: [] }, withHiddenColumns({ label: ['label:Bug', 'label:Ops'] }))).toBe(
      false,
    );
    expect(hidden({ and: [] }, withHiddenColumns({ label: ['label:Bug: p1'] }))).toBe(true);
    expect(hidden({ and: [] }, withHiddenColumns({ label: ['label:bug'] }))).toBe(true);
  });

  it('hides both fields together: a hidden display hides a harmless filter and the reverse', () => {
    const harmless = cond('priority', '1', 'eq');
    expect(hidden(harmless, withHiddenColumns({ status: [`id:${hrStatus}`] }))).toBe(true);
    expect(hidden(cond('team', [HR]), DEFAULT_VIEW_STATE)).toBe(true);
    // One answer for the pair: `viewOutputs` gives both fields HIDDEN_SETTINGS or neither.
    expect(HIDDEN_SETTINGS.hidden).toBe(true);
  });

  describe('a stored filter that cannot be read (checked on the stored value, not on `{or: []}`)', () => {
    it.each([
      ['not an object', 'text'],
      ['null', null],
      [
        'a node that is both a group and a condition',
        { and: [], field: 'team', op: 'in', value: [HR] },
      ],
      ['an unknown key on a condition', { field: 'team', op: 'in', value: [ENG], note: HR }],
      ['a condition on a field the model does not have', cond('hr.team', [HR])],
      [
        'a condition with an op the filter does not have',
        { field: 'team', op: 'near', value: [ENG] },
      ],
      ['a hidden uuid in a number field', cond('estimate', HR, 'eq')],
      ['a hidden uuid in a date field', cond('dueDate', [HR])],
      [
        'a list over the limit',
        cond(
          'team',
          Array.from({ length: 501 }, () => ENG),
        ),
      ],
    ])('hides both fields for %s', (_name, filters) => {
      expect(hidden(filters)).toBe(true);
    });

    it('does not read a hidden id out of a damaged filter and show the rest', () => {
      const stored = { and: [cond('team', [ENG])], extra: { team: HR } };
      expect(readStoredSettings({ filters: stored, display: DEFAULT_VIEW_STATE })).toMatchObject({
        blocked: true,
        filter: null,
        refs: [],
      });
    });
  });

  it('reads a damaged display as readViewState does, so what is returned is what was checked', () => {
    // Invalid fields fall back to defaults and the unknown one is dropped: none of them is shown.
    expect(hidden({ and: [] }, { grouping: 12, hiddenColumns: 'x', extra: { team: HR } })).toBe(
      false,
    );
    expect(hidden({ and: [] }, 'junk')).toBe(false);
    expect(hidden({ and: [] }, null)).toBe(false);
  });

  it('counts a limited key with an empty team list as limited: it sees no team at all', () => {
    const none: ViewScopeLookups = {
      ...lookups,
      team: () => undefined,
      status: () => undefined,
      label: (id) => (id === workspaceLabel ? { teamId: null } : undefined),
      labelNameTeams: () => [],
    };
    const check = (filters: unknown) =>
      settingsHidden(readStoredSettings({ filters, display: DEFAULT_VIEW_STATE }), none);
    expect(check(cond('team', [ENG]))).toBe(true);
    expect(check(cond('labels', [workspaceLabel]))).toBe(false);
  });
});

describe('the rule against a model of the spec (property)', () => {
  type Value =
    'eng' | 'engStatus' | 'workspaceLabel' | 'me' | 'hr' | 'hrStatus' | 'hrLabel' | 'gone' | 'junk';
  const VISIBLE: ReadonlySet<Value> = new Set(['eng', 'engStatus', 'workspaceLabel', 'me']);
  const FIELD: Record<Value, string> = {
    eng: 'team',
    engStatus: 'status',
    workspaceLabel: 'labels',
    me: 'assignee',
    hr: 'team',
    hrStatus: 'status',
    hrLabel: 'labels',
    gone: 'labels',
    junk: 'labels',
  };
  const ID: Record<Value, string> = {
    eng: ENG,
    engStatus,
    workspaceLabel,
    me: 'me',
    hr: HR,
    hrStatus,
    hrLabel,
    gone,
    junk: 'not-an-id',
  };
  type Tree = { leaf: Value } | { and: Tree[] } | { or: Tree[] };
  const tree: fc.Arbitrary<Tree> = fc.letrec<{ tree: Tree }>((tie) => ({
    tree: fc.oneof(
      { depthSize: 'small', maxDepth: 6 },
      fc
        .constantFrom<Value>(
          'eng',
          'engStatus',
          'workspaceLabel',
          'me',
          'hr',
          'hrStatus',
          'hrLabel',
          'gone',
          'junk',
        )
        .map((leaf) => ({ leaf })),
      fc.array(tie('tree'), { maxLength: 4 }).map((and) => ({ and })),
      fc.array(tie('tree'), { maxLength: 4 }).map((or) => ({ or })),
    ),
  })).tree;
  const toFilter = (node: Tree): Filter => {
    if ('leaf' in node) {
      return { field: FIELD[node.leaf], op: 'in', value: [ID[node.leaf]] };
    }
    return 'and' in node ? { and: node.and.map(toFilter) } : { or: node.or.map(toFilter) };
  };
  // The model: hidden iff some leaf, at any depth, is a value the key doesn't see.
  const modelHidden = (node: Tree): boolean =>
    'leaf' in node
      ? !VISIBLE.has(node.leaf)
      : ('and' in node ? node.and : node.or).some(modelHidden);

  it('hides exactly when some value, at any depth of and/or, is one the key cannot see', () => {
    fc.assert(
      fc.property(tree, (node) => {
        expect(hidden(toFilter(node))).toBe(modelHidden(node));
      }),
      propertyParameters({ seed: 21_701, numRuns: 500 }, { full: true }),
    );
  });
});
