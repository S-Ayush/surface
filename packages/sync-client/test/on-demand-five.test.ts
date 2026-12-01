// PLAN-021 S11a, ADR-0020, SPEC-011 E31: with no pins the limit of five on-demand teams works as
// it did before the saved list stopped cutting. The tab keeps five, unsubscribes the least recently
// opened, and removes each one's rows and saved entry together; a team another tab holds keeps both
// and is tried again at the next touch.
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { teamLockName } from '../src/locks.js';
import type { SyncStore } from '../src/store.js';
import { eventually, idle } from './support/live.js';
import { FakeLocks } from './support/locks.js';
import { USER_ID, id } from './support/models.js';
import { openSquad, snapshot, startTab, storedOthers, taskOf, world } from './support/on-demand.js';
import { closePorts, uniqueName } from './support/storage.js';

const stores: SyncStore[] = [];
const track = (store: SyncStore) => {
  stores.push(store);
  return store;
};
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});
afterAll(closePorts);

const sentOf = (hub: ReturnType<typeof world>, t: 'subscribe' | 'unsubscribe') =>
  hub.connections.flatMap((c) => c.received.flatMap((m) => (m.t === t ? [m.teams] : [])));

describe('the five-team limit with the saved list that never cuts', () => {
  it('leaves exactly five stored non-member teams and five listed after eight are opened one after another', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a'));
    for (let s = 3; s <= 10; s += 1) await openSquad(a, s);
    await eventually(async () => {
      const stored = await snapshot(workspaceId);
      return stored.list.length === 5 && storedOthers(stored.cursors).length === 5;
    });
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([10, 9, 8, 7, 6].map(id));
    expect(storedOthers(after.cursors)).toEqual([6, 7, 8, 9, 10]);
    // The three dropped teams were unsubscribed, oldest first, and their rows are gone with their
    // entries (the user's own issue of squad 3 stays: it is held through `user:`).
    expect(sentOf(hub, 'unsubscribe')).toEqual([[id(3)], [id(4)], [id(5)]]);
    for (const dropped of [3, 4, 5]) expect(after.tasks).not.toContain(taskOf(dropped));
    expect(after.tasks).toContain(id(131));
    expect([...a.followedTeams].sort()).toEqual([id(1), id(2), ...[6, 7, 8, 9, 10].map(id)].sort());
  });

  it('moves a reopened team up and drops the least recently opened of the five', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a'));
    for (const s of [3, 4, 5, 6, 7]) await openSquad(a, s);
    // Reopening 3 makes 4 the least recently opened.
    a.openTeam(id(3));
    await openSquad(a, 8);
    await eventually(async () => !(await snapshot(workspaceId)).list.includes(id(4)));
    expect(sentOf(hub, 'unsubscribe')).toEqual([[id(4)]]);
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([8, 3, 7, 6, 5].map(id));
    expect(after.tasks).not.toContain(taskOf(4));
    expect(after.tasks).toContain(taskOf(3));
  });

  it('keeps the rows and the entry of a dropped team that another tab holds, and removes both at the next touch once it lets go', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a'));
    const b = track(await startTab(hub, workspaceId, locks, 'b'));
    // Tab B follows squad 3 as well.
    await openSquad(b, 3);
    for (const s of [3, 4, 5, 6, 7]) await openSquad(a, s);
    // Tab A drops squad 3, then 4: squad 4 goes, squad 3 stays (tab B holds it).
    await openSquad(a, 8);
    await openSquad(a, 9);
    await eventually(async () => !(await snapshot(workspaceId)).list.includes(id(4)));
    const held = await snapshot(workspaceId);
    expect(held.list).toContain(id(3));
    expect(held.tasks).toContain(taskOf(3));
    expect(held.cursors).toContain(id(3));
    expect(a.followedTeams.has(id(3))).toBe(false);
    expect(b.followedTeams.has(id(3))).toBe(true);

    // Tab B lets go. Tab A's next touch tries squad 3 again, and drops squad 5 as well.
    await b.close();
    await openSquad(a, 10);
    await eventually(async () => {
      const stored = await snapshot(workspaceId);
      return !stored.list.includes(id(3)) && !stored.list.includes(id(5));
    });
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([10, 9, 8, 7, 6].map(id));
    expect(storedOthers(after.cursors)).toEqual([6, 7, 8, 9, 10]);
    expect(after.tasks).not.toContain(taskOf(3));
  });

  it('does not remove a dropped team opened again before its removal runs', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a', { onDemandLimit: 1 }));
    await openSquad(a, 3);
    // Squad 4 pushes squad 3 out and squad 3 is opened straight back, before any ack.
    hub.holdAcks = true;
    a.openTeam(id(4));
    a.openTeam(id(3));
    hub.releaseAcks();
    await openSquad(a, 3);
    await eventually(async () => !(await snapshot(workspaceId)).list.includes(id(4)));
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([id(3)]);
    expect(after.tasks).toContain(taskOf(3));
    expect(after.cursors).toContain(id(3));
  });
});

describe('a team dropped and opened again while its lock request still waits', () => {
  it('releases the lock request, does not remove the team, and follows it once the lock is granted', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a', { onDemandLimit: 1 }));
    await openSquad(a, 3);
    // Another tab holds squad 4's lock exclusively, so this tab's shared request waits.
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const name = teamLockName(`surface-${workspaceId}-${USER_ID}`, id(4));
    void locks.forTab('x').request(name, { mode: 'exclusive' }, () => held);
    a.openTeam(id(4));
    await eventually(() => locks.waiting(name) === 1);
    // Squad 3 is opened again: squad 4 is dropped before its lock came, and opened once more.
    a.openTeam(id(3));
    a.openTeam(id(4));
    await idle(30);
    expect(a.followedTeams.has(id(4))).toBe(false);

    letGo();
    await openSquad(a, 4);
    await eventually(async () => (await snapshot(workspaceId)).tasks.includes(taskOf(4)));
    await idle(60);
    const after = await snapshot(workspaceId);
    expect(after.list).toContain(id(4));
    expect(after.tasks).toContain(taskOf(4));
    expect(after.cursors).toContain(id(4));
    // One shared hold of this tab on squad 4, none left waiting, none held for squad 3.
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    expect(locks.waiting(name)).toBe(0);
    await a.close();
    expect(locks.holders(name)).toEqual([]);
  });

  it('releases the lock request of a team dropped for good, and removes its entry', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a', { onDemandLimit: 1 }));
    await openSquad(a, 3);
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const name = teamLockName(`surface-${workspaceId}-${USER_ID}`, id(4));
    void locks.forTab('x').request(name, { mode: 'exclusive' }, () => held);
    a.openTeam(id(4));
    await eventually(() => locks.waiting(name) === 1);
    a.openTeam(id(3));
    letGo();
    await eventually(async () => !(await snapshot(workspaceId)).list.includes(id(4)));
    await eventually(() => locks.holders(name).length === 0);
    expect(locks.waiting(name)).toBe(0);
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([id(3)]);
    expect(after.tasks).not.toContain(taskOf(4));
    expect(after.tasks).toContain(taskOf(3));
  });
});

// The release of a lock takes time in a browser. While it runs, this tab still holds the lock
// and the team is still being requested: whatever happens to the team meanwhile must end with
// exactly the locks the store wants (PLAN-021 S11a, E36).
describe('a team whose lock was granted after it was dropped, while its release is still running', () => {
  // Every gate and every lock of the other tab is let go after each test, so a failure cannot
  // leave a request that never ends for the cleanup to wait on.
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  /** Tab `x` takes `name` exclusively, now or queued; the returned function lets it go. */
  function lockElsewhere(locks: FakeLocks, name: string): () => void {
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    void locks.forTab('x').request(name, { mode: 'exclusive' }, () => held);
    cleanups.push(letGo);
    return letGo;
  }
  async function setup() {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a', { onDemandLimit: 1 }));
    await openSquad(a, 3);
    const name = teamLockName(`surface-${workspaceId}-${USER_ID}`, id(4));
    const letGo = lockElsewhere(locks, name);
    a.openTeam(id(4));
    await eventually(() => locks.waiting(name) === 1);
    // Squad 4 is dropped before its lock came; the lock then arrives and tab `a` lets it go,
    // slowly.
    a.openTeam(id(3));
    const openGate = locks.delayReleases('a', name);
    cleanups.push(openGate);
    letGo();
    await idle(30);
    return { hub, workspaceId, locks, a, name, openGate };
  }
  const ownHolds = (locks: FakeLocks, name: string) =>
    locks.holders(name).filter((h) => h.tab === 'a');

  it('holds the team once, follows it and loads its rows when it is opened again meanwhile', async () => {
    const { workspaceId, locks, a, name, openGate } = await setup();
    a.openTeam(id(4));
    await idle(30);
    openGate();
    await openSquad(a, 4);
    await eventually(async () => (await snapshot(workspaceId)).tasks.includes(taskOf(4)));
    await idle(60);
    expect(a.followedTeams.has(id(4))).toBe(true);
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    expect(locks.waiting(name)).toBe(0);
    const after = await snapshot(workspaceId);
    expect(after.list).toContain(id(4));
    expect(after.cursors).toContain(id(4));
    await a.close();
    expect(locks.holders(name)).toEqual([]);
  });

  it('holds the team once and subscribes once when it is opened twice in a row meanwhile', async () => {
    const { hub, locks, a, name, openGate } = await setup();
    a.openTeam(id(4));
    a.openTeam(id(4));
    await idle(30);
    openGate();
    await openSquad(a, 4);
    await idle(60);
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    expect(locks.waiting(name)).toBe(0);
    expect(sentOf(hub, 'subscribe').filter((teams) => teams.includes(id(4)))).toHaveLength(1);
    await a.close();
  });

  it('holds no lock when the store closes during the release', async () => {
    const { locks, a, name, openGate } = await setup();
    a.openTeam(id(4));
    await idle(30);
    const closed = a.close();
    openGate();
    await closed;
    await idle(60);
    expect(locks.holders(name)).toEqual([]);
    expect(locks.waiting(name)).toBe(0);
  });

  it('holds no lock when the store closes while the second request waits', async () => {
    const { locks, a, name, openGate } = await setup();
    a.openTeam(id(4));
    await idle(30);
    // The other tab asks for the lock again before the release ends: the second request queues
    // behind it.
    const letGoAgain = lockElsewhere(locks, name);
    openGate();
    // The other tab got the lock as soon as the release ended: this tab's second request waits.
    await eventually(() => locks.holders(name).some((h) => h.tab === 'x'));
    await eventually(() => locks.waiting(name) === 1);
    await a.close();
    expect(locks.waiting(name)).toBe(0);
    letGoAgain();
    await idle(60);
    expect(locks.holders(name)).toEqual([]);
    expect(locks.waiting(name)).toBe(0);
  });

  it('holds and follows the team in the new store when the store closes and starts again during the release', async () => {
    const { workspaceId, locks, a, name, openGate } = await setup();
    a.openTeam(id(4));
    await idle(30);
    await a.close();
    const restarted = a.start();
    await idle(30);
    openGate();
    await restarted;
    await eventually(() => a.followedTeams.has(id(4)));
    await idle(60);
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    expect(locks.waiting(name)).toBe(0);
    expect((await snapshot(workspaceId)).list).toContain(id(4));
    await a.close();
    expect(locks.holders(name)).toEqual([]);
  });

  it('does not finish starting again before it holds the lock of a wanted team whose old release is still running', async () => {
    const { workspaceId, locks, a, name, openGate } = await setup();
    // Squad 4 is wanted again, the store closes, and another tab queues for the lock.
    a.openTeam(id(4));
    await idle(30);
    await a.close();
    const letGoAgain = lockElsewhere(locks, name);
    await eventually(() => locks.waiting(name) === 1);
    let started = false;
    const restarted = a.start().then(() => {
      started = true;
    });
    await idle(60);
    // Another tab may take the lock and remove squad 4's rows once the release ends; until this
    // tab holds it again, reading the stored cursors would trust rows it does not guard.
    expect(started).toBe(false);
    openGate();
    await eventually(() => locks.holders(name).some((h) => h.tab === 'x'));
    await idle(30);
    expect(started).toBe(false);
    letGoAgain();
    await restarted;
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    await eventually(() => a.followedTeams.has(id(4)));
    await idle(60);
    expect(locks.waiting(name)).toBe(0);
    expect((await snapshot(workspaceId)).list).toContain(id(4));
  });

  it('ends with one lock and one subscription when the team is dropped and opened again while two callers wait', async () => {
    const { hub, workspaceId, locks, a, name, openGate } = await setup();
    // Two follows wait behind the release; the first to continue asks, the other waits for it.
    a.openTeam(id(4));
    a.openTeam(id(3));
    a.openTeam(id(4));
    await idle(30);
    openGate();
    await openSquad(a, 4);
    await idle(60);
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    expect(locks.waiting(name)).toBe(0);
    expect(sentOf(hub, 'subscribe').filter((teams) => teams.includes(id(4)))).toHaveLength(1);
    expect((await snapshot(workspaceId)).list).toContain(id(4));
  });

  it('holds the team once in the new store when the request of the closed store ends by abort late', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = track(await startTab(hub, workspaceId, locks, 'a', { onDemandLimit: 1 }));
    await openSquad(a, 3);
    const name = teamLockName(`surface-${workspaceId}-${USER_ID}`, id(4));
    const letGo = lockElsewhere(locks, name);
    a.openTeam(id(4));
    await eventually(() => locks.waiting(name) === 1);
    // The abort of the closed store's request reaches it late; the new start asks meanwhile.
    const openGate = locks.delayReleases('a', name);
    cleanups.push(openGate);
    await a.close();
    let started = false;
    const restarted = a.start().then(() => {
      started = true;
    });
    await idle(60);
    expect(started).toBe(false);
    openGate();
    await eventually(() => locks.waiting(name) === 1);
    expect(started).toBe(false);
    letGo();
    await restarted;
    await eventually(() => a.followedTeams.has(id(4)));
    await idle(60);
    expect(locks.holders(name)).toEqual([{ tab: 'a', mode: 'shared' }]);
    expect(locks.waiting(name)).toBe(0);
  });

  it('removes the team and leaves no lock when it is opened and dropped again meanwhile', async () => {
    const { workspaceId, locks, a, name, openGate } = await setup();
    a.openTeam(id(4));
    a.openTeam(id(3));
    await idle(30);
    openGate();
    await eventually(async () => !(await snapshot(workspaceId)).list.includes(id(4)));
    await eventually(() => ownHolds(locks, name).length === 0);
    expect(locks.waiting(name)).toBe(0);
    const after = await snapshot(workspaceId);
    expect(after.tasks).not.toContain(taskOf(4));
    expect(a.followedTeams.has(id(4))).toBe(false);
  });
});
