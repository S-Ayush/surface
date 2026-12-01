// PLAN-021 S7a (SPEC-021 §3.4, §4.4, §5.2, §6; SPEC-011 §4.8): the registered handlers of
// `view.create` and `view.update` on recorded SQL, with no database: the order of the locks, what
// is written (and that a no-op writes nothing), the error order, the fixed messages, and what a
// key limited to some teams may change and is shown. The same rules on a real database, with
// two connections and the sync log, are in view-move-leak.int.test.ts and
// view-narrowed-key-leak.int.test.ts.
//
// NOT RUN: M2's testing hold. Mutations these tests are written to catch:
// (1) take the view row `FOR UPDATE` before the team `FOR SHARE` in update.ts (lock order);
// (2) drop the `row.scope !== ref.scope` comparison (the CONFLICT test);
// (3) call `repo.update` with an empty patch (the no-op test);
// (4) skip `hiddenSettingsOf` for a limited key (the hidden-settings refusal test);
// (5) build the answer without `alwaysHide` for a limited key (the marker test);
// (6) accept `owner` on a personal view (the owner message test);
// (7) skip `userSeesTeam` (the private team owner test).
import { randomUUID } from 'node:crypto';
import { DEFAULT_VIEW_STATE, type Actor } from '@surface/domain';
import { viewCreate, viewUpdate } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { SurfaceError } from '../src/executor/errors.js';
import { HANDLERS } from '../src/handlers/index.js';
import { KEY_HIDDEN_SETTINGS_MESSAGE, VIEW_CHANGED_MESSAGE } from '../src/handlers/views/write.js';
import { HIDDEN_SETTINGS } from '../src/handlers/views/hidden-settings.js';
import { actorFor } from './helpers.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const ME = randomUUID();
const SAM = randomUUID();
const ENG = randomUUID();
const SEC = randomUUID();
const HR = randomUUID();
const VIEW = randomUUID();

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const snakeRow = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [snake(key), value]));

interface TeamFixture {
  id: string;
  key: string;
  name: string;
  private: boolean;
}
const TEAMS: Record<string, TeamFixture> = {
  [ENG]: { id: ENG, key: 'ENG', name: 'Engineering', private: false },
  [SEC]: { id: SEC, key: 'SEC', name: 'Security', private: true },
  [HR]: { id: HR, key: 'HR', name: 'People', private: true },
};

const viewRow = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: VIEW,
  model: 'issue',
  name: 'Open bugs',
  description: '',
  icon: null,
  color: null,
  scope: 'team',
  teamId: ENG,
  ownerId: ME,
  creatorId: ME,
  filters: { field: 'priority', op: 'eq', value: 1 },
  display: DEFAULT_VIEW_STATE,
  syncGroups: ['workspace'],
  createdAt: NOW,
  updatedAt: NOW,
  ...patch,
});

interface Case {
  readonly name: 'view.create' | 'view.update';
  readonly input: Record<string, unknown>;
  readonly actor?: Actor;
  /** The row the lock reads, when it differs from the one the executor resolved. */
  readonly stored?: Record<string, unknown>;
  /** What the executor resolved for `view`, `scope.team` and `owner`. */
  readonly refs?: Record<string, unknown>;
  readonly members?: readonly string[];
  /** Rows the scope lookups find for the actor (teams the actor sees, by id). */
  readonly visibleTeams?: readonly string[];
}

const limitedKey = (teamIds: readonly string[]): Actor =>
  actorFor(
    { id: ME, role: 'member' },
    { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds, allowDestructive: false } },
  );

async function run(c: Case) {
  const found = HANDLERS.find((h) => h.op.name === c.name);
  if (!found) throw new Error(`no handler for ${c.name}`);
  const stored = viewRow(c.stored);
  const { db, statements } = recordingDb((text, params) => {
    const table = /from "(\w+)"/.exec(text)?.[1];
    const columns = (list: string) =>
      list.split(', ').map((column) => column.replace(/^.*"(\w+)"$/, '$1'));
    const pick = (row: Record<string, unknown>) => {
      const list = /^select (.+?) from/.exec(text)?.[1];
      return list === undefined ? [] : columns(list).map((column) => snakeRow(row)[column] ?? null);
    };
    if (table === 'teams') {
      // The lock reads `for share`; the scope lookups read what the actor sees; the answer reads both.
      const ids = params.flat().filter((p): p is string => typeof p === 'string');
      const only = text.includes('for share')
        ? undefined
        : (c.visibleTeams ?? [ENG]).filter((id) => ids.includes(id));
      return Object.values(TEAMS)
        .filter((t) => ids.includes(t.id) && (only === undefined || only.includes(t.id)))
        .map((t) => pick(t as unknown as Record<string, unknown>));
    }
    if (table === 'custom_views') return [pick(stored)];
    if (table === 'users') {
      // The users that were asked for, as the answer reads its owners.
      const asked = params.flat().filter((p): p is string => typeof p === 'string');
      return [ME, SAM].filter((id) => asked.includes(id)).map((id) => pick({ id, name: id }));
    }
    if (table === 'team_memberships') {
      return (c.members ?? []).some((id) => params.includes(id)) ? [pick({ userId: ME })] : [];
    }
    return [];
  });
  const note = (method: string, patch: Record<string, unknown> = {}) => {
    statements.push({ text: `repo.${method}`, params: [patch] });
    return Promise.resolve({ ...stored, ...patch, updatedAt: NOW });
  };
  const repo = {
    insert: (_m: string, row: Record<string, unknown>) => note('insert', row),
    update: (_m: string, _id: string, patch: Record<string, unknown>) => note('update', patch),
  };
  const ctx = {
    actor: c.actor ?? actorFor({ id: ME, role: 'member' }),
    tx: db,
    repo,
    refs: {
      view: { id: VIEW, scope: stored['scope'], teamId: stored['teamId'], ownerId: ME },
      'scope.team': { id: ENG, key: 'ENG', private: false },
      ...c.refs,
    },
    now: () => NOW,
    emit: () => undefined,
    audit: () => undefined,
    publicUrl: 'https://surface.test',
  } as unknown as HandlerContext;
  const input = found.op.input.parse(c.input);
  let error: SurfaceError | undefined;
  let output: unknown;
  try {
    output = await found.run(ctx, input);
  } catch (e) {
    if (!(e instanceof SurfaceError)) throw e;
    error = e;
  }
  const texts = statements.map((s: Statement) => s.text);
  const writes = statements.filter((s: Statement) => s.text.startsWith('repo.'));
  return { texts, writes, error, output };
}

const FILTER = { field: 'priority', op: 'eq', value: 1 };
const indexOf = (texts: string[], pattern: RegExp) => texts.findIndex((t) => pattern.test(t));

describe('view.create (SPEC-021 §6)', () => {
  it('registers a handler for both operations', () => {
    expect(HANDLERS.some((h) => h.op === viewCreate)).toBe(true);
    expect(HANDLERS.some((h) => h.op === viewUpdate)).toBe(true);
  });

  it('locks the team FOR SHARE before the insert, and makes the caller owner and creator', async () => {
    const { texts, writes, error } = await run({
      name: 'view.create',
      input: { name: 'Bugs', scope: { team: 'ENG' }, filters: FILTER },
    });
    expect(error).toBeUndefined();
    const lock = indexOf(texts, /from "teams".* for share$/);
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(texts.indexOf('repo.insert'));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.params[0]).toMatchObject({
      scope: 'team',
      teamId: ENG,
      ownerId: ME,
      creatorId: ME,
      description: '',
      display: DEFAULT_VIEW_STATE,
    });
  });

  it('takes no team lock for a workspace or personal view', async () => {
    for (const scope of ['workspace', 'personal']) {
      const { texts, error } = await run({
        name: 'view.create',
        input: { name: 'Bugs', scope, filters: FILTER },
      });
      expect(error, scope).toBeUndefined();
      expect(
        texts.some((t) => / for share$/.test(t)),
        scope,
      ).toBe(false);
    }
  });

  it('refuses a filter on a team the caller cannot see with the same NOT_FOUND as a missing one, and writes nothing', async () => {
    const hidden = await run({
      name: 'view.create',
      input: {
        name: 'x',
        scope: 'personal',
        filters: { field: 'team', op: 'in', value: [HR] },
      },
    });
    const missing = await run({
      name: 'view.create',
      input: {
        name: 'x',
        scope: 'personal',
        filters: { field: 'team', op: 'in', value: [randomUUID()] },
      },
    });
    expect(hidden.error?.code).toBe('NOT_FOUND');
    expect(hidden.error?.message).toBe(missing.error?.message);
    expect(hidden.error?.details).toEqual(missing.error?.details);
    expect(hidden.writes).toEqual([]);
  });

  it('refuses a private team in a workspace view, naming it, but allows it in a personal one', async () => {
    const filters = { field: 'team', op: 'in', value: [SEC] };
    const shared = await run({
      name: 'view.create',
      input: { name: 'x', scope: 'workspace', filters },
      visibleTeams: [ENG, SEC],
    });
    expect(shared.error?.code).toBe('INVALID_INPUT');
    expect(shared.error?.message).toContain('SEC');
    expect(shared.writes).toEqual([]);
    const personal = await run({
      name: 'view.create',
      input: { name: 'x', scope: 'personal', filters },
      visibleTeams: [ENG, SEC],
    });
    expect(personal.error).toBeUndefined();
  });

  it('refuses a filter that does not fit the issue model, without naming a value', async () => {
    const { error, writes } = await run({
      name: 'view.create',
      input: {
        name: 'x',
        scope: 'personal',
        filters: { field: 'nope', op: 'eq', value: 'secret-value' },
      },
    });
    expect(error?.code).toBe('INVALID_INPUT');
    expect(error?.message).not.toContain('secret-value');
    expect(writes).toEqual([]);
  });

  it('answers a key limited to some teams with the hidden marker, whatever the view holds', async () => {
    const { output } = await run({
      name: 'view.create',
      actor: limitedKey([ENG]),
      input: { name: 'Bugs', scope: { team: 'ENG' }, filters: FILTER },
    });
    expect(output).toMatchObject({ filters: HIDDEN_SETTINGS, display: HIDDEN_SETTINGS });
  });

  it('answers a session with the filters it saved', async () => {
    const { output } = await run({
      name: 'view.create',
      input: { name: 'Bugs', scope: 'personal', filters: FILTER },
    });
    expect(output).toMatchObject({ filters: FILTER });
  });
});

describe('view.update (SPEC-021 §3.4, §6)', () => {
  it('locks the view team FOR SHARE, then the view FOR UPDATE, then writes', async () => {
    const { texts, writes } = await run({
      name: 'view.update',
      input: { view: VIEW, name: 'Bugs' },
    });
    const team = indexOf(texts, /from "teams".* for share$/);
    const view = indexOf(texts, /from "custom_views".* for update$/);
    expect(team).toBeGreaterThanOrEqual(0);
    expect(team).toBeLessThan(view);
    expect(view).toBeLessThan(texts.indexOf('repo.update'));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.params[0]).toEqual({ name: 'Bugs' });
  });

  it('locks both teams of a move in one statement, in ascending id, before the view', async () => {
    const { texts } = await run({
      name: 'view.update',
      input: { view: VIEW, scope: { team: 'ENG' } },
      stored: { teamId: SEC },
      refs: { 'scope.team': { id: ENG, key: 'ENG', private: false } },
      members: [ME],
    });
    const teamLocks = texts.filter((t) => /from "teams".* for share$/.test(t));
    expect(teamLocks).toHaveLength(1);
    expect(teamLocks[0]).toMatch(/order by "teams"\."id" asc/i);
    expect(indexOf(texts, /from "teams".* for share$/)).toBeLessThan(
      indexOf(texts, /from "custom_views".* for update$/),
    );
  });

  it('writes nothing for a call that changes nothing', async () => {
    const { writes, error, texts } = await run({
      name: 'view.update',
      input: { view: VIEW, name: 'Open bugs', filters: FILTER, scope: { team: 'ENG' } },
    });
    expect(error).toBeUndefined();
    expect(writes).toEqual([]);
    expect(texts.some((t) => t.startsWith('repo.'))).toBe(false);
  });

  it('answers CONFLICT when the view moved after the executor resolved it', async () => {
    const { error, writes } = await run({
      name: 'view.update',
      input: { view: VIEW, name: 'Bugs' },
      refs: { view: { id: VIEW, scope: 'workspace', teamId: null, ownerId: ME } },
    });
    expect(error?.code).toBe('CONFLICT');
    expect(error?.message).toBe(VIEW_CHANGED_MESSAGE);
    expect(writes).toEqual([]);
  });

  it('refuses an owner on a personal view, and with scope personal, with the spec message', async () => {
    const personal = await run({
      name: 'view.update',
      input: { view: VIEW, owner: 'sam' },
      stored: { scope: 'personal', teamId: null },
      refs: { owner: { id: SAM } },
    });
    expect(personal.error?.code).toBe('INVALID_INPUT');
    expect(personal.error?.message).toBe(
      'A personal view always belongs to its creator. Make it a shared view first to hand it over.',
    );
    const moving = await run({
      name: 'view.update',
      input: { view: VIEW, owner: 'sam', scope: 'personal' },
      refs: { owner: { id: SAM } },
    });
    expect(moving.error?.code).toBe('INVALID_INPUT');
    expect(personal.writes).toEqual([]);
  });

  it('lets only the owner or an Admin make a shared view personal (E39)', async () => {
    const other = { ownerId: SAM };
    const member = await run({
      name: 'view.update',
      input: { view: VIEW, scope: 'personal' },
      stored: other,
    });
    expect(member.error?.code).toBe('FORBIDDEN');
    expect(member.error?.message).toBe("Only the view's owner or an Admin can make it personal.");
    const admin = await run({
      name: 'view.update',
      actor: actorFor({ id: ME, role: 'admin' }),
      input: { view: VIEW, scope: 'personal' },
      stored: other,
    });
    expect(admin.error).toBeUndefined();
    expect(admin.writes[0]?.params[0]).toMatchObject({
      scope: 'personal',
      teamId: null,
      ownerId: ME,
    });
    expect(admin.writes[0]?.params[0]).not.toHaveProperty('creatorId');
  });

  it('refuses an owner who cannot see a private team, naming the team', async () => {
    const { error, writes } = await run({
      name: 'view.update',
      input: { view: VIEW, scope: { team: 'SEC' }, owner: 'sam' },
      refs: { 'scope.team': { id: SEC, key: 'SEC', private: true }, owner: { id: SAM } },
      visibleTeams: [ENG, SEC],
      members: [ME],
    });
    expect(error?.code).toBe('INVALID_INPUT');
    expect(error?.message).toBe('The owner must be able to see SEC. Pick a member of SEC.');
    expect(writes).toEqual([]);
  });

  it('accepts a member of the private team as the owner', async () => {
    const { error, writes } = await run({
      name: 'view.update',
      input: { view: VIEW, scope: { team: 'SEC' }, owner: 'sam' },
      refs: { 'scope.team': { id: SEC, key: 'SEC', private: true }, owner: { id: SAM } },
      visibleTeams: [ENG, SEC],
      members: [ME, SAM],
    });
    expect(error).toBeUndefined();
    expect(writes[0]?.params[0]).toMatchObject({ scope: 'team', teamId: SEC, ownerId: SAM });
  });

  it('refuses to move a view whose saved filter cannot be read, unless the call replaces it', async () => {
    const stored = { filters: { nonsense: true } };
    const move = await run({
      name: 'view.update',
      input: { view: VIEW, scope: 'workspace' },
      stored,
    });
    expect(move.error?.code).toBe('INVALID_INPUT');
    expect(move.writes).toEqual([]);
    const replaced = await run({
      name: 'view.update',
      input: { view: VIEW, scope: 'workspace', filters: FILTER },
      stored,
    });
    expect(replaced.error).toBeUndefined();
    const rename = await run({
      name: 'view.update',
      input: { view: VIEW, name: 'Bugs' },
      stored,
    });
    expect(rename.error).toBeUndefined();
  });

  it('checks a moved view’s saved filter for the new scope (item 2)', async () => {
    const { error, writes } = await run({
      name: 'view.update',
      input: { view: VIEW, scope: 'workspace' },
      stored: { filters: { field: 'team', op: 'in', value: [SEC] } },
      visibleTeams: [ENG, SEC],
    });
    expect(error?.code).toBe('INVALID_INPUT');
    expect(error?.message).toContain('SEC');
    expect(writes).toEqual([]);
  });
});

describe('view.update by a key limited to some teams (SPEC-021 §5.2, 2026-12-01)', () => {
  const hiddenFilter = { field: 'team', op: 'in', value: [HR] };

  it('renames a view whose settings it cannot see, and is told they are hidden', async () => {
    const { error, writes, output } = await run({
      name: 'view.update',
      actor: limitedKey([ENG]),
      input: { view: VIEW, name: 'Bugs' },
      stored: { filters: hiddenFilter },
    });
    expect(error).toBeUndefined();
    expect(writes).toHaveLength(1);
    expect(output).toMatchObject({ filters: HIDDEN_SETTINGS, display: HIDDEN_SETTINGS });
  });

  it('refuses, with one fixed message, to replace or move settings it cannot see', async () => {
    const cases: Record<string, unknown>[] = [
      { view: VIEW, filters: FILTER },
      { view: VIEW, display: DEFAULT_VIEW_STATE },
      { view: VIEW, scope: { team: 'ENG' }, filters: FILTER },
    ];
    for (const input of cases) {
      const { error, writes } = await run({
        name: 'view.update',
        actor: limitedKey([ENG]),
        input,
        stored: { filters: hiddenFilter },
        refs: { 'scope.team': { id: ENG, key: 'ENG', private: false } },
        // Moving to the same team is no move; the filter or display is what is refused.
      });
      expect(error?.code, JSON.stringify(input)).toBe('FORBIDDEN');
      expect(error?.message).toBe(KEY_HIDDEN_SETTINGS_MESSAGE);
      expect(writes).toEqual([]);
    }
  });

  it('gives the same refusal whatever the hidden settings name', async () => {
    const a = await run({
      name: 'view.update',
      actor: limitedKey([ENG]),
      input: { view: VIEW, filters: FILTER },
      stored: { filters: { field: 'team', op: 'in', value: [HR] } },
    });
    const b = await run({
      name: 'view.update',
      actor: limitedKey([ENG]),
      input: { view: VIEW, filters: FILTER },
      stored: { filters: { field: 'team', op: 'in', value: [randomUUID()] } },
    });
    expect(a.error?.message).toBe(b.error?.message);
    expect(a.error?.details).toEqual(b.error?.details);
  });

  it('replaces settings it can see, and its answer still holds only the marker', async () => {
    const { error, output } = await run({
      name: 'view.update',
      actor: limitedKey([ENG]),
      input: { view: VIEW, filters: { field: 'priority', op: 'eq', value: 2 } },
    });
    expect(error).toBeUndefined();
    expect(output).toMatchObject({ filters: HIDDEN_SETTINGS, display: HIDDEN_SETTINGS });
  });

  it('answers a no-op with the marker, and reveals nothing by saying nothing changed', async () => {
    const { writes, output } = await run({
      name: 'view.update',
      actor: limitedKey([ENG]),
      input: { view: VIEW, name: 'Open bugs' },
      stored: { filters: hiddenFilter },
    });
    expect(writes).toEqual([]);
    expect(output).toMatchObject({ filters: HIDDEN_SETTINGS });
  });
});

// Item 1 of the S7a review: the caller left a private team after its reference was resolved. The
// handler reads the membership again once it holds the team lock (`FOR SHARE`, which
// `team.removeMember`'s `FOR NO KEY UPDATE` conflicts with), so the answer is the one for a team
// that never existed, with what the caller sent, and nothing is written.
//
// Mutations these tests catch (NOT RUN): (1) drop `teamStillVisible` from create.ts (the create
// cases write a view into SEC); (2) drop it from update.ts's new-team check (the move case);
// (3) drop the check of the view's own team in update.ts (the "already in SEC" case edits a view
// of a team the caller left); (4) put the row's own key in the error instead of the caller's
// value (the three ways of naming the team); (5) skip the key's team limit in `teamStillVisible`
// (the limited key case).
describe('a caller who left a private team before the lock (S7a review item 1)', () => {
  const sec = { id: SEC, key: 'SEC', private: true };
  const asks = ['SEC', 'Security', SEC];

  it.each(asks)(
    'refuses view.create into the team named %s as one that never existed',
    async (sent) => {
      const left = await run({
        name: 'view.create',
        input: { name: 'x', scope: { team: sent }, filters: FILTER },
        refs: { 'scope.team': sec },
        members: [],
      });
      const never = await run({
        name: 'view.create',
        input: { name: 'x', scope: { team: sent }, filters: FILTER },
        refs: { 'scope.team': { id: randomUUID(), key: 'SEC', private: true } },
        members: [],
      });
      expect(left.error?.code).toBe('NOT_FOUND');
      expect(left.error?.message).toContain(sent);
      expect(left.error?.message).toBe(never.error?.message);
      expect(left.writes).toEqual([]);
    },
  );

  it('still creates it for a member, so the check is not a blanket refusal', async () => {
    const { error, writes } = await run({
      name: 'view.create',
      input: { name: 'x', scope: { team: 'SEC' }, filters: FILTER },
      refs: { 'scope.team': sec },
      members: [ME],
    });
    expect(error).toBeUndefined();
    expect(writes).toHaveLength(1);
  });

  it.each(asks)('refuses a move into the team named %s with what was sent', async (sent) => {
    const { error, writes } = await run({
      name: 'view.update',
      input: { view: VIEW, scope: { team: sent } },
      refs: { 'scope.team': sec },
      members: [],
    });
    expect(error?.code).toBe('NOT_FOUND');
    expect(error?.message).toContain(sent);
    expect(writes).toEqual([]);
  });

  it('answers a view already in the private team like an unknown view, and writes nothing', async () => {
    const { error, writes, output } = await run({
      name: 'view.update',
      input: { view: VIEW, name: 'Still here' },
      stored: { teamId: SEC },
      members: [],
    });
    expect(error?.code).toBe('NOT_FOUND');
    expect(error?.message).toContain(VIEW);
    expect(writes).toEqual([]);
    expect(output).toBeUndefined();
  });

  it('refuses a team outside a key’s limit even when the team is public', async () => {
    const { error, writes } = await run({
      name: 'view.create',
      actor: limitedKey([SEC]),
      input: { name: 'x', scope: { team: 'ENG' }, filters: FILTER },
      members: [ME],
    });
    expect(error?.code).toBe('NOT_FOUND');
    expect(writes).toEqual([]);
  });
});
