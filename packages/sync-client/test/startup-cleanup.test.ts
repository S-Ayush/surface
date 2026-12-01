// PLAN-021 S11a, SPEC-021 AC-43 (the startup part), AC-45, E53: at a start the tab keeps the first
// five teams of the saved on-demand list and removes the rest of what the replica stores, each
// under the team's exclusive `ifAvailable` lock, and a team's entry goes with its rows. Two tabs on
// one IndexedDB replica behind the worker RPC.
import { utf8Length } from '@surface/domain';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { teamLockName } from '../src/locks.js';
import type { SyncStore } from '../src/store.js';
import type { FakeHub } from './support/hub.js';
import { eventually, idle } from './support/live.js';
import { FakeLocks } from './support/locks.js';
import { USER_ID, id } from './support/models.js';
import {
  onReplica,
  openSquad,
  snapshot,
  startTab,
  storedOthers,
  taskOf,
  world,
} from './support/on-demand.js';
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

/** A replica whose tab (limit 8) opened squads 3 to 10, so its saved list is [10, 9 … 3]. */
async function eightStored(hub: FakeHub, workspaceId: string, locks: FakeLocks) {
  const a = track(await startTab(hub, workspaceId, locks, 'a', { onDemandLimit: 8 }));
  for (let s = 3; s <= 10; s += 1) await openSquad(a, s);
  await eventually(async () => storedOthers((await snapshot(workspaceId)).cursors).length === 8);
  return a;
}

describe('the cut at startup', () => {
  it('keeps the first five stored teams and removes the rows and entries of the other three together', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = await eightStored(hub, workspaceId, locks);
    expect((await snapshot(workspaceId)).list).toEqual([10, 9, 8, 7, 6, 5, 4, 3].map(id));
    await a.close();

    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(async () => {
      const stored = await snapshot(workspaceId);
      return stored.list.length === 5 && storedOthers(stored.cursors).length === 5;
    });
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([10, 9, 8, 7, 6].map(id));
    expect(storedOthers(after.cursors)).toEqual([6, 7, 8, 9, 10]);
    // Squads 3, 4 and 5 are gone with their entries; the user's own issue of squad 3, the member
    // squads and the five kept teams stay.
    for (const gone of [3, 4, 5]) expect(after.tasks).not.toContain(taskOf(gone));
    for (const kept of [1, 2, 6, 7, 8, 9, 10]) expect(after.tasks).toContain(taskOf(kept));
    expect(after.tasks).toContain(id(131));
    // The saved sizes follow the rows: nothing of squads 3 to 5 is reported.
    expect(Object.keys(after.bytes?.teamBytes ?? {}).sort()).toEqual(after.cursors);
  });

  it('keeps both the rows and the entries of a team another tab holds, and removes them at a later start', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    // Tab A keeps all eight teams (limit 8) and so holds the lock of each.
    const a = await eightStored(hub, workspaceId, locks);
    const b = track(await startTab(hub, workspaceId, locks, 'b'));
    await idle(60);
    const held = await snapshot(workspaceId);
    expect(held.list).toEqual([10, 9, 8, 7, 6, 5, 4, 3].map(id));
    expect(storedOthers(held.cursors)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    for (const s of [3, 4, 5]) expect(held.tasks).toContain(taskOf(s));
    expect(b.followedTeams.has(id(3))).toBe(false);

    // Tab A goes away; the next start finds the three free and removes them with their entries.
    await a.close();
    track(await startTab(hub, workspaceId, locks, 'c'));
    await eventually(async () => (await snapshot(workspaceId)).list.length === 5);
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([10, 9, 8, 7, 6].map(id));
    expect(storedOthers(after.cursors)).toEqual([6, 7, 8, 9, 10]);
    for (const s of [3, 4, 5]) expect(after.tasks).not.toContain(taskOf(s));
  });

  it('removes a list entry past five that holds no rows, and keeps the first five (a crash after the list write)', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    // A tab wrote the list and died before any rows: seven listed teams, none stored.
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    await onReplica(workspaceId, (storage) => storage.touchOnDemand([9, 8, 7, 6, 5, 4, 3].map(id)));
    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(async () => (await snapshot(workspaceId)).list.length === 5);
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([9, 8, 7, 6, 5].map(id));
    // The five kept teams load; the two removed entries never had rows.
    await eventually(async () => storedOthers((await snapshot(workspaceId)).cursors).length === 5);
    expect(storedOthers((await snapshot(workspaceId)).cursors)).toEqual([5, 6, 7, 8, 9]);
  });
});

describe('a team that has only early rows and no cursor (E53)', () => {
  it('is removed at startup although no size is reported for it, with the total right', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    const early = {
      id: id(900),
      teamId: id(7),
      title: 'Early',
      creatorId: USER_ID,
      assigneeId: null,
      groups: [`team:${id(7)}`],
      archivedAt: null,
      deletedAt: null,
    };
    const before = await snapshot(workspaceId);
    // A row of squad 7 arrived before its load and its list entry: stored, with no cursor.
    await onReplica(workspaceId, async (storage) => {
      const meta = await storage.readMeta();
      if (meta === undefined) throw new Error('The replica should exist.');
      await storage.applyChanges(
        meta.generation,
        [{ kind: 'upsert', model: 'Task', version: meta.lastSyncId, row: early }],
        meta.lastSyncId,
      );
    });
    const withEarly = await snapshot(workspaceId);
    expect(withEarly.tasks).toContain(id(900));
    expect(withEarly.bytes?.teamBytes[id(7)]).toBeUndefined();
    expect(withEarly.cursors).not.toContain(id(7));
    expect(withEarly.list).toEqual([]);
    expect(withEarly.bytes?.storedBytes).toBe(
      (before.bytes?.storedBytes ?? 0) + utf8Length(JSON.stringify(early)),
    );

    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(async () => !(await snapshot(workspaceId)).tasks.includes(id(900)));
    const after = await snapshot(workspaceId);
    expect(after.bytes?.teamBytes[id(7)]).toBeUndefined();
    expect(after.bytes?.storedBytes).toBe(before.bytes?.storedBytes);
    expect(after.list).toEqual([]);
  });
});

describe('a team the user stopped being a member of', () => {
  it('loses its rows, cursor and list entry together when the membership ends while the tab is open', async () => {
    const hub = world();
    hub.join(USER_ID, 3);
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    // Squad 3 is listed too, but past this tab's first five (the five ahead of it are unseen
    // teams that the start removes), so only the membership change can remove it.
    await onReplica(workspaceId, async (storage) => {
      await storage.touchOnDemand([id(3)]);
      await storage.touchOnDemand([11, 12, 13, 14, 15].map(id));
    });
    const b = track(await startTab(hub, workspaceId, locks, 'b'));
    const before = await snapshot(workspaceId);
    expect(before.list).toContain(id(3));
    expect(before.cursors).toContain(id(3));
    expect(before.tasks).toContain(taskOf(3));

    hub.leave(USER_ID, 3);
    await eventually(async () => {
      const stored = await snapshot(workspaceId);
      return (
        !stored.list.includes(id(3)) &&
        !stored.cursors.includes(id(3)) &&
        !stored.tasks.includes(taskOf(3))
      );
    });
    const after = await snapshot(workspaceId);
    // The user's own issue stays, held through `user:`; no size is reported for the team.
    expect(after.tasks).toContain(id(131));
    expect(after.bytes?.teamBytes[id(3)]).toBeUndefined();
    expect(b.followedTeams.has(id(3))).toBe(false);
  });

  it('is removed at the next start when the tab died after saving the membership change and before the removal', async () => {
    const hub = world();
    const membership = hub.join(USER_ID, 3);
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    // The change reached the replica (its row deleted, `lastSyncId` moved) and the tab died there:
    // squad 3 is stored, with its cursor, and is neither a member team nor listed.
    hub.leave(USER_ID, 3);
    const head = hub.head;
    await onReplica(workspaceId, async (storage) => {
      const meta = await storage.readMeta();
      if (meta === undefined) throw new Error('The replica should exist.');
      await storage.applyChanges(
        meta.generation,
        [{ kind: 'delete', model: 'SquadMember', version: head, id: membership }],
        head,
      );
    });
    const crashed = await snapshot(workspaceId);
    expect(crashed.cursors).toContain(id(3));
    expect(crashed.tasks).toContain(taskOf(3));
    expect(crashed.list).toEqual([]);

    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(async () => {
      const stored = await snapshot(workspaceId);
      return !stored.cursors.includes(id(3)) && !stored.tasks.includes(taskOf(3));
    });
    expect((await snapshot(workspaceId)).tasks).toContain(id(131));
  });
});

describe('what a start never removes', () => {
  it('keeps the member teams, the user’s own issue of a removed team and the home groups', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const a = await eightStored(hub, workspaceId, locks);
    await a.close();
    const b = track(await startTab(hub, workspaceId, locks, 'b', { onDemandLimit: 1 }));
    await eventually(async () => (await snapshot(workspaceId)).list.length === 1);
    const after = await snapshot(workspaceId);
    expect(after.list).toEqual([id(10)]);
    for (const member of [1, 2]) {
      expect(after.tasks).toContain(taskOf(member));
      expect(after.cursors).toContain(id(member));
    }
    expect(after.tasks).toContain(id(131));
    expect(b.followedTeams).toEqual(new Set([id(1), id(2), id(10)]));
  });
});

describe('an entry for a team the user cannot see', () => {
  it('leaves the list at startup with nothing of the team stored', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    // Squad 11 is private and not the user's; the other id names no team at all. Both are listed
    // (a team that was public once, or a damaged list).
    await onReplica(workspaceId, (storage) => storage.touchOnDemand([id(11), id(77)]));
    const b = track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(async () => (await snapshot(workspaceId)).list.length === 0);
    const after = await snapshot(workspaceId);
    expect(after.cursors).not.toContain(id(11));
    expect(b.followedTeams.has(id(11))).toBe(false);
    expect(hub.last.teams).toEqual([id(1)]);
  });
});

// PLAN-021 S11a, review of `f50319c5`: `meta.groups` names a public team the user was a member of,
// and leaving it, it turning private or being deleted sends no `resync` (sync-protocol §6). A team
// is a home group only when the pool holds its Team row as private: a missing row is never one, or
// the rows of a team the user can't see would stay for good.
describe('a team named in the stored groups that the user can no longer see', () => {
  /** The user left squad 3, which is now `kind` on the server. */
  function lose(hub: FakeHub, kind: 'private' | 'deleted'): void {
    hub.leave(USER_ID, 3);
    const row = hub.squads.get(id(3));
    if (row === undefined) throw new Error('Squad 3 should exist.');
    if (kind === 'deleted') hub.squads.delete(id(3));
    else hub.squads.set(id(3), { ...row, private: true });
  }

  /** What the replica holds when the change reached it (the Team row went) and the removal did not. */
  async function applyLoss(workspaceId: string, membership: string, hub: FakeHub) {
    const head = hub.head;
    await onReplica(workspaceId, async (storage) => {
      const meta = await storage.readMeta();
      if (meta === undefined) throw new Error('The replica should exist.');
      await storage.applyChanges(
        meta.generation,
        [
          { kind: 'delete', model: 'SquadMember', version: head, id: membership },
          { kind: 'delete', model: 'Squad', version: head, id: id(3) },
        ],
        head,
      );
    });
  }

  const gone = async (workspaceId: string) => {
    const stored = await snapshot(workspaceId);
    return (
      !stored.cursors.includes(id(3)) &&
      !stored.list.includes(id(3)) &&
      !stored.tasks.includes(taskOf(3)) &&
      stored.bytes?.teamBytes[id(3)] === undefined
    );
  };

  /** A user who was a member of squad 3 (so `meta.groups` names it), with it listed too. */
  const setUp = async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const membership = hub.join(USER_ID, 3);
    const first = await startTab(hub, workspaceId, locks, 'a');
    await onReplica(workspaceId, (storage) => storage.touchOnDemand([id(3)]));
    return { hub, workspaceId, locks, membership, first };
  };

  it('is removed at the next start after the user left it and it became private (the removal was interrupted)', async () => {
    const { hub, workspaceId, locks, membership, first } = await setUp();
    await first.close();
    const stored = await snapshot(workspaceId);
    expect(stored.cursors).toContain(id(3));
    expect(stored.tasks).toContain(taskOf(3));
    lose(hub, 'private');
    await applyLoss(workspaceId, membership, hub);
    expect(await gone(workspaceId)).toBe(false);

    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(() => gone(workspaceId));
    // The user's own issue of the team stays, held through `user:`.
    expect((await snapshot(workspaceId)).tasks).toContain(id(131));
  });

  it('is removed at the next start after the team was deleted', async () => {
    const { hub, workspaceId, locks, membership, first } = await setUp();
    await first.close();
    lose(hub, 'deleted');
    await applyLoss(workspaceId, membership, hub);
    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(() => gone(workspaceId));
  });

  it('stays whole while another tab holds the team, and is removed by the start after that tab lets go', async () => {
    const { hub, workspaceId, locks, membership, first } = await setUp();
    await first.close();
    lose(hub, 'private');
    await applyLoss(workspaceId, membership, hub);
    // Another tab follows squad 3 (it holds the team's lock), so tab B cannot remove it.
    let let_go: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      let_go = resolve;
    });
    const name = teamLockName(`surface-${workspaceId}-${USER_ID}`, id(3));
    void locks.forTab('x').request(name, { mode: 'shared' }, () => held);
    track(await startTab(hub, workspaceId, locks, 'b'));
    await idle(60);
    const held3 = await snapshot(workspaceId);
    expect(held3.tasks).toContain(taskOf(3));
    expect(held3.cursors).toContain(id(3));
    expect(held3.list).toContain(id(3));
    expect(held3.bytes?.teamBytes[id(3)]).toBeDefined();
    let_go();
    track(await startTab(hub, workspaceId, locks, 'c'));
    await eventually(() => gone(workspaceId));
  });

  it('is whole when the start that could not remove it closes, and only the next start removes it', async () => {
    const { hub, workspaceId, locks, membership, first } = await setUp();
    await first.close();
    lose(hub, 'private');
    await applyLoss(workspaceId, membership, hub);
    // The interruption is certain: another tab holds the team's lock until tab B has closed, so
    // B's removal can't run (`ifAvailable` finds the lock taken) and only tab C can do it.
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const name = teamLockName(`surface-${workspaceId}-${USER_ID}`, id(3));
    void locks.forTab('x').request(name, { mode: 'shared' }, () => held);
    const b = await startTab(hub, workspaceId, locks, 'b');
    await idle(60);
    await b.close();
    const midway = await snapshot(workspaceId);
    expect(midway.tasks).toContain(taskOf(3));
    expect(midway.cursors).toContain(id(3));
    expect(midway.list).toContain(id(3));
    expect(midway.bytes?.teamBytes[id(3)]).toBeDefined();
    letGo();
    track(await startTab(hub, workspaceId, locks, 'c'));
    await eventually(() => gone(workspaceId));
  });

  it('keeps the rows, cursor and sizes of a private team the user is still in, at every start', async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    const before = await snapshot(workspaceId);
    expect(before.cursors).toContain(id(2));
    expect(before.tasks).toContain(taskOf(2));
    const b = track(await startTab(hub, workspaceId, locks, 'b'));
    await idle(60);
    const after = await snapshot(workspaceId);
    expect(after.cursors).toContain(id(2));
    expect(after.tasks).toContain(taskOf(2));
    expect(after.bytes?.teamBytes[id(2)]).toBe(before.bytes?.teamBytes[id(2)]);
    expect(after.tasks).toContain(taskOf(1));
    expect(b.followedTeams.has(id(2))).toBe(true);
  });
});

// PLAN-021 S11a review, part 2: a private team the user lost leaves the replica only through a
// re-bootstrap (the hub's `resync(groups)`, sync-protocol §6), which this test reaches with the
// fake hub's other resync (`too_old`, the same client path: `store.ts` `#receive` → `resync()` →
// `#bootstrap` → `beginBootstrap`). The server's choice to send it is not tested here.
describe('a private team the user lost, through a re-bootstrap', () => {
  const lostSquadTwo = async () => {
    const hub = world();
    const workspaceId = uniqueName('ws');
    const locks = new FakeLocks();
    const first = await startTab(hub, workspaceId, locks, 'a');
    await first.close();
    const before = await snapshot(workspaceId);
    expect(before.cursors).toContain(id(2));
    expect(before.tasks).toContain(taskOf(2));
    expect((await onReplica(workspaceId, (s) => s.readMeta()))?.groups).toContain(`team:${id(2)}`);
    hub.leave(USER_ID, 2);
    return { hub, workspaceId, locks };
  };

  it('replaces the rows, cursor, sizes and stored groups together', async () => {
    const { hub, workspaceId, locks } = await lostSquadTwo();
    hub.retainedFrom = hub.head;
    track(await startTab(hub, workspaceId, locks, 'b'));
    await eventually(async () => {
      const stored = await snapshot(workspaceId);
      return stored.tasks.includes(taskOf(1)) && !stored.tasks.includes(taskOf(2));
    });
    const after = await snapshot(workspaceId);
    expect(after.cursors).not.toContain(id(2));
    expect(after.bytes?.teamBytes[id(2)]).toBeUndefined();
    expect(after.list).not.toContain(id(2));
    expect((await onReplica(workspaceId, (s) => s.readMeta()))?.groups).not.toContain(
      `team:${id(2)}`,
    );
    expect(after.tasks).toContain(taskOf(1));
  });

  it('leaves nothing of it when the tab dies right after the bootstrap began', async () => {
    const { hub, workspaceId, locks } = await lostSquadTwo();
    // `beginBootstrap` is one transaction: every row, the marks and the meta (groups, cursors,
    // sizes) are replaced together, and the replica is `bootstrapping` until it finishes.
    await onReplica(workspaceId, async (storage) => {
      const meta = await storage.readMeta();
      if (meta === undefined) throw new Error('The replica should exist.');
      await storage.beginBootstrap({
        schemaHash: meta.schemaHash,
        lastSyncId: hub.head,
        groups: hub.memberGroups(USER_ID),
      });
    });
    const crashed = await snapshot(workspaceId);
    expect(crashed.tasks).toEqual([]);
    expect(crashed.cursors).not.toContain(id(2));
    // The next start finds it unfinished, clears and bootstraps again, without the team.
    track(await startTab(hub, workspaceId, locks, 'b'));
    const after = await snapshot(workspaceId);
    expect(after.tasks).not.toContain(taskOf(2));
    expect(after.tasks).toContain(taskOf(1));
    expect(after.cursors).not.toContain(id(2));
  });
});
