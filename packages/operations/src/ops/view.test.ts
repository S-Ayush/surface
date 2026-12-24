// PLAN-021 S7a, SPEC-021 §3.4, §5.2, §6: the input shapes, the permission of view.create and
// view.update (a key limited to some teams, a personal view), and what their optimistic updates
// predict. The client drops an optimistic row its model rejects, so every row is parsed with the
// shared client model. The server's rules run in server/test/view-handlers.test.ts.
//
// Mutations this file is written to catch (it has NOT been run: M2's testing hold):
// - the personal-view permission checks the creator instead of the owner;
// - a limited key may write a workspace or personal view;
// - an optimistic update that writes `updatedAt` when nothing changed;
// - an owner given on a personal view that isn't refused;
// - the groups of a moved view not recomputed.
import {
  DEFAULT_PROJECT_VIEW_STATE,
  DEFAULT_VIEW_STATE,
  isUuid,
  userActor,
  type ApiKeyScope,
} from '@surface/domain';
import { PRODUCTION_MODELS } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { evaluatePermission } from '../permission.js';
import {
  canonicalJson,
  VIEW_MAKE_PERSONAL_MESSAGE,
  VIEW_PERSONAL_OWNER_MESSAGE,
  viewCreate,
  viewUpdate,
} from './view.js';

const ME = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const SAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';
const ENG = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const SEC = '0192f0c1-7e5a-7b3c-9d4e-0000000000e2';
const VIEW = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const NEW_ID = '0192f0c1-7e5a-7b3c-9d4e-0000000000f1';
const NOW = new Date('2026-12-01T10:00:00.000Z');
const BEFORE = '2026-11-30T10:00:00.000Z';

const MODELS = new Map<string, (typeof PRODUCTION_MODELS)[number]>(
  PRODUCTION_MODELS.map((m) => [m.name, m]),
);

type Store = OptimisticStore & { rows: Map<string, Map<string, StoreRow>> };

function fakeStore(seed: Record<string, StoreRow[]> = {}): Store {
  const rows = new Map<string, Map<string, StoreRow>>();
  const table = (model: string) => {
    let t = rows.get(model);
    if (!t) rows.set(model, (t = new Map<string, StoreRow>()));
    return t;
  };
  for (const [model, list] of Object.entries(seed)) {
    for (const row of list) table(model).set(String(row['id']), row);
  }
  const get = (model: string, ref: string): StoreRow | undefined => {
    if (model === 'User' && ref === 'me') return table(model).get(ME);
    if (isUuid(ref)) return table(model).get(ref);
    return [...table(model).values()].find((row) => row['key'] === ref || row['name'] === ref);
  };
  const put = (model: string, row: StoreRow) => {
    const def = MODELS.get(model);
    if (!def) throw new Error(`unknown model ${model}`);
    const parsed: StoreRow = def.rowSchema.parse(row);
    table(model).set(String(parsed['id']), parsed);
  };
  return {
    rows,
    now: NOW,
    get,
    neighbour: () => undefined,
    insert: put,
    patch: (model, ref, changes) => {
      const row = get(model, ref);
      if (row) put(model, { ...row, ...changes });
    },
    find: (model, fields) =>
      [...table(model).values()].filter((row) =>
        Object.entries(fields).every(([field, value]) => row[field] === value),
      ),
    archive: () => undefined,
    unarchive: () => undefined,
    remove: (model, ref) => {
      const id = get(model, ref)?.['id'];
      if (typeof id === 'string') table(model).delete(id);
    },
  };
}

const user = (id: string, role: 'admin' | 'member'): StoreRow => ({
  id,
  name: id === ME ? 'Me' : 'Sam',
  role,
  active: true,
});
const team = (id: string, key: string, isPrivate: boolean): StoreRow => ({
  id,
  key,
  name: key,
  private: isPrivate,
});

const viewRow = (patch: StoreRow = {}): StoreRow => ({
  id: VIEW,
  model: 'issue',
  name: 'Open bugs',
  description: '',
  icon: null,
  color: null,
  scope: 'workspace',
  teamId: null,
  ownerId: ME,
  creatorId: ME,
  filters: { or: [] },
  display: DEFAULT_VIEW_STATE,
  groups: ['workspace'],
  createdAt: BEFORE,
  updatedAt: BEFORE,
  ...patch,
});

const world = (view: StoreRow = viewRow(), role: 'admin' | 'member' = 'member'): Store =>
  fakeStore({
    User: [user(ME, role), user(SAM, 'member')],
    Team: [team(ENG, 'ENG', false), team(SEC, 'SEC', true)],
    TeamMembership: [{ id: 'm1', teamId: SEC, userId: ME }],
    CustomView: [view],
  });

const FILTER = { field: 'priority', op: 'eq', value: 1 } as const;
const viewOf = (store: Store): StoreRow | undefined => store.rows.get('CustomView')?.get(VIEW);

describe('view.create input', () => {
  const parse = (input: unknown) => viewCreate.input.safeParse(input);
  it('takes a workspace, personal or team scope, and trims the name', () => {
    for (const scope of ['workspace', 'personal', { team: 'ENG' }]) {
      expect(parse({ name: ' Bugs ', scope, filters: FILTER }).success, JSON.stringify(scope)).toBe(
        true,
      );
    }
    const parsed = parse({ name: '  Bugs  ', scope: 'workspace', filters: FILTER });
    expect(parsed.success && parsed.data.name).toBe('Bugs');
  });
  it('refuses a name of 0 or 81 characters, a long description, a bad icon and a bad colour', () => {
    const base = { scope: 'workspace', filters: FILTER };
    expect(parse({ ...base, name: '   ' }).success).toBe(false);
    expect(parse({ ...base, name: 'x'.repeat(81) }).success).toBe(false);
    expect(parse({ ...base, name: 'x'.repeat(80) }).success).toBe(true);
    expect(parse({ ...base, name: 'a', description: 'x'.repeat(256) }).success).toBe(false);
    expect(parse({ ...base, name: 'a', icon: 'not-an-icon' }).success).toBe(false);
    expect(parse({ ...base, name: 'a', color: 'blue' }).success).toBe(true);
    expect(parse({ ...base, name: 'a', color: '#12345' }).success).toBe(false);
    expect(parse({ ...base, name: 'a', scope: 'team' }).success).toBe(false);
  });
});

describe('view.create and view.update permission (SPEC-021 §5.2)', () => {
  const actor = (apiKey?: ApiKeyScope, userId = ME) =>
    userActor({
      userId,
      role: 'member',
      memberships: [{ teamId: ENG, private: false }],
      ...(apiKey === undefined ? {} : { via: { kind: 'api' as const, apiKey } }),
    });
  const limited: ApiKeyScope = {
    id: 'k',
    permissions: null,
    teamIds: [ENG],
    allowDestructive: false,
  };
  const empty: ApiKeyScope = { ...limited, teamIds: [] };
  const full: ApiKeyScope = { ...limited, teamIds: null };
  const input = (scope: unknown) => ({ name: 'a', scope, filters: FILTER });
  const allowed = (
    op: typeof viewCreate | typeof viewUpdate,
    who: ReturnType<typeof actor>,
    refs: Parameters<typeof evaluatePermission>[2],
    given: unknown,
  ) => evaluatePermission(op, who, refs, given).allowed;

  it('lets a session create a view of any scope', () => {
    for (const scope of ['workspace', 'personal', { team: 'ENG' }]) {
      expect(allowed(viewCreate, actor(), {}, input(scope))).toBe(true);
    }
  });

  it('refuses a workspace or personal view to a key limited to some teams, and to a key with no team', () => {
    for (const key of [limited, empty]) {
      for (const scope of ['workspace', 'personal']) {
        expect(allowed(viewCreate, actor(key), {}, input(scope)), scope).toBe(false);
      }
    }
    expect(allowed(viewCreate, actor(limited), {}, input({ team: 'ENG' }))).toBe(true);
    expect(allowed(viewCreate, actor(full), {}, input('personal'))).toBe(true);
  });

  it('names the key limit in the reason, with no value in it', () => {
    const result = evaluatePermission(viewCreate, actor(limited), {}, input('personal'));
    expect(result.allowed).toBe(false);
    expect(!result.allowed && result.reason).toBe(
      "This API key is limited to some teams, so it can't use personal views. Use a key for all teams.",
    );
  });

  it('lets only its owner update a personal view, and any user a shared one', () => {
    const personal = { view: { id: VIEW, scope: 'personal', ownerId: ME } };
    expect(allowed(viewUpdate, actor(), personal, { view: VIEW })).toBe(true);
    expect(allowed(viewUpdate, actor(undefined, SAM), personal, { view: VIEW })).toBe(false);
    const shared = { view: { id: VIEW, scope: 'team', ownerId: SAM } };
    expect(allowed(viewUpdate, actor(), shared, { view: VIEW })).toBe(true);
  });

  it('refuses a limited key a workspace view, and a move to workspace or personal', () => {
    const ws = { view: { id: VIEW, scope: 'workspace', ownerId: SAM } };
    expect(allowed(viewUpdate, actor(limited), ws, { view: VIEW })).toBe(false);
    expect(allowed(viewUpdate, actor(full), ws, { view: VIEW })).toBe(true);
    const inTeam = { view: { id: VIEW, scope: 'team', ownerId: SAM } };
    for (const scope of ['workspace', 'personal']) {
      expect(allowed(viewUpdate, actor(limited), inTeam, { view: VIEW, scope })).toBe(false);
    }
    expect(allowed(viewUpdate, actor(limited), inTeam, { view: VIEW, name: 'x' })).toBe(true);
  });

  it('refuses a view that was not resolved', () => {
    expect(allowed(viewUpdate, actor(), {}, { view: VIEW })).toBe(false);
  });
});

describe('view.create optimistic', () => {
  it('predicts the row the server writes: owner, creator, groups, defaults', () => {
    const store = world();
    viewCreate.optimistic?.(store, {
      id: NEW_ID,
      name: 'Urgent',
      scope: 'personal',
      filters: FILTER,
    });
    expect(store.rows.get('CustomView')?.get(NEW_ID)).toMatchObject({
      scope: 'personal',
      teamId: null,
      ownerId: ME,
      creatorId: ME,
      description: '',
      groups: [`user:${ME}`],
      display: DEFAULT_VIEW_STATE,
      createdAt: NOW.toISOString(),
    });
  });

  it('puts a public team view in workspace and a private team view in its team group', () => {
    const store = world();
    viewCreate.optimistic?.(store, {
      id: NEW_ID,
      name: 'Eng',
      scope: { team: 'ENG' },
      filters: FILTER,
    });
    expect(store.rows.get('CustomView')?.get(NEW_ID)?.['groups']).toEqual(['workspace']);
    const second = world();
    viewCreate.optimistic?.(second, {
      id: NEW_ID,
      name: 'Sec',
      scope: { team: 'SEC' },
      filters: FILTER,
    });
    expect(second.rows.get('CustomView')?.get(NEW_ID)?.['groups']).toEqual([`team:${SEC}`]);
  });

  it('predicts nothing without an id, or for a team the replica does not hold', () => {
    const store = world();
    viewCreate.optimistic?.(store, { name: 'a', scope: 'workspace', filters: FILTER });
    viewCreate.optimistic?.(store, {
      id: NEW_ID,
      name: 'a',
      scope: { team: 'NOPE' },
      filters: FILTER,
    });
    expect(store.rows.get('CustomView')?.size).toBe(1);
  });
});

describe('view.update optimistic', () => {
  it('renames and stamps updatedAt', () => {
    const store = world();
    viewUpdate.optimistic?.(store, { view: VIEW, name: 'Bugs' });
    expect(viewOf(store)).toMatchObject({ name: 'Bugs', updatedAt: NOW.toISOString() });
  });

  it('leaves the row, and updatedAt, alone when nothing changes', () => {
    const store = world();
    viewUpdate.optimistic?.(store, { view: VIEW, name: 'Open bugs', filters: { or: [] } });
    viewUpdate.optimistic?.(store, { view: VIEW, scope: 'workspace' });
    expect(viewOf(store)?.['updatedAt']).toBe(BEFORE);
  });

  it('recomputes the groups when the view moves to a private team, and back to workspace', () => {
    const store = world();
    viewUpdate.optimistic?.(store, { view: VIEW, scope: { team: 'SEC' } });
    expect(viewOf(store)).toMatchObject({ scope: 'team', teamId: SEC, groups: [`team:${SEC}`] });
    viewUpdate.optimistic?.(store, { view: VIEW, scope: 'workspace' });
    expect(viewOf(store)).toMatchObject({
      scope: 'workspace',
      teamId: null,
      groups: ['workspace'],
    });
  });

  it('makes a view personal for its owner: the actor owns it, the creator stays', () => {
    const store = world(viewRow({ ownerId: ME, creatorId: SAM }));
    viewUpdate.optimistic?.(store, { view: VIEW, scope: 'personal' });
    expect(viewOf(store)).toMatchObject({
      scope: 'personal',
      ownerId: ME,
      creatorId: SAM,
      groups: [`user:${ME}`],
    });
  });

  it('refuses an owner on a personal view, or with scope personal, with the server message', () => {
    const personal = world(viewRow({ scope: 'personal', groups: [`user:${ME}`] }));
    expect(() => viewUpdate.optimistic?.(personal, { view: VIEW, owner: SAM })).toThrow(
      new OptimisticRefusal(VIEW_PERSONAL_OWNER_MESSAGE),
    );
    const shared = world();
    expect(() =>
      viewUpdate.optimistic?.(shared, { view: VIEW, owner: SAM, scope: 'personal' }),
    ).toThrow(OptimisticRefusal);
  });

  it("refuses making someone else's view personal unless the actor is an Admin", () => {
    const other = viewRow({ ownerId: SAM });
    expect(() => viewUpdate.optimistic?.(world(other), { view: VIEW, scope: 'personal' })).toThrow(
      new OptimisticRefusal(VIEW_MAKE_PERSONAL_MESSAGE),
    );
    const admin = world(other, 'admin');
    viewUpdate.optimistic?.(admin, { view: VIEW, scope: 'personal' });
    expect(viewOf(admin)?.['ownerId']).toBe(ME);
  });

  it('predicts nothing when the new owner cannot be in a private team', () => {
    const store = world();
    viewUpdate.optimistic?.(store, { view: VIEW, scope: { team: 'SEC' }, owner: SAM });
    expect(viewOf(store)?.['scope']).toBe('workspace');
  });

  it('gives the same rows when rebuilt twice (SPEC-011 §6.3)', () => {
    const a = world();
    const b = world();
    const input = { view: VIEW, name: 'Z', filters: FILTER, scope: { team: 'ENG' } } as const;
    viewUpdate.optimistic?.(a, input);
    viewUpdate.optimistic?.(b, input);
    expect(canonicalJson(viewOf(a))).toBe(canonicalJson(viewOf(b)));
  });
});

describe('canonicalJson', () => {
  it('ignores key order, keeps array order', () => {
    expect(canonicalJson({ a: 1, b: { d: 1, c: 2 } })).toBe(
      canonicalJson({ b: { c: 2, d: 1 }, a: 1 }),
    );
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});

// PLAN-034 S3, SPEC-034 AC-3: a project view is made with `model: 'project'` and its own display.
describe('project views (SPEC-034 §4)', () => {
  it('accepts model project with a project display, and an issue display for an issue view', () => {
    const base = {
      name: 'Late projects',
      scope: 'personal',
      filters: { field: 'status', op: 'in', value: ['started'] },
    };
    expect(
      viewCreate.input.safeParse({ ...base, model: 'project', display: DEFAULT_PROJECT_VIEW_STATE })
        .success,
    ).toBe(true);
    expect(viewCreate.input.safeParse({ ...base, display: DEFAULT_VIEW_STATE }).success).toBe(true);
    expect(viewCreate.input.safeParse({ ...base, model: 'document' }).success).toBe(false);
    expect(
      viewCreate.input.safeParse({ ...base, display: { version: 1, grouping: 'nope' } }).success,
    ).toBe(false);
  });
});
