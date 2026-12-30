/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.7 items 2, 8, 9 and §3.10 (PLAN-021 S19): the cap's "Remove those", the answer for
// favorite issues the replica doesn't hold, and the favorite commands.
import { Favorite, Issue, Label, Team } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import type { SyncStore } from '@surface/sync-client';
import { toast } from '@surface/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { FAVORITE_COMMANDS } from '../src/features/favorites/commands.js';
import { favoriteRefused, hiddenFavorites } from '../src/features/favorites/favorite-cap.js';
import { issueSummaries, refreshSummaries } from '../src/features/favorites/favorite-source.js';

vi.mock('@surface/ui', async (original) => ({ ...(await original()), toast: vi.fn() }));
const post = vi.fn();
vi.mock('../src/features/files/operation.js', () => ({
  postOperation: (...args: unknown[]) => post(...args) as unknown,
}));

const CAP = 'You have 100 favorites. Remove one to add another.';
const fav = (id: string, extra: Record<string, unknown>) => ({
  id,
  userId: 'me',
  sortOrder: id,
  viewId: null,
  labelId: null,
  issueId: null,
  teamId: null,
  targetUserId: null,
  projectId: null,
  cycleId: null,
  tab: null,
  ...extra,
});

let favorites: ReturnType<typeof fav>[] = [];
const dispatch = vi.fn((_op: { name: string }, _input: unknown) => Promise.resolve());
const rows = (model: unknown): { id: string }[] => {
  if (model === Favorite) return favorites;
  if (model === Team) return [{ id: 'ops', key: 'OPS', name: 'Ops' } as never];
  if (model === Label) return [{ id: 'l', name: 'Bug', color: 'red', teamId: null } as never];
  return model === Issue ? [] : [];
};
const store = {
  dispatch,
  pool: {
    all: rows,
    get: (model: unknown, id: string) => rows(model).find((row) => row.id === id),
  },
} as unknown as SyncStore;

const answer = (issues: Record<string, string>) => ({
  ok: true,
  result: {
    nodes: Object.entries(issues).map(([id, identifier]) => ({
      id,
      summary: { issue: { identifier, title: 'T' } },
    })),
  },
});
const removed = () => dispatch.mock.calls.map(([, input]) => input);
const offered = () => vi.mocked(toast).mock.calls.at(-1)?.[0];
const offeredAction = () => {
  const last = offered();
  if (typeof last !== 'object' || last.action === undefined) throw new Error('no action offered');
  return last.action;
};
const runCommand = (name: string, context: CommandContext) => {
  const command = FAVORITE_COMMANDS[name];
  if (command === undefined || !('run' in command)) throw new Error(`no command ${name}`);
  void command.run(context, name === 'favorite.add' ? favoriteAdd : favoriteRemove);
};

beforeEach(async () => {
  favorites = [
    fav('gone-view', { target: 'view', viewId: 'no-such-view' }),
    fav('issue-a', { target: 'issue', issueId: 'a' }),
    fav('issue-b', { target: 'issue', issueId: 'b' }),
  ];
  post.mockReset();
  dispatch.mockClear();
  vi.mocked(toast).mockClear();
  post.mockResolvedValue({ ok: false });
  await refreshSummaries([]);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('which favorites "Remove those" offers (§3.7 item 9)', () => {
  it('never an issue the server has not answered about', () => {
    expect(hiddenFavorites(store.pool, 'me')).toEqual(['gone-view']);
  });

  it('the issues the answer leaves out, not those it never covered, and none offline', async () => {
    post.mockResolvedValue(answer({ 'issue-a': 'OPS-1' }));
    await refreshSummaries(['issue-a', 'issue-b']);
    favorites.push(fav('issue-new', { target: 'issue', issueId: 'new' }));
    expect(hiddenFavorites(store.pool, 'me')).toEqual(['gone-view', 'issue-b']);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(hiddenFavorites(store.pool, 'me')).toEqual(['gone-view']);
  });

  it('asks again before removing, so an issue that can be opened again stays', async () => {
    post.mockResolvedValue(answer({ 'issue-a': 'OPS-1' }));
    await refreshSummaries(['issue-a', 'issue-b']);
    favoriteRefused(store, 'me', CAP);
    post.mockResolvedValue(answer({ 'issue-a': 'OPS-1', 'issue-b': 'OPS-2' }));
    offeredAction().onAction();
    await vi.waitFor(() => {
      expect(removed()).toEqual([{ favorite: 'gone-view' }]);
    });
  });
});

describe('the answer for issues not held (§3.7 item 6)', () => {
  it('forgets its titles when asking again fails', async () => {
    post.mockResolvedValue(answer({ 'issue-a': 'OPS-1' }));
    await refreshSummaries(['issue-a']);
    expect(issueSummaries()?.size).toBe(1);
    post.mockRejectedValue(new Error('down'));
    await refreshSummaries(['issue-a']);
    expect(issueSummaries()).toBeNull();
  });
});

describe('the favorite commands (§3.10)', () => {
  const context = (target: CommandContext['target']) =>
    ({ store, target, actor: { userId: 'me' } }) as unknown as CommandContext;

  it('adds the target of the menu and says so (§3.7 item 2)', () => {
    dispatch.mockImplementationOnce((_op, input) => {
      favorites.push(fav((input as { id: string }).id, { target: 'label', labelId: 'l' }));
      return Promise.resolve();
    });
    runCommand('favorite.add', context({ kind: 'label', ids: ['l'], label: 'Bug' }));
    expect(dispatch.mock.calls[0]?.[0].name).toBe('favorite.add');
    expect(offered()).toEqual({ message: 'Added Bug to favorites.' });
  });

  it('removes the favorite of the target', () => {
    favorites.push(fav('f-label', { target: 'label', labelId: 'l' }));
    runCommand('favorite.remove', context({ kind: 'label', ids: ['l'], label: 'Bug' }));
    expect(removed()).toEqual([{ favorite: 'f-label' }]);
  });
});
