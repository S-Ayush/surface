// PLAN-021 S2, SPEC-021 AC-9 and AC-25 (scope-check part), E2, E3, E27, E56: every item of §4.4,
// the exact messages, names with `:` read through `parseGroupKey`, personal skips item 2.
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import {
  dropUnresolvable,
  viewScopeProblems,
  viewScopeReferences,
  VIEW_SCOPE_UNKNOWN_MESSAGE,
  type ViewScope,
} from './view-scope.js';
import {
  DES,
  ENG,
  HR,
  indexedLookups,
  LABELS,
  scanLookups,
  STATUSES,
  UNKNOWN,
  USERS,
  uid,
} from './view-scope-world.js';
import { DEFAULT_VIEW_STATE, type ViewState } from './view-state.js';
import { idKey, labelNameKey, namedStatusKey } from './view-state-keys.js';

const WORKSPACE: ViewScope = { kind: 'workspace' };
const PERSONAL: ViewScope = { kind: 'personal' };
const teamScope = (teamId: string): ViewScope => ({ kind: 'team', teamId });

const IN_DES = [DES.id];
const IN_NONE: string[] = [];
const IN_BOTH = [DES.id, HR.id];

const cond = (field: string, value: unknown, op = 'in'): Filter => ({ field, op, value }) as Filter;
const display = (hiddenColumns: Record<string, string[]>, extra: Partial<ViewState> = {}) =>
  ({ ...DEFAULT_VIEW_STATE, ...extra, hiddenColumns }) as ViewState;

const NOT_FOUND = (path: string) => ({
  code: 'NOT_FOUND',
  message: VIEW_SCOPE_UNKNOWN_MESSAGE,
  path,
});
const WORKSPACE_NAMES = (key: string, path: string) => ({
  code: 'INVALID_INPUT',
  message: `A workspace view can't name ${key}, a private team. Make it a ${key} view or a personal view instead.`,
  path,
});

describe('item 1: every id and name must resolve for the actor', () => {
  it('passes ids the actor sees, users included, and `me`', () => {
    const filter: Filter = {
      and: [
        cond('team', [ENG.id]),
        cond('status', [uid(10)]),
        cond('labels', [uid(20)]),
        cond('assignee', ['me']),
        cond('creator', USERS[0]),
        cond('status.category', 'started', 'eq'),
        cond('assignee', true, 'exists'),
      ],
    };
    expect(viewScopeProblems(filter, null, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
  });

  it('answers an unknown id with NOT_FOUND, the one message and the path', () => {
    const filter: Filter = { and: [cond('team', [ENG.id, UNKNOWN.team])] };
    expect(viewScopeProblems(filter, null, WORKSPACE, scanLookups(IN_NONE))).toEqual([
      NOT_FOUND('filters.and[0].value[1]'),
    ]);
  });

  it('answers an id of a private team the actor cannot see exactly like an unknown one (item 8)', () => {
    const lookups = scanLookups(IN_NONE);
    for (const [field, hidden, unknown] of [
      ['team', DES.id, UNKNOWN.team],
      ['status', uid(15), UNKNOWN.status],
      ['labels', uid(22), UNKNOWN.label],
    ] as const) {
      const a = viewScopeProblems(cond(field, [hidden]), null, WORKSPACE, lookups);
      const b = viewScopeProblems(cond(field, [unknown]), null, WORKSPACE, lookups);
      expect(a).toEqual(b);
      expect(a).toEqual([NOT_FOUND('filters.value[0]')]);
    }
  });

  it('compares ids without case', () => {
    const upper = ENG.id.toUpperCase();
    expect(viewScopeProblems(cond('team', [upper]), null, WORKSPACE, scanLookups(IN_NONE))).toEqual(
      [],
    );
    // A private team's id in capitals is as invisible as in lower case.
    expect(
      viewScopeProblems(
        cond('team', [DES.id.toUpperCase()]),
        null,
        WORKSPACE,
        scanLookups(IN_NONE),
      ),
    ).toEqual([NOT_FOUND('filters.value[0]')]);
  });

  it('treats a value that is no id as unknown, whatever its type', () => {
    for (const value of ['not-an-id', 7, '', 'ME']) {
      expect(
        viewScopeProblems(cond('team', [value], 'in'), null, WORKSPACE, scanLookups(IN_NONE)),
      ).toEqual([NOT_FOUND('filters.value[0]')]);
    }
  });

  it('uses the path of the request, with a scalar value and the root condition', () => {
    expect(
      viewScopeProblems(cond('team', UNKNOWN.team, 'eq'), null, WORKSPACE, scanLookups(IN_NONE)),
    ).toEqual([NOT_FOUND('filters.value')]);
  });

  it('is the same for a key narrowed to some teams (lookups cut to ENG) as for an unknown value (E56)', () => {
    const narrowed = {
      ...scanLookups(IN_DES),
      team: (id: string) => (id === ENG.id ? ENG : undefined),
      status: () => undefined,
      statusNameTeams: () => [],
    };
    const d = display({ status: [namedStatusKey('started', 'Only DES')] });
    const unknown = display({ status: [namedStatusKey('started', 'Nowhere at all')] });
    expect(viewScopeProblems(null, d, PERSONAL, narrowed)).toEqual(
      viewScopeProblems(null, unknown, PERSONAL, narrowed),
    );
    expect(viewScopeProblems(null, d, PERSONAL, narrowed)).toEqual([
      NOT_FOUND('display.hiddenColumns.status[0]'),
    ]);
    // The same name for the owner who sees DES passes (personal skips item 2).
    expect(viewScopeProblems(null, d, PERSONAL, scanLookups(IN_DES))).toEqual([]);
  });
});

describe('item 2: every team, status and label must be visible to the whole scope', () => {
  it('refuses a private team the actor is in, with the spec message (E2)', () => {
    expect(viewScopeProblems(cond('team', [DES.id]), null, WORKSPACE, scanLookups(IN_DES))).toEqual(
      [WORKSPACE_NAMES('DES', 'filters.value[0]')],
    );
    expect(
      viewScopeProblems(cond('status', [uid(15)]), null, WORKSPACE, scanLookups(IN_DES)),
    ).toEqual([WORKSPACE_NAMES('DES', 'filters.value[0]')]);
    expect(
      viewScopeProblems(cond('labels', [uid(22)]), null, WORKSPACE, scanLookups(IN_DES)),
    ).toEqual([WORKSPACE_NAMES('DES', 'filters.value[0]')]);
  });

  it('allows workspace labels and public teams in a workspace view', () => {
    const filter: Filter = { and: [cond('labels', [uid(20), uid(21)]), cond('team', [ENG.id])] };
    expect(viewScopeProblems(filter, null, WORKSPACE, scanLookups(IN_BOTH))).toEqual([]);
  });

  it("allows a private team's own rows in its own team view, and nobody else's", () => {
    const own = {
      and: [cond('team', [DES.id]), cond('status', [uid(15)]), cond('labels', [uid(22)])],
    };
    expect(viewScopeProblems(own, null, teamScope(DES.id), scanLookups(IN_BOTH))).toEqual([]);
    expect(
      viewScopeProblems(cond('team', [HR.id]), null, teamScope(DES.id), scanLookups(IN_BOTH)),
    ).toEqual([
      {
        code: 'INVALID_INPUT',
        message:
          "A team view can't name HR, a private team. Make it a HR view or a personal view instead.",
        path: 'filters.value[0]',
      },
    ]);
  });

  it("refuses a private team in a public team's view", () => {
    expect(
      viewScopeProblems(cond('team', [DES.id]), null, teamScope(ENG.id), scanLookups(IN_DES)),
    ).toHaveLength(1);
  });

  it('skips item 2 in a personal scope', () => {
    const filter: Filter = { and: [cond('team', [DES.id]), cond('status', [uid(15)])] };
    expect(viewScopeProblems(filter, null, PERSONAL, scanLookups(IN_DES))).toEqual([]);
  });

  it('runs item 2 only when item 1 found nothing', () => {
    const filter: Filter = { and: [cond('team', [DES.id]), cond('team', [UNKNOWN.team])] };
    expect(viewScopeProblems(filter, null, WORKSPACE, scanLookups(IN_DES))).toEqual([
      NOT_FOUND('filters.and[1].value[0]'),
    ]);
  });

  it('judges each condition alone at every depth: an or does not excuse an id (E27)', () => {
    const filter: Filter = {
      and: [
        cond('team', [ENG.id]),
        { or: [cond('team', [ENG.id]), { and: [cond('status', [uid(10), uid(11), uid(15)])] }] },
      ],
    };
    expect(viewScopeProblems(filter, null, WORKSPACE, scanLookups(IN_DES))).toEqual([
      WORKSPACE_NAMES('DES', 'filters.and[1].or[1].and[0].value[2]'),
    ]);
    const deep: Filter = {
      and: [{ or: [{ and: [{ or: [{ and: [cond('team', [UNKNOWN.team])] }] }] }] }],
    };
    expect(viewScopeProblems(deep, null, WORKSPACE, scanLookups(IN_DES))).toEqual([
      NOT_FOUND('filters.and[0].or[0].and[0].or[0].and[0].value[0]'),
    ]);
  });

  it('does not stop at the first problem: every path is returned', () => {
    const filter: Filter = { and: [cond('team', [DES.id, HR.id])] };
    expect(viewScopeProblems(filter, null, WORKSPACE, scanLookups(IN_BOTH))).toEqual([
      WORKSPACE_NAMES('DES', 'filters.and[0].value[0]'),
      WORKSPACE_NAMES('HR', 'filters.and[0].value[1]'),
    ]);
  });
});

describe('item 7: names in display.hiddenColumns', () => {
  it('reads a status name with colons whole', () => {
    const d = display({ status: [namedStatusKey('started', "Won't fix: later")] });
    expect(viewScopeProblems(null, d, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
    expect(namedStatusKey('started', "Won't fix: later")).toBe("status:started:Won't fix: later");
  });

  it('reads a label name with colons whole', () => {
    const d = display({ label: [labelNameKey('Ticket: p2')] });
    expect(viewScopeProblems(null, d, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
    // `Bug: p1` is a label of DES only: for a member it is item 2, for anyone else unknown.
    const p1 = display({ label: [labelNameKey('Bug: p1')] });
    expect(viewScopeProblems(null, p1, WORKSPACE, scanLookups(IN_DES))).toEqual([
      WORKSPACE_NAMES('DES', 'display.hiddenColumns.label[0]'),
    ]);
    expect(viewScopeProblems(null, p1, WORKSPACE, scanLookups(IN_NONE))).toEqual([
      NOT_FOUND('display.hiddenColumns.label[0]'),
    ]);
  });

  it('a name any team of the scope has passes, whatever other teams have it', () => {
    const review = display({ status: [namedStatusKey('started', 'Review')] });
    expect(viewScopeProblems(null, review, WORKSPACE, scanLookups(IN_DES))).toEqual([]);
    const shared = display({ label: [labelNameKey('Shared')] });
    expect(viewScopeProblems(null, shared, WORKSPACE, scanLookups(IN_DES))).toEqual([]);
    // A workspace label of the same name also carries it.
    const bug = display({ label: [labelNameKey('Bug')] });
    expect(viewScopeProblems(null, bug, WORKSPACE, scanLookups(IN_DES))).toEqual([]);
  });

  it('a name only a private team has: item 2 for a member, unknown for anyone else (AC-9)', () => {
    const only = display({ status: ['status:started:Only DES'] });
    const nowhere = display({ status: ['status:started:Nowhere'] });
    expect(viewScopeProblems(null, only, WORKSPACE, scanLookups(IN_DES))).toEqual([
      WORKSPACE_NAMES('DES', 'display.hiddenColumns.status[0]'),
    ]);
    expect(viewScopeProblems(null, only, WORKSPACE, scanLookups(IN_NONE))).toEqual(
      viewScopeProblems(null, nowhere, WORKSPACE, scanLookups(IN_NONE)),
    );
    // The category is part of the name: the same text in another category is another name.
    const wrongCategory = display({ status: ['status:completed:Only DES'] });
    expect(viewScopeProblems(null, wrongCategory, PERSONAL, scanLookups(IN_DES))).toEqual([
      NOT_FOUND('display.hiddenColumns.status[0]'),
    ]);
  });

  it('names the first private team by name when several have the name', () => {
    const pair = display({ label: [labelNameKey('Pair')] });
    expect(viewScopeProblems(null, pair, WORKSPACE, scanLookups(IN_BOTH))).toEqual([
      WORKSPACE_NAMES('DES', 'display.hiddenColumns.label[0]'),
    ]);
  });

  it('skips none and value keys, and treats an unreadable key as an unknown name', () => {
    const d = display({
      priority: ['value:3', 'none'],
      statusType: ['value:started'],
      status: ['garbage', 'status:nocategory:x', 'id:not-a-uuid', ''],
    });
    expect(viewScopeProblems(null, d, WORKSPACE, scanLookups(IN_NONE))).toEqual([
      NOT_FOUND('display.hiddenColumns.status[0]'),
      NOT_FOUND('display.hiddenColumns.status[1]'),
      NOT_FOUND('display.hiddenColumns.status[2]'),
      NOT_FOUND('display.hiddenColumns.status[3]'),
    ]);
  });

  it('reads an id key by its grouping', () => {
    const ok = display({
      status: [idKey(uid(10))],
      assignee: [idKey(USERS[0] ?? ''), 'none'],
      team: [idKey(ENG.id)],
      label: [idKey(uid(20))],
    });
    expect(viewScopeProblems(null, ok, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
    // A status id under the assignee grouping is no user.
    const wrong = display({ assignee: [idKey(uid(10))] });
    expect(viewScopeProblems(null, wrong, WORKSPACE, scanLookups(IN_NONE))).toEqual([
      NOT_FOUND('display.hiddenColumns.assignee[0]'),
    ]);
    // Priority and status type have no ids.
    const none = display({ priority: [idKey(ENG.id)] });
    expect(viewScopeProblems(null, none, PERSONAL, scanLookups(IN_NONE))).toEqual([
      NOT_FOUND('display.hiddenColumns.priority[0]'),
    ]);
  });

  it('checks label groups: the grouping, the sub-grouping and the labelGroup keys', () => {
    const d = display(
      { [`labelGroup:${uid(22)}`]: [idKey(uid(21))] },
      { grouping: { labelGroup: uid(21) }, subGrouping: { labelGroup: uid(24) } },
    );
    expect(viewScopeProblems(null, d, WORKSPACE, scanLookups(IN_NONE))).toEqual([
      NOT_FOUND('display.subGrouping.labelGroup'),
      NOT_FOUND('display.hiddenColumns.labelGroup'),
    ]);
    expect(viewScopeProblems(null, d, WORKSPACE, scanLookups(IN_BOTH))).toEqual([
      WORKSPACE_NAMES('HR', 'display.subGrouping.labelGroup'),
      WORKSPACE_NAMES('DES', 'display.hiddenColumns.labelGroup'),
    ]);
    expect(viewScopeProblems(null, d, PERSONAL, scanLookups(IN_BOTH))).toEqual([]);
  });

  it('never puts the value of a labelGroup key in the path', () => {
    const d = display({ [`labelGroup:${UNKNOWN.label}`]: [] });
    const [problem] = viewScopeProblems(null, d, WORKSPACE, scanLookups(IN_NONE));
    expect(problem?.path).toBe('display.hiddenColumns.labelGroup');
    expect(JSON.stringify(problem)).not.toContain(UNKNOWN.label);
  });

  it('keeps repeated keys and ignores a __proto__ key without throwing', () => {
    const repeated = display({ status: [idKey(uid(10)), idKey(uid(10))] });
    expect(viewScopeProblems(null, repeated, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
    const hidden: unknown = JSON.parse('{"__proto__":["label:Bug"]}');
    const proto = { ...DEFAULT_VIEW_STATE, hiddenColumns: hidden } as ViewState;
    expect(viewScopeProblems(null, proto, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
    expect(Object.getPrototypeOf(proto.hiddenColumns)).toBe(Object.prototype);
  });
});

describe('both lookups answer the same', () => {
  it('for ids, names, and every scope', () => {
    const filter: Filter = {
      and: [
        cond('team', [ENG.id, DES.id, UNKNOWN.team]),
        { or: [cond('status', [uid(10), uid(15)]), cond('labels', [uid(22), uid(20)])] },
      ],
    };
    const d = display({ status: ['status:started:Only DES', 'status:started:Review'] });
    for (const member of [IN_NONE, IN_DES, IN_BOTH]) {
      for (const scope of [WORKSPACE, PERSONAL, teamScope(DES.id), teamScope(ENG.id)]) {
        expect(viewScopeProblems(filter, d, scope, scanLookups(member))).toEqual(
          viewScopeProblems(filter, d, scope, indexedLookups(member)),
        );
      }
    }
  });
});

describe('a rename and an empty write run nothing', () => {
  it('has no references, so no problems', () => {
    expect(viewScopeReferences(null, null)).toEqual([]);
    expect(viewScopeProblems(null, null, WORKSPACE, scanLookups(IN_NONE))).toEqual([]);
    expect(
      viewScopeProblems({ and: [] }, DEFAULT_VIEW_STATE, WORKSPACE, scanLookups(IN_NONE)),
    ).toEqual([]);
  });
});

describe('dropUnresolvable (item 4 and 6; E3, E27)', () => {
  const lookups = scanLookups(IN_NONE);

  it('drops stale ids at every level and counts them in the note', () => {
    const filter: Filter = {
      and: [
        cond('labels', [uid(20), UNKNOWN.label]),
        { or: [cond('status', [uid(10), UNKNOWN.status]), { and: [cond('team', [ENG.id])] }] },
      ],
    };
    const result = dropUnresolvable(filter, null, lookups);
    expect(result.filters).toEqual({
      and: [
        cond('labels', [uid(20)]),
        { or: [cond('status', [uid(10)]), { and: [cond('team', [ENG.id])] }] },
      ],
    });
    expect(result.removed).toBe(2);
    expect(result.note).toBe('Removed 2 filter values that no longer exist.');
    expect(result.emptyConditions).toEqual([]);
  });

  it('says "1 filter value that no longer exists" for one', () => {
    const result = dropUnresolvable(cond('labels', [uid(20), UNKNOWN.label]), null, lookups);
    expect(result.note).toBe('Removed 1 filter value that no longer exists.');
  });

  it('marks a condition left with no values and keeps it, never dropping it silently', () => {
    const filter: Filter = {
      or: [cond('labels', [UNKNOWN.label]), cond('team', [ENG.id])],
    };
    const result = dropUnresolvable(filter, null, lookups);
    expect(result.filters).toEqual({ or: [cond('labels', []), cond('team', [ENG.id])] });
    expect(result.emptyConditions).toEqual(['filters.or[0]']);
  });

  it('keeps a single unresolvable value and marks it', () => {
    const result = dropUnresolvable(cond('team', UNKNOWN.team, 'eq'), null, lookups);
    expect(result.filters).toEqual(cond('team', UNKNOWN.team, 'eq'));
    expect(result.emptyConditions).toEqual(['filters']);
    expect(result.removed).toBe(0);
    expect(result.note).toBeUndefined();
  });

  it('keeps `me`, workspace ids the actor sees, and an id that differs only by case', () => {
    const filter = cond('assignee', ['me', USERS[0]?.toUpperCase() ?? ''], 'in');
    expect(dropUnresolvable(filter, null, lookups).filters).toEqual(filter);
  });

  it('drops an invisible private id exactly like an unknown one', () => {
    const a = dropUnresolvable(cond('labels', [uid(22), uid(20)]), null, lookups);
    const b = dropUnresolvable(cond('labels', [UNKNOWN.label, uid(20)]), null, lookups);
    expect(a).toEqual(b);
  });

  it('drops stale hiddenColumns keys and names, keeping none, value and repeats', () => {
    const d = display({
      status: [
        idKey(uid(10)),
        idKey(uid(10)),
        idKey(UNKNOWN.status),
        'status:started:Nowhere',
        'junk',
        'none',
      ],
      label: [labelNameKey('Bug'), labelNameKey('Gone')],
      [`labelGroup:${UNKNOWN.label}`]: [idKey(uid(20))],
    });
    const result = dropUnresolvable(null, d, lookups);
    expect(result.display?.hiddenColumns).toEqual({
      status: [idKey(uid(10)), idKey(uid(10)), 'none'],
      label: [labelNameKey('Bug')],
    });
    expect(result.removed).toBe(5);
  });

  it('never changes its input', () => {
    const filter: Filter = cond('labels', [UNKNOWN.label, uid(20)]);
    const d = display({ label: [labelNameKey('Gone')] });
    const before = JSON.stringify([filter, d]);
    dropUnresolvable(filter, d, lookups);
    expect(JSON.stringify([filter, d])).toBe(before);
  });

  it('leaves a result the check accepts when nothing is left empty', () => {
    const filter: Filter = { and: [cond('labels', [uid(20), UNKNOWN.label])] };
    const d = display({ status: [idKey(UNKNOWN.status)] });
    const result = dropUnresolvable(filter, d, lookups);
    expect(viewScopeProblems(result.filters, result.display, PERSONAL, lookups)).toEqual([]);
  });
});

describe('the world is what the tests think it is', () => {
  it('has a status and a label in each private team', () => {
    expect(STATUSES.some((s) => s.teamId === DES.id)).toBe(true);
    expect(LABELS.some((l) => l.teamId === HR.id)).toBe(true);
  });
});
