// PLAN-021 S2, review fixes: a label group that can't resolve is reset in the value to send
// (SPEC-021 §4.4 item 4; SPEC-020 §4.1, E12); a missing team never accepts a view; the two steps
// run in order (item 5, item 8); `resolveDisplay` counts a stored `{}` as a personal display.
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import { resolveDisplay } from './view-display.js';
import {
  dropUnresolvable,
  viewScopeProblems,
  VIEW_SCOPE_UNKNOWN_MESSAGE,
  type ViewScopeLookups,
} from './view-scope.js';
import { DES, ENG, scanLookups, UNKNOWN, uid } from './view-scope-world.js';
import { DEFAULT_VIEW_STATE, ViewStateSchema, type ViewState } from './view-state.js';
import { idKey } from './view-state-keys.js';

const state = (extra: Partial<ViewState>): ViewState => ({ ...DEFAULT_VIEW_STATE, ...extra });
const NONE: string[] = [];
const IN_DES = [DES.id];

describe('dropUnresolvable resets a label group it cannot resolve (E12)', () => {
  it('resets a missing grouping to Status, and says which', () => {
    const display = state({ grouping: { labelGroup: UNKNOWN.label }, subGrouping: 'assignee' });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toBe('status');
    expect(result.display?.subGrouping).toBe('assignee');
    expect(result.resetGroupings).toEqual(['grouping']);
  });

  it('resets a missing sub-grouping to Status too (SPEC-020 §4.1), not to none', () => {
    const display = state({ grouping: 'assignee', subGrouping: { labelGroup: UNKNOWN.label } });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toBe('assignee');
    expect(result.display?.subGrouping).toBe('status');
    expect(result.resetGroupings).toEqual(['subGrouping']);
    expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
  });

  it('reads a missing sub-grouping as none when the grouping is Status (the readViewState rule)', () => {
    const display = state({ grouping: 'status', subGrouping: { labelGroup: UNKNOWN.label } });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toBe('status');
    expect(result.display?.subGrouping).toBe('none');
    expect(result.resetGroupings).toEqual(['subGrouping']);
    expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
  });

  it('resets both when both are missing, different groups: Status, then none', () => {
    const display = state({
      grouping: { labelGroup: UNKNOWN.label },
      subGrouping: { labelGroup: uid(22) },
    });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toBe('status');
    expect(result.display?.subGrouping).toBe('none');
    expect(result.resetGroupings).toEqual(['grouping', 'subGrouping']);
    expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
  });

  it('resets both when both name the same missing group, ids that differ only in case', () => {
    // Not a valid stored state (the schema refuses it), but a caller may hold it: it must end valid.
    const display = state({
      grouping: { labelGroup: UNKNOWN.label },
      subGrouping: { labelGroup: UNKNOWN.label.toUpperCase() },
    });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toBe('status');
    expect(result.display?.subGrouping).toBe('none');
    expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
  });

  it('gives the same result when it runs twice', () => {
    const display = state({
      grouping: { labelGroup: UNKNOWN.label },
      subGrouping: { labelGroup: uid(22) },
    });
    const once = dropUnresolvable(null, display, scanLookups(NONE));
    const twice = dropUnresolvable(null, once.display, scanLookups(NONE));
    expect(twice.display).toEqual(once.display);
    expect(twice.resetGroupings).toEqual([]);
  });

  it('says which groupings it reset, counts nothing and passes item 1', () => {
    const display = state({
      grouping: { labelGroup: UNKNOWN.label },
      subGrouping: { labelGroup: uid(22) },
    });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.resetGroupings).toEqual(['grouping', 'subGrouping']);
    // Not a removed filter value: no count, no note.
    expect(result.removed).toBe(0);
    expect(result.note).toBeUndefined();
    expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
    // Item 1 no longer refuses it.
    expect(
      viewScopeProblems(null, result.display, { kind: 'personal' }, scanLookups(NONE)),
    ).toEqual([]);
  });

  it('keeps a label group the actor can resolve, an upper-case id included', () => {
    const display = state({ grouping: { labelGroup: uid(22).toUpperCase() } });
    const result = dropUnresolvable(null, display, scanLookups(IN_DES));
    expect(result.display?.grouping).toEqual({ labelGroup: uid(22).toUpperCase() });
    expect(result.resetGroupings).toEqual([]);
    // The same id for an actor outside DES is unresolvable, whatever the letter case.
    const hidden = dropUnresolvable(null, display, scanLookups(NONE));
    expect(hidden.display?.grouping).toBe('status');
    expect(hidden.resetGroupings).toEqual(['grouping']);
  });

  it('never leaves the sub-grouping equal to the grouping after a reset', () => {
    const display = state({ grouping: { labelGroup: UNKNOWN.label }, subGrouping: 'status' });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toBe('status');
    expect(result.display?.subGrouping).toBe('none');
    expect(result.resetGroupings).toEqual(['grouping']);
    expect(ViewStateSchema.safeParse(result.display).success).toBe(true);
  });

  it('keeps a group that moved to the workspace: its id and its team-less row still resolve', () => {
    // `label.moveToWorkspace` keeps the id and clears teamId (SPEC-010, Move to workspace): the
    // stored value can't tell it from a group that was always in the workspace (SPEC-020 E12 asks
    // the other way; reported to the user, behaviour unchanged).
    const display = state({ grouping: { labelGroup: uid(20) } });
    const result = dropUnresolvable(null, display, scanLookups(NONE));
    expect(result.display?.grouping).toEqual({ labelGroup: uid(20) });
    expect(result.resetGroupings).toEqual([]);
  });

  it('treats a hidden private label group like an unknown one and leaves its input alone', () => {
    const display = state({ grouping: { labelGroup: uid(22) } });
    const copy = JSON.stringify(display);
    const hidden = dropUnresolvable(null, display, scanLookups(NONE));
    const unknown = dropUnresolvable(
      null,
      state({ grouping: { labelGroup: UNKNOWN.label } }),
      scanLookups(NONE),
    );
    expect(hidden.display?.grouping).toEqual(unknown.display?.grouping);
    expect(hidden.resetGroupings).toEqual(unknown.resetGroupings);
    expect(JSON.stringify(display)).toBe(copy);
  });
});

describe('a missing team never accepts a view (viewScopeReferences note)', () => {
  const noTeams: ViewScopeLookups = { ...scanLookups(IN_DES), team: () => undefined };
  const NOT_FOUND = (path: string) => ({
    code: 'NOT_FOUND',
    message: VIEW_SCOPE_UNKNOWN_MESSAGE,
    path,
  });

  it('answers NOT_FOUND for a status, label or name whose team the lookups lack', () => {
    const filter: Filter = {
      and: [
        { field: 'status', op: 'in', value: [uid(10)] },
        { field: 'labels', op: 'in', value: [uid(21)] },
        { field: 'team', op: 'in', value: [ENG.id] },
      ],
    };
    const display = state({
      hiddenColumns: { status: ['status:started:Review'], label: ['label:Shared'] },
    });
    expect(viewScopeProblems(filter, display, { kind: 'workspace' }, noTeams)).toEqual([
      NOT_FOUND('filters.and[0].value[0]'),
      NOT_FOUND('filters.and[1].value[0]'),
      NOT_FOUND('filters.and[2].value[0]'),
      NOT_FOUND('display.hiddenColumns.status[0]'),
      NOT_FOUND('display.hiddenColumns.label[0]'),
    ]);
    // Workspace labels need no team, so a lookup without teams still finds them.
    expect(
      viewScopeProblems(
        { field: 'labels', op: 'in', value: [uid(20)] },
        null,
        { kind: 'workspace' },
        noTeams,
      ),
    ).toEqual([]);
  });
});

describe('the two steps run in order (§4.4 items 5 and 8; the implementer’s reading)', () => {
  it('answers an unknown id after a visible private status with NOT_FOUND for the unknown id only', () => {
    const filter: Filter = {
      and: [
        { field: 'status', op: 'in', value: [uid(15)] },
        { field: 'status', op: 'in', value: [UNKNOWN.status] },
      ],
    };
    expect(viewScopeProblems(filter, null, { kind: 'workspace' }, scanLookups(IN_DES))).toEqual([
      {
        code: 'NOT_FOUND',
        message: VIEW_SCOPE_UNKNOWN_MESSAGE,
        path: 'filters.and[1].value[0]',
      },
    ]);
  });
});

describe('resolveDisplay with a stored empty display', () => {
  it('counts {} as the personal display; only a missing one uses the default', () => {
    const compact = { ...DEFAULT_VIEW_STATE, layout: 'board' };
    expect(resolveDisplay({}, compact).layout).toBe('list');
    expect(resolveDisplay(undefined, compact).layout).toBe('board');
    expect(resolveDisplay(null, compact).layout).toBe('board');
  });

  it('keeps hidden ids it reads', () => {
    const hidden = { hiddenColumns: { status: [idKey(uid(10))] } };
    expect(resolveDisplay(hidden, null).hiddenColumns).toEqual(hidden.hiddenColumns);
  });
});

describe('a name whose first match is private and whose second is public', () => {
  // A check that looks only at the first holder would refuse these; one that asks "any team the
  // scope can see" passes them (SPEC-021 §4.4 item 7 (b)).
  const lookups: ViewScopeLookups = {
    ...scanLookups(IN_DES),
    statusNameTeams: () => [DES.id, ENG.id],
    labelNameTeams: () => [DES.id, ENG.id],
  };

  it('passes a status name and a label name in a workspace view', () => {
    const d = state({ hiddenColumns: { status: ['status:started:Any'], label: ['label:Any'] } });
    expect(viewScopeProblems(null, d, { kind: 'workspace' }, lookups)).toEqual([]);
  });

  it('refuses it when the only holder is the private one', () => {
    const only: ViewScopeLookups = { ...lookups, statusNameTeams: () => [DES.id] };
    const d = state({ hiddenColumns: { status: ['status:started:Any'] } });
    expect(viewScopeProblems(null, d, { kind: 'workspace' }, only)).toHaveLength(1);
  });
});
