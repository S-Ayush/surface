// PLAN-021 S5 (SPEC-021 §3.6, §4.3, AC-31): the rules of `viewPreference.set` and `.reset` on
// memory fakes. NOT RUN (M2 test pause). Tests that need S7a's loader or the migration are in
// `view-preference-leak.int.test.ts` or marked below.
// Mutation to check: in `setPreference`, call `access.beyond(userId, row.id, 500)` (off by one):
// "the 501st row deletes the oldest" fails. Delete the `checkDisplay()` line: "item 1 runs first"
// fails.
import { randomUUID } from 'node:crypto';
import { systemActor } from '@surface/domain';
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import {
  preferenceColumns,
  VIEW_PREFERENCE_LIMIT,
  type PreferenceKey,
} from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import {
  preferenceOwner,
  resetPreference,
  setPreference,
  type PreferenceAccess,
  type PreferenceRepo,
  type SetInput,
} from '../src/handlers/view-preferences/core.js';
import { checkDisplay } from '../src/handlers/view-preferences/display-check.js';
import { actorFor } from './helpers.js';

const ME = randomUUID();
const TEAM = randomUUID();
interface Stored {
  id: string;
  userId: string;
  at: number;
  cols: ReturnType<typeof preferenceColumns>;
}

function memory(seed: Stored[] = []) {
  const rows = new Map(seed.map((r) => [r.id, r]));
  const calls: string[] = [];
  let clock = 1000;
  const same = (r: Stored, key: PreferenceKey) =>
    JSON.stringify(r.cols) === JSON.stringify(preferenceColumns(key));
  const access: PreferenceAccess = {
    lockOwner: (id) => (calls.push(`owner:${id}`), Promise.resolve()),
    lockView: () => Promise.resolve(undefined),
    lockIssue: () => Promise.resolve(undefined),
    lockLabel: () => Promise.resolve(undefined),
    lockProject: () => Promise.resolve(undefined),
    lockCycle: () => Promise.resolve(undefined),
    find: (userId, key) => {
      calls.push('find');
      return Promise.resolve([...rows.values()].find((r) => r.userId === userId && same(r, key)));
    },
    beyond: (userId, exceptId, keep) => {
      calls.push('beyond');
      const mine = [...rows.values()]
        .filter((r) => r.userId === userId && r.id !== exceptId)
        .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
      return Promise.resolve(mine.slice(keep).map((r) => r.id));
    },
  };
  const repo = {
    insert: (_m: string, v: Record<string, unknown>) => {
      calls.push('insert');
      const row: Stored = {
        id: String(v['id']),
        userId: String(v['userId']),
        at: clock++,
        cols: {
          target: v['target'],
          teamId: v['teamId'],
          viewId: v['viewId'],
          labelId: v['labelId'],
          tab: v['tab'],
        } as Stored['cols'],
      };
      rows.set(row.id, row);
      return Promise.resolve(row);
    },
    update: (_m: string, id: string) => {
      calls.push('update');
      const r = rows.get(id);
      if (r) r.at = clock++;
      return Promise.resolve(r);
    },
    deleteWhere: (_m: string, _field: string, ids: readonly string[]) => {
      for (const id of ids) {
        calls.push(`purge:${id}`);
        rows.delete(id);
      }
      return Promise.resolve([...ids]);
    },
    purge: (_m: string, id: string) => {
      calls.push(`purge:${id}`);
      rows.delete(id);
      return Promise.resolve();
    },
  } as unknown as PreferenceRepo;
  return { rows, calls, access, repo };
}

const actor = actorFor({ id: ME });
const input = (key: PreferenceKey, over: Partial<SetInput> = {}): SetInput => ({
  actor,
  userId: ME,
  key,
  lock: { kind: 'team', id: TEAM },
  notFound: () => new Error('NOT_FOUND'),
  display: DEFAULT_VIEW_STATE,
  newId: randomUUID(),
  checkDisplay: () => Promise.resolve(),
  ...over,
});
const teamKey = (tab: 'all' | 'active' = 'all'): PreferenceKey => ({
  target: 'team',
  teamId: TEAM,
  tab,
});

describe('viewPreference.set', () => {
  it('item 1 runs first, before any lock, and a refusal stops everything', async () => {
    const m = memory();
    const refuse = () => Promise.reject(new Error('refused'));
    await expect(
      setPreference(m.access, m.repo, input(teamKey(), { checkDisplay: refuse })),
    ).rejects.toThrow('refused');
    expect(m.calls).toEqual([]);
  });

  it('saving twice for one target makes one row', async () => {
    const m = memory();
    await setPreference(m.access, m.repo, input(teamKey()));
    await setPreference(m.access, m.repo, input(teamKey()));
    expect(m.rows.size).toBe(1);
    expect(m.calls.filter((c) => c === 'insert')).toHaveLength(1);
    expect(m.calls.filter((c) => c === 'update')).toHaveLength(1);
  });

  it('a different tab of the same team is another row', async () => {
    const m = memory();
    await setPreference(m.access, m.repo, input(teamKey('all')));
    await setPreference(m.access, m.repo, input(teamKey('active')));
    expect(m.rows.size).toBe(2);
  });

  it('the 501st row deletes the oldest, never the row just saved', async () => {
    const seed: Stored[] = Array.from({ length: VIEW_PREFERENCE_LIMIT }, (_, i) => ({
      id: `id-${String(i).padStart(4, '0')}`,
      userId: ME,
      at: i + 1,
      cols: preferenceColumns({ target: 'view', viewId: `view-${String(i)}` }),
    }));
    const m = memory(seed);
    const fresh = input(teamKey(), { newId: 'new-row' });
    await setPreference(m.access, m.repo, fresh);
    expect(m.rows.size).toBe(VIEW_PREFERENCE_LIMIT);
    expect(m.rows.has('id-0000')).toBe(false);
    expect(m.rows.has('new-row')).toBe(true);
  });

  it('updating at the limit deletes nothing', async () => {
    const m = memory();
    await setPreference(m.access, m.repo, input(teamKey()));
    for (let i = 0; i < VIEW_PREFERENCE_LIMIT - 1; i++) {
      m.rows.set(`f${String(i)}`, {
        id: `f${String(i)}`,
        userId: ME,
        at: 0,
        cols: preferenceColumns({ target: 'view', viewId: `v${String(i)}` }),
      });
    }
    const before = m.rows.size;
    await setPreference(m.access, m.repo, input(teamKey()));
    expect(m.rows.size).toBe(before);
    expect(m.calls.some((c) => c.startsWith('purge'))).toBe(false);
  });

  it('never touches another user’s rows', async () => {
    const other: Stored = {
      id: 'theirs',
      userId: randomUUID(),
      at: 1,
      cols: preferenceColumns(teamKey()),
    };
    const m = memory([other]);
    await setPreference(m.access, m.repo, input(teamKey()));
    expect(m.rows.has('theirs')).toBe(true);
    expect(m.rows.size).toBe(2);
  });
});

describe('viewPreference.reset', () => {
  it('deletes the row, and succeeds when there is none', async () => {
    const m = memory();
    await setPreference(m.access, m.repo, input(teamKey()));
    await resetPreference(m.access, m.repo, ME, teamKey());
    expect(m.rows.size).toBe(0);
    await expect(resetPreference(m.access, m.repo, ME, teamKey())).resolves.toBeUndefined();
  });
});

describe('the owner', () => {
  it('is the actor’s user; the system actor has none', () => {
    expect(preferenceOwner(actor)).toBe(ME);
    expect(() => preferenceOwner(systemActor())).toThrow(/system actor/);
  });
});

describe('item 1 of the scope check', () => {
  it('passes on a failing loader, so nothing is saved unchecked', async () => {
    const err = await checkDisplay(
      () => Promise.reject(new Error('lookups failed')),
      DEFAULT_VIEW_STATE,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toHaveProperty('code');
    expect(String(err)).toContain('lookups failed');
  });
});
