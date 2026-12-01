// PLAN-021 S11a, SPEC-021 §5.4 item 5, AC-45: the saved on-demand list. `touchOnDemand` moves
// teams to the front and never cuts to a limit; this slice's calls take a team out of the list only in
// the transaction that removes its rows; the rows of a non-member team are written with their entry in one transaction. The
// same on every backend (memory, IndexedDB, IndexedDB behind the worker RPC).
import { openDB } from 'idb';
import { afterAll, describe, expect, it } from 'vitest';
import { IndexedDbStorage } from '../src/storage/indexeddb.js';
import type { IssueShape, SyncStorage } from '../src/storage/types.js';
import { MAX_ON_DEMAND_LIST } from '../src/storage/types.js';
import { id } from './support/models.js';
import { BACKENDS, closePorts, uniqueName } from './support/storage.js';

const MODELS = ['Task', 'TaskPart', 'TaskNote'];
const SHAPE: IssueShape = {
  issue: 'Task',
  children: [{ model: 'TaskPart', field: 'issueId' }],
  content: [{ model: 'TaskNote', field: 'issueId' }],
};
const CONTENT = [{ model: 'TaskNote', field: 'issueId', parent: 'Task' }];
const HASH = 'a'.repeat(64);
const ME = 'user:me';
const KEEP = ['workspace', ME];

const task = (n: number, team: string, groups: string[] = [`team:${team}`]) => ({
  id: id(n),
  teamId: team,
  title: `Task ${n}`,
  groups,
});
/** A partial answer for `team` with one task, which the team's `onDemand` entry goes with. */
const answer = (team: string, n: number, version: number, onDemand?: readonly string[]) => ({
  shape: SHAPE,
  teams: [team],
  version,
  through: version,
  rows: [{ model: 'Task', row: task(n, team), archived: false }],
  ...(onDemand === undefined ? {} : { onDemand }),
});
const taskIds = async (storage: SyncStorage) =>
  (await storage.readRows('Task', undefined, 100)).rows.map((r) => r.row.id).sort();
/** The teams the replica reports as stored (their cursors are saved). */
const storedTeams = async (storage: SyncStorage) =>
  Object.keys((await storage.readBytes())?.teamBytes ?? {}).sort();

afterAll(closePorts);

describe.each(BACKENDS)('$name storage, the saved on-demand list', (backend) => {
  /** A bootstrapped replica with no team loaded. Two tabs of it are `open` called twice. */
  async function replica() {
    const name = uniqueName();
    const open = () => backend.open(name, MODELS, CONTENT, SHAPE);
    const storage = await open();
    const generation = await storage.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      groups: ['workspace'],
    });
    await storage.finishBootstrap(generation);
    return { storage, generation, open };
  }

  it('moves the touched teams to the front in the given order and cuts nothing', async () => {
    const { storage } = await replica();
    expect(await storage.readOnDemand()).toEqual([]);
    expect(await storage.touchOnDemand([id(3)])).toEqual([id(3)]);
    expect(await storage.touchOnDemand([id(4), id(5)])).toEqual([id(4), id(5), id(3)]);
    // Touching a listed team moves it up; the others keep their order.
    expect(await storage.touchOnDemand([id(3)])).toEqual([id(3), id(4), id(5)]);
    for (let n = 6; n <= 12; n += 1) await storage.touchOnDemand([id(n)]);
    const list = await storage.readOnDemand();
    expect(list).toHaveLength(10);
    expect(list.slice(0, 3)).toEqual([id(12), id(11), id(10)]);
    expect(list.slice(-3)).toEqual([id(3), id(4), id(5)]);
  });

  it('lists a team once however often it is named', async () => {
    const { storage } = await replica();
    expect(await storage.touchOnDemand([id(3), id(4), id(3)])).toEqual([id(3), id(4)]);
    expect(await storage.touchOnDemand([])).toEqual([id(3), id(4)]);
  });

  it('keeps the whole list across a new bootstrap and a clear', async () => {
    const { storage } = await replica();
    await storage.touchOnDemand([id(3), id(4), id(5), id(6), id(7), id(8)]);
    await storage.beginBootstrap({ schemaHash: HASH, lastSyncId: 30, groups: ['workspace'] });
    expect(await storage.readOnDemand()).toHaveLength(6);
    await storage.clear();
    expect(await storage.readOnDemand()).toHaveLength(6);
  });

  it('ends with the union when two tabs touch at once', async () => {
    const { storage, open } = await replica();
    const other = await open();
    await Promise.all([
      storage.touchOnDemand([id(3)]),
      other.touchOnDemand([id(4)]),
      storage.touchOnDemand([id(5)]),
      other.touchOnDemand([id(6)]),
    ]);
    expect([...(await storage.readOnDemand())].sort()).toEqual([id(3), id(4), id(5), id(6)]);
    expect(await other.readOnDemand()).toEqual(await storage.readOnDemand());
  });

  it("leaves another team's entry when a removal of one team runs at the same time", async () => {
    const { storage, generation, open } = await replica();
    const other = await open();
    await storage.writePartialRows(generation, answer(id(3), 130, 11, [id(3)]));
    await storage.writePartialRows(generation, answer(id(4), 140, 12, [id(4)]));
    expect(await storage.readOnDemand()).toEqual([id(4), id(3)]);
    await Promise.all([
      other.touchOnDemand([id(5)]),
      storage.removeTeamRows(generation, {
        shape: SHAPE,
        teams: [id(3)],
        keep: KEEP,
        onDemand: true,
      }),
    ]);
    expect([...(await storage.readOnDemand())].sort()).toEqual([id(4), id(5)]);
    expect(await taskIds(storage)).toEqual([id(140)]);
  });

  it('removes a team’s rows, cursor, size and entry together with onDemand, and keeps the entry without it', async () => {
    const { storage, generation } = await replica();
    await storage.writePartialRows(generation, answer(id(3), 130, 11, [id(3)]));
    await storage.writePartialRows(generation, answer(id(4), 140, 12, [id(4)]));
    expect(await storedTeams(storage)).toEqual([id(3), id(4)]);
    await storage.removeTeamRows(generation, { shape: SHAPE, teams: [id(3)], keep: KEEP });
    // Without `onDemand` the entry stays (the list is shortened only by the removal that asks).
    expect(await storage.readOnDemand()).toEqual([id(4), id(3)]);
    expect(await storedTeams(storage)).toEqual([id(4)]);
    await storage.removeTeamRows(generation, {
      shape: SHAPE,
      teams: [id(4)],
      keep: KEEP,
      onDemand: true,
    });
    expect(await storage.readOnDemand()).toEqual([id(3)]);
    expect(await storedTeams(storage)).toEqual([]);
    expect(await taskIds(storage)).toEqual([]);
    expect(await storage.readBytes()).toEqual({ storedBytes: 0, teamBytes: {} });
  });

  it('keeps the user’s own issue and drops the entry when the team’s rows are removed', async () => {
    const { storage, generation } = await replica();
    await storage.touchOnDemand([id(3)]);
    await storage.writePartialRows(generation, {
      ...answer(id(3), 130, 11, [id(3)]),
      rows: [
        { model: 'Task', row: task(130, id(3)), archived: false },
        { model: 'Task', row: task(131, id(3), [`team:${id(3)}`, ME]), archived: false },
      ],
    });
    await storage.removeTeamRows(generation, {
      shape: SHAPE,
      teams: [id(3)],
      keep: KEEP,
      onDemand: true,
    });
    expect(await taskIds(storage)).toEqual([id(131)]);
    expect(await storage.readOnDemand()).toEqual([]);
    // The kept issue does not make the team stored.
    expect(await storedTeams(storage)).toEqual([]);
  });

  it('adds the entry of a loaded team in the transaction of its rows, at the front, and keeps the order of the listed', async () => {
    const { storage, generation } = await replica();
    await storage.touchOnDemand([id(3), id(4)]);
    // Squad 4 is listed already: the write does not move it. Squad 5 is missing: it joins at the front.
    await storage.writePartialRows(generation, answer(id(4), 140, 11, [id(4)]));
    expect(await storage.readOnDemand()).toEqual([id(3), id(4)]);
    await storage.writePartialRows(generation, answer(id(5), 150, 12, [id(5), id(6)]));
    expect(await storage.readOnDemand()).toEqual([id(5), id(6), id(3), id(4)]);
    // A member team's write names no entry.
    await storage.writePartialRows(generation, answer(id(7), 170, 13, []));
    await storage.writePartialRows(generation, answer(id(8), 180, 14));
    expect(await storage.readOnDemand()).toEqual([id(5), id(6), id(3), id(4)]);
  });

  it('adds no entry and no rows when the write is refused because another tab took over', async () => {
    const { storage, open } = await replica();
    const other = await open();
    await other.beginBootstrap({ schemaHash: HASH, lastSyncId: 20, groups: ['workspace'] });
    const old = (await storage.readMeta())?.generation;
    expect(old).toBeDefined();
    await expect(
      storage.writePartialRows('a-generation-that-is-gone', answer(id(3), 130, 21, [id(3)])),
    ).rejects.toThrow();
    expect(await storage.readOnDemand()).toEqual([]);
    expect(await taskIds(storage)).toEqual([]);
    expect(await storedTeams(storage)).toEqual([]);
  });

  it('removes nothing from the list when a removal is refused', async () => {
    const { storage, generation } = await replica();
    await storage.writePartialRows(generation, answer(id(3), 130, 11, [id(3)]));
    await expect(
      storage.removeTeamRows('a-generation-that-is-gone', {
        shape: SHAPE,
        teams: [id(3)],
        keep: KEEP,
        onDemand: true,
      }),
    ).rejects.toThrow();
    expect(await storage.readOnDemand()).toEqual([id(3)]);
    expect(await taskIds(storage)).toEqual([id(130)]);
    expect(await storedTeams(storage)).toEqual([id(3)]);
  });

  it('puts an entry back with the rows when a startup removed the row-less entry in between', async () => {
    const { storage, generation, open } = await replica();
    const other = await open();
    // Tab A lists squad 3 and has not loaded it yet; tab B's startup removes the row-less entry.
    await storage.touchOnDemand([id(3)]);
    await other.removeTeamRows(generation, {
      shape: SHAPE,
      teams: [id(3)],
      keep: KEEP,
      onDemand: true,
    });
    expect(await storage.readOnDemand()).toEqual([]);
    // Tab A's first rows commit with the entry again: the team is never stored unlisted.
    await storage.writePartialRows(generation, answer(id(3), 130, 11, [id(3)]));
    expect(await storage.readOnDemand()).toEqual([id(3)]);
    expect(await storedTeams(storage)).toEqual([id(3)]);
  });

  it('has every stored non-member team in the list after each of these writes', async () => {
    const { storage, generation } = await replica();
    const listed = async () => {
      const list = await storage.readOnDemand();
      for (const team of await storedTeams(storage)) expect(list).toContain(team);
    };
    await storage.touchOnDemand([id(3)]);
    await listed();
    await storage.writePartialRows(generation, answer(id(3), 130, 11, [id(3)]));
    await listed();
    await storage.writePartialRows(generation, answer(id(4), 140, 12, [id(4)]));
    await listed();
    await storage.removeTeamRows(generation, {
      shape: SHAPE,
      teams: [id(3)],
      keep: KEEP,
      onDemand: true,
    });
    await listed();
    expect(await storedTeams(storage)).toEqual([id(4)]);
  });
});

// A list in IndexedDB that another version, a bug or the user's own tools damaged is read as the
// part of it that can be trusted, and the next change repairs it.
describe('a damaged saved list (IndexedDB)', () => {
  async function withStored(value: unknown) {
    const name = uniqueName();
    const storage = await IndexedDbStorage.open(name, MODELS, CONTENT, SHAPE);
    const raw = await openDB(name);
    await raw.put('subscriptions', value, 'onDemand');
    raw.close();
    return storage;
  }

  it.each([
    ['text', 'not a list', []],
    ['a number', 7, []],
    ['null', null, []],
    ['an object', { a: 1 }, []],
    ['entries that are not ids', [id(3), 4, null, '', {}, id(4)], [id(3), id(4)]],
    ['a repeated team', [id(3), id(4), id(3)], [id(3), id(4)]],
    ['an entry that is too long to be an id', [id(3), 'x'.repeat(65)], [id(3)]],
  ])('reads %s as what can be trusted of it', async (_label, stored, expected) => {
    const storage = await withStored(stored);
    expect(await storage.readOnDemand()).toEqual(expected);
    await storage.close();
  });

  it('reads at most the longest list there can be, and repairs it on the next touch', async () => {
    const many = Array.from({ length: MAX_ON_DEMAND_LIST + 40 }, (_, n) => `team-${String(n)}`);
    const storage = await withStored(many);
    const read = await storage.readOnDemand();
    expect(read).toHaveLength(MAX_ON_DEMAND_LIST);
    expect(read[0]).toBe('team-0');
    const touched = await storage.touchOnDemand([id(3)]);
    expect(touched[0]).toBe(id(3));
    expect(touched).toHaveLength(MAX_ON_DEMAND_LIST);
    await storage.close();
  });

  it('repairs a damaged list in the same transaction as a removal', async () => {
    const storage = await withStored([id(3), 4, id(3), id(4)]);
    const generation = await storage.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      groups: ['workspace'],
    });
    await storage.finishBootstrap(generation);
    await storage.removeTeamRows(generation, {
      shape: SHAPE,
      teams: [id(3)],
      keep: KEEP,
      onDemand: true,
    });
    expect(await storage.readOnDemand()).toEqual([id(4)]);
    await storage.close();
  });
});
