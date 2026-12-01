// Shared set-up of the PLAN-021 S11a store tests (`on-demand-five`, `startup-cleanup`): tabs on one
// IndexedDB replica behind the worker RPC, with the team locks, on the fake hub's team world.
import { IndexedDbStorage } from '../../src/storage/indexeddb.js';
import type { StorageConnector } from '../../src/storage/open.js';
import type { IssueShape, SyncStorage } from '../../src/storage/types.js';
import type { SyncStore } from '../../src/store.js';
import { FakeHub } from './hub.js';
import { teamStore, until } from './live.js';
import type { FakeLocks } from './locks.js';
import { OTHER_USER, PARTIAL_TEST_MODELS, USER_ID, id } from './models.js';
import { connectViaRpc } from './storage.js';

export const NAMES = PARTIAL_TEST_MODELS.map((model) => model.name);
export const SHAPE: IssueShape = {
  issue: 'Task',
  children: [{ model: 'TaskPart', field: 'issueId' }],
  content: [{ model: 'TaskNote', field: 'issueId' }],
};
export const CONTENT = [{ model: 'TaskNote', field: 'issueId', parent: 'Task' }];
export const connect: StorageConnector = connectViaRpc;

/**
 * Squad 1 is a public team the user is in, squad 2 a private one they are in, squads 3 to 10 are
 * public teams they are not in, squad 11 is private and theirs not. Task `100 + 10 × s` is in squad
 * `s`; task 131 is the user's own, in squad 3.
 */
export function world(): FakeHub {
  const hub = new FakeHub().withTeams();
  hub.addSquad(1);
  hub.addSquad(2, { private: true });
  for (let s = 3; s <= 10; s += 1) hub.addSquad(s);
  hub.addSquad(11, { private: true });
  hub.join(USER_ID, 1);
  hub.join(USER_ID, 2);
  for (let s = 1; s <= 10; s += 1) hub.putTask(100 + 10 * s, s, { creatorId: OTHER_USER });
  hub.putTask(131, 3, { creatorId: USER_ID });
  return hub;
}

/** The task id of squad `s`'s first task. */
export const taskOf = (s: number) => id(100 + 10 * s);

/** A started tab on the replica of `workspaceId`. */
export async function startTab(
  hub: FakeHub,
  workspaceId: string,
  locks: FakeLocks,
  name: string,
  options: { onDemandLimit?: number } = {},
): Promise<SyncStore> {
  const { store } = teamStore(hub, {
    workspaceId,
    connectStorage: connect,
    locks: locks.forTab(name),
    ...options,
  });
  await store.start();
  await until(() => store.teamLoadState(id(1)) === 'ready');
  return store;
}

/** Open squad `s` in `store` and wait until it is followed and loaded. */
export async function openSquad(store: SyncStore, s: number): Promise<void> {
  store.openTeam(id(s));
  await until(() => store.teamLoadState(id(s)) === 'ready' && store.followedTeams.has(id(s)));
}

/** Run `act` on the replica's storage through a connection of its own, as another tab. */
export async function onReplica<T>(
  workspaceId: string,
  act: (storage: SyncStorage) => Promise<T>,
): Promise<T> {
  const storage = await IndexedDbStorage.open(
    `surface-${workspaceId}-${USER_ID}`,
    NAMES,
    CONTENT,
    SHAPE,
  );
  try {
    return await act(storage);
  } finally {
    await storage.close();
  }
}

/** What the replica stores: its tasks, its saved list, its cursors and its sizes. */
export function snapshot(workspaceId: string) {
  return onReplica(workspaceId, async (storage) => {
    const page = await storage.readRows('Task', undefined, 1000);
    const meta = await storage.readMeta();
    return {
      tasks: page.rows.map((r) => r.row.id).sort(),
      list: [...(await storage.readOnDemand())],
      cursors: Object.keys(meta?.teamThrough ?? {}).sort(),
      bytes: await storage.readBytes(),
    };
  });
}

/** The non-member squads (3 to 10) with a saved cursor, as numbers. */
export function storedOthers(cursors: readonly string[]): number[] {
  return [3, 4, 5, 6, 7, 8, 9, 10].filter((s) => cursors.includes(id(s)));
}
