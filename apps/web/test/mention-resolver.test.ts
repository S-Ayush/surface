// SPEC-041 §7 "Resolving" and §5: replica first, else one batched lookup, and nothing that tells
// an invisible issue from one that doesn't exist.
import { PRODUCTION_MODELS } from '@surface/domain/model';
import { autorun } from 'mobx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The package exports no writable pool: a test needs one to take rows away.
import { ObjectPool } from '../../../packages/sync-client/src/pool.js';
import {
  LOOKUP_DELAY_MS,
  MentionResolver,
  type ChipView,
  type LookedUpIssue,
  type ResolverStore,
} from '../src/features/mentions/resolver.js';
import { mentionPool } from './mention-fixtures.js';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const found: LookedUpIssue = {
  id: id(50),
  identifier: 'OPS-7',
  title: 'Rotate the keys',
  status: { id: id(90), name: 'Done', category: 'completed' },
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type Answer = readonly LookedUpIssue[] | null;

function setup(answer: (ids: readonly string[]) => Answer | Promise<Answer>) {
  const pool = mentionPool(new ObjectPool(PRODUCTION_MODELS));
  const state = { connection: 'online' as ResolverStore['connection'] };
  const store: ResolverStore = {
    pool,
    get connection() {
      return state.connection;
    },
  };
  const asked: (readonly string[])[] = [];
  const resolver = new MentionResolver(store, id(1), (ids) => {
    asked.push(ids);
    return Promise.resolve(answer(ids));
  });
  /** The chip as a component would keep reading it. */
  const watch = (target: string) => {
    const seen: ChipView[] = [];
    autorun(() => seen.push(resolver.view({ kind: 'issue', id: target })));
    return () => seen.at(-1);
  };
  return { resolver, asked, watch, state, pool };
}

describe('MentionResolver', () => {
  const leave = async (pool: ResolverStore['pool'], teamId: string) => {
    (pool as ObjectPool).applyBase([{ kind: 'delete', model: 'Team', id: teamId }]);
    await vi.advanceTimersByTimeAsync(0);
  };

  it('forgets looked-up titles as soon as a team leaves the replica (SPEC-041 §5)', async () => {
    let visible = true;
    const { watch, asked, pool } = setup(() => (visible ? [found] : []));
    const chip = watch(id(50));
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(chip()).toMatchObject({ state: 'issue', title: 'Rotate the keys' });

    visible = false;
    await leave(pool, id(11));
    expect(JSON.stringify(chip())).not.toContain('Rotate');
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(chip()).toMatchObject({ state: 'inaccessible' });
    expect(asked).toHaveLength(2);
  });

  it('drops an answer that was on its way when the team left, and asks again', async () => {
    const answers: (readonly LookedUpIssue[])[] = [[found], []];
    let release: (() => void) | undefined;
    const { watch, asked, pool } = setup(
      () =>
        new Promise<readonly LookedUpIssue[]>((resolve) => {
          const answer = answers.shift() ?? [];
          release = () => resolve(answer);
        }),
    );
    const chip = watch(id(50));
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    await leave(pool, id(11));
    release?.();
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(chip()).toEqual({ state: 'loading', label: 'Issue' });
    release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(chip()).toMatchObject({ state: 'inaccessible' });
    expect(asked).toHaveLength(2);
  });

  it('reads people and issues the replica holds without asking the server', () => {
    const { resolver, asked } = setup(() => []);
    expect(resolver.view({ kind: 'user', id: id(1) })).toMatchObject({
      state: 'user',
      label: '@ada',
      me: true,
      deactivated: false,
    });
    expect(resolver.view({ kind: 'user', id: id(3) })).toMatchObject({ deactivated: true });
    expect(resolver.view({ kind: 'issue', id: id(20) })).toMatchObject({
      state: 'issue',
      label: 'ENG-4 Fix sign-in',
      href: '/issue/ENG-4/fix-sign-in',
    });
    expect(asked).toEqual([]);
  });

  it('asks once, in one batch, for the issues the replica lacks', async () => {
    const { watch, asked } = setup(() => [found]);
    const one = watch(id(50));
    const two = watch(id(51));
    watch(id(50));
    expect(one()).toEqual({ state: 'loading', label: 'Issue' });
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(asked).toEqual([[id(50), id(51)]]);
    expect(one()).toMatchObject({ state: 'issue', label: 'OPS-7 Rotate the keys' });
    // Left out of the answer: private, deleted and made-up ids all read so.
    expect(two()).toEqual({ state: 'inaccessible', label: 'Inaccessible issue' });
  });

  it('says it is offline, and asks again when the window is in front', async () => {
    let online = false;
    const { resolver, watch, asked, state } = setup(() => (online ? [found] : null));
    state.connection = 'offline';
    expect(watch(id(50))()).toEqual({ state: 'offline', label: 'Issue (offline)' });
    state.connection = 'online';
    const view = watch(id(50));
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(view()).toMatchObject({ state: 'offline' });
    online = true;
    resolver.refresh();
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(view()).toMatchObject({ state: 'issue' });
    expect(asked).toHaveLength(2);
  });

  it('drops an answer that is no longer visible when asked again', async () => {
    let visible = true;
    const { resolver, watch } = setup(() => (visible ? [found] : []));
    const view = watch(id(50));
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    visible = false;
    resolver.refresh();
    expect(view()).toMatchObject({ state: 'issue' });
    await vi.advanceTimersByTimeAsync(LOOKUP_DELAY_MS);
    expect(view()).toEqual({ state: 'inaccessible', label: 'Inaccessible issue' });
  });
});
