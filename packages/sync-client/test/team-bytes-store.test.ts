// PLAN-021 S10: the store counts a replica without sizes before the first plan, exposes
// `teamBytes` and `storedBytes`, and reports a failed count.
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/storage/memory.js';
import type { StorageConnector } from '../src/storage/open.js';
import type { SyncStorage } from '../src/storage/types.js';
import type { SyncStore } from '../src/store.js';
import { FakeHub } from './support/hub.js';
import { eventually, idle, teamStore } from './support/live.js';
import { OTHER_USER, USER_ID, id } from './support/models.js';

const stores: SyncStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

/** A memory storage that logs the calls the test cares about and can fail the count. */
function spied(
  options: {
    failBuild?: boolean;
    /** `applyChanges` waits for this before writing. */
    holdApply?: Promise<void>;
    /** Makes `readBytes` reject while `true`. */
    failRead?: { value: boolean };
  } = {},
) {
  const calls: string[] = [];
  const kept: { storage?: MemoryStorage } = {};
  const connect: StorageConnector = (_name, models, content, shape) => {
    const memory = (kept.storage = new MemoryStorage(models, content, shape));
    const storage: SyncStorage = {
      kind: 'memory',
      readOnDemand: () => {
        calls.push('readOnDemand');
        return memory.readOnDemand();
      },
      buildBytes: () => {
        calls.push('buildBytes');
        return options.failBuild === true
          ? Promise.reject(new Error('The count failed.'))
          : memory.buildBytes();
      },
      readBytes: () =>
        options.failRead?.value === true
          ? Promise.reject(new Error('The sizes could not be read.'))
          : memory.readBytes(),
      readMeta: () => memory.readMeta(),
      beginBootstrap: (start) => memory.beginBootstrap(start),
      writeBootstrapRows: (generation, rows) => memory.writeBootstrapRows(generation, rows),
      finishBootstrap: (generation) => memory.finishBootstrap(generation),
      readRows: (model, after, limit) => memory.readRows(model, after, limit),
      applyChanges: async (...args) => {
        calls.push('applyChanges');
        await options.holdApply;
        return memory.applyChanges(...args);
      },
      writePartialRows: (generation, write) => memory.writePartialRows(generation, write),
      removeTeamRows: (generation, removal) => memory.removeTeamRows(generation, removal),
      readQueue: () => memory.readQueue(),
      claimQueue: (claim) => memory.claimQueue(claim),
      writeQueue: (write) => memory.writeQueue(write),
      touchOnDemand: (team, limit) => memory.touchOnDemand(team, limit),
      writeContent: (generation, write) => memory.writeContent(generation, write),
      readContent: (generation, parent) => memory.readContent(generation, parent),
      readHydrated: () => memory.readHydrated(),
      readContentMarks: () => memory.readContentMarks(),
      touchContent: (generation, parents, at) => memory.touchContent(generation, parents, at),
      evictContent: (generation, marks) => memory.evictContent(generation, marks),
      clear: () => memory.clear(),
      close: () => memory.close(),
    };
    return Promise.resolve(storage);
  };
  return { calls, connect, kept };
}

function world() {
  const hub = new FakeHub().withTeams();
  hub.addSquad(1);
  hub.addSquad(3);
  hub.join(USER_ID, 1);
  hub.putTask(101, 1);
  return hub;
}

describe('the store and the replica sizes', () => {
  it('counts the sizes before the first plan and reports them', async () => {
    const hub = world();
    const spy = spied();
    const { store } = teamStore(hub, { connectStorage: spy.connect });
    stores.push(store);
    await store.start();
    expect(spy.calls.indexOf('buildBytes')).toBeGreaterThanOrEqual(0);
    expect(spy.calls.indexOf('buildBytes')).toBeLessThan(spy.calls.indexOf('readOnDemand'));
    expect(store.bytesBuilt).toBe(true);
    const team = await store.teamBytes(id(1));
    const stored = await store.storedBytes();
    expect(team).toBeGreaterThan(0);
    expect(stored).toBeGreaterThanOrEqual(team ?? 0);
    // Team 3 was never loaded: no size is reported for it, not even 0.
    expect(await store.teamBytes(id(3))).toBeUndefined();
  });

  it('follows a team opened later', async () => {
    const hub = world();
    hub.putTask(301, 3, { creatorId: OTHER_USER });
    const spy = spied();
    const { store } = teamStore(hub, { connectStorage: spy.connect });
    stores.push(store);
    await store.start();
    await eventually(() => hub.live.length > 0);
    const before = await store.storedBytes();
    store.openTeam(id(3));
    await eventually(() => store.teamLoadState(id(3)) === 'ready');
    await eventually(async () => ((await store.teamBytes(id(3))) ?? 0) > 0);
    expect((await store.storedBytes()) ?? 0).toBeGreaterThan(before ?? 0);
  });

  it('starts without trusting the sizes when the count fails, and the store still works', async () => {
    const hub = world();
    const spy = spied({ failBuild: true });
    const { store } = teamStore(hub, { connectStorage: spy.connect });
    stores.push(store);
    await store.start();
    expect(store.status).toBe('ready');
    expect(store.bytesBuilt).toBe(false);
  });

  it('reports a failed size read as unknown without marking storage lost', async () => {
    const hub = world();
    const failRead = { value: false };
    const spy = spied({ failRead });
    const { store } = teamStore(hub, { connectStorage: spy.connect });
    stores.push(store);
    await store.start();
    const warning = store.storageWarning;
    failRead.value = true;
    expect(await store.teamBytes(id(1))).toBeUndefined();
    expect(await store.storedBytes()).toBeUndefined();
    expect(store.storageWarning).toBe(warning);
    failRead.value = false;
    expect(await store.teamBytes(id(1))).toBeGreaterThan(0);
  });

  it('never answers with sizes older than a write already queued behind the pool', async () => {
    const hub = world();
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = spied({ holdApply: hold });
    const { store } = teamStore(hub, { connectStorage: spy.connect });
    stores.push(store);
    await store.start();
    const before = await store.storedBytes();
    hub.putTask(102, 1);
    await eventually(() => store.pool.all('Task').some((task) => task.id === id(102)));
    await eventually(() => spy.calls.includes('applyChanges'));
    let answered = false;
    const pending = store.storedBytes().then((bytes) => {
      answered = true;
      return bytes;
    });
    await idle();
    // The write is queued ahead of the read: the read waits for it.
    expect(answered).toBe(false);
    release();
    expect((await pending) ?? 0).toBeGreaterThan(before ?? 0);
  });
});
