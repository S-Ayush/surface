// PLAN-021 S10, SPEC-021 AC-43 and E54: which teams another tab holds, read from a lock snapshot.
import { describe, expect, it } from 'vitest';
import type { ReplicaLocks } from '../src/locks.js';
import { holdShared, teamLockName, teamsHeldElsewhere, tryHold } from '../src/locks.js';
import { FakeLocks } from './support/locks.js';

const REPLICA = 'surface-w-u';
const A = 'team-a';
const B = 'team-b';
const C = 'team-c';

describe('teams held elsewhere', () => {
  it('names only the teams with more holders than this tab holds', async () => {
    const locks = new FakeLocks();
    const mine = locks.forTab('me');
    const other = locks.forTab('other');
    const releaseMine = await holdShared(mine, teamLockName(REPLICA, A));
    await holdShared(mine, teamLockName(REPLICA, B));
    await holdShared(other, teamLockName(REPLICA, B));
    await holdShared(other, teamLockName(REPLICA, C));
    const own = new Set([A, B]);
    const held = await teamsHeldElsewhere(mine, REPLICA, [A, B, C], own);
    expect(held).toEqual(new Set([B, C]));
    await releaseMine();
  });

  it('counts a team of this tab alone as not held elsewhere', async () => {
    const locks = new FakeLocks();
    const mine = locks.forTab('me');
    await holdShared(mine, teamLockName(REPLICA, A));
    expect(await teamsHeldElsewhere(mine, REPLICA, [A], new Set([A]))).toEqual(new Set());
  });

  it('names a team another tab holds that this tab does not follow, and ignores other replicas', async () => {
    const locks = new FakeLocks();
    const mine = locks.forTab('me');
    await holdShared(locks.forTab('other'), teamLockName(REPLICA, A));
    await holdShared(locks.forTab('other'), teamLockName('surface-w-someone', B));
    expect(await teamsHeldElsewhere(mine, REPLICA, [A, B], new Set())).toEqual(new Set([A]));
  });

  it('takes no lock, and no request of another tab waits or aborts', async () => {
    const locks = new FakeLocks();
    const mine = locks.forTab('me');
    const other = locks.forTab('other');
    const name = teamLockName(REPLICA, A);
    const releaseOther = await holdShared(other, name);
    const before = locks.holders(name);
    // Another tab waits for the team exclusively (a removal, E36) while this tab reads.
    const removal = tryHold(locks.forTab('third'), name);
    expect(await teamsHeldElsewhere(mine, REPLICA, [A], new Set())).toEqual(new Set([A]));
    expect(locks.holders(name)).toEqual(before);
    expect(locks.waiting(name)).toBe(0);
    // The `ifAvailable` removal found the team taken and gave up on its own, not because of the read.
    expect(await removal).toBeUndefined();
    await releaseOther();
    const afterwards = await tryHold(locks.forTab('third'), name);
    expect(afterwards).toBeDefined();
    afterwards?.();
  });

  it('answers undefined when query is missing or rejects', async () => {
    const locks = new FakeLocks();
    const mine = locks.forTab('me');
    locks.queryMode = 'reject';
    expect(await teamsHeldElsewhere(mine, REPLICA, [A], new Set())).toBeUndefined();
    locks.queryMode = 'missing';
    expect(mine.query === undefined).toBe(true);
    expect(await teamsHeldElsewhere(mine, REPLICA, [A], new Set())).toBeUndefined();
    locks.queryMode = 'answer';
    expect(await teamsHeldElsewhere(mine, REPLICA, [A], new Set())).toEqual(new Set());
  });

  it('works on locks that have no query at all, such as the other test doubles', async () => {
    const bare = {
      request: <T>(
        _name: string,
        _options: unknown,
        callback: (lock: unknown) => Promise<T>,
      ): Promise<T> => callback({}),
    };
    expect(await teamsHeldElsewhere(bare, REPLICA, [A], new Set())).toBeUndefined();
  });

  /** Locks whose `query` answers `answer` (which may be anything a browser or a double returns). */
  const answering = (answer: () => unknown): ReplicaLocks => ({
    request: <T>(_name: string, _options: unknown, callback: (lock: unknown) => Promise<T>) =>
      callback({}),
    query: answer as ReplicaLocks['query'],
  });

  it.each([
    ['an empty answer', () => Promise.resolve({})],
    ['held: null', () => Promise.resolve({ held: null })],
    ['held that is a string', () => Promise.resolve({ held: 'team-a' })],
    ['held that is an object', () => Promise.resolve({ held: { name: 'x' } })],
    ['an answer that is null', () => Promise.resolve(null)],
    ['an entry that is null', () => Promise.resolve({ held: [null] })],
    ['an entry without a name', () => Promise.resolve({ held: [{ mode: 'shared' }] })],
    ['an entry whose name is not text', () => Promise.resolve({ held: [{ name: 7 }] })],
    [
      'a query that throws at once',
      () => {
        throw new Error('Locks are not readable.');
      },
    ],
    ['a query that rejects', () => Promise.reject(new Error('Locks are not readable.'))],
  ])('answers unknown, never free, for %s', async (_label, answer) => {
    const held = await teamsHeldElsewhere(answering(answer), REPLICA, [A, B], new Set());
    expect(held).toBeUndefined();
  });

  it('reads a readable answer next to unreadable ones as before', async () => {
    const name = teamLockName(REPLICA, A);
    const held = await teamsHeldElsewhere(
      answering(() => Promise.resolve({ held: [{ name }, { name: 'other', mode: 'shared' }] })),
      REPLICA,
      [A, B],
      new Set(),
    );
    expect(held).toEqual(new Set([A]));
  });
});
