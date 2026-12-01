/**
 * Storage that fails without throwing must not hang start-up (review #3,
 * SPEC-002 E6): a worker that never loads, stops answering, or errors, and an
 * IndexedDB upgrade blocked by another tab.
 */
import { openDB } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndexedDbStorage } from '../src/storage/indexeddb.js';
import { connectWithFallback, openStorage } from '../src/storage/open.js';
import type { MessagePortLike } from '../src/storage/rpc.js';
import {
  CALL_TIMEOUT_MS,
  OPEN_TIMEOUT_MS,
  StorageUnavailableError,
  connectStorage,
} from '../src/storage/rpc.js';
import { uniqueName } from './support/storage.js';

type Listener = (event: MessageEvent) => void;

/** A port whose far side answers with `respond`, or stays silent when it returns undefined. */
function fakePort(respond: (request: { id: number; method: string }) => unknown) {
  const listeners = new Map<string, Listener[]>();
  const emit = (type: string, data?: unknown) => {
    for (const listener of listeners.get(type) ?? []) listener(new MessageEvent(type, { data }));
  };
  const port: MessagePortLike = {
    postMessage(message) {
      const request = message as { id: number; method: string };
      const value = respond(request);
      if (value !== undefined) {
        queueMicrotask(() => emit('message', { id: request.id, ok: true, value }));
      }
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  return { port, emit };
}

const MODELS = ['DebugItem'];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('storage worker failures', () => {
  it('gives up on a worker that never answers open, so start-up falls back to memory', async () => {
    vi.useFakeTimers();
    const { port } = fakePort(() => undefined);
    const opening = openStorage('db', MODELS, (name, models) => connectStorage(port, name, models));
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS);
    const { storage, fallbackReason } = await opening;
    expect(storage.kind).toBe('memory');
    expect(fallbackReason).toMatch(/did not start/);
  });

  it('fails every call, now and later, once the worker stops answering', async () => {
    vi.useFakeTimers();
    const { port } = fakePort((request) => (request.method === 'open' ? 'indexeddb' : undefined));
    const storage = await connectStorage(port, 'db', MODELS);
    const first = storage.readMeta();
    const second = storage.clear();
    const settled = Promise.allSettled([first, second]);
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
    const results = await settled;
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    await expect(first).rejects.toBeInstanceOf(StorageUnavailableError);
    await expect(storage.readMeta()).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('fails pending calls as soon as the worker reports an error (e.g. its script did not load)', async () => {
    const { port, emit } = fakePort((request) =>
      request.method === 'open' ? 'indexeddb' : undefined,
    );
    const storage = await connectStorage(port, 'db', MODELS);
    const pending = storage.readMeta();
    emit('error');
    await expect(pending).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('runs the close hook (terminating the worker) and refuses calls afterwards', async () => {
    const onClose = vi.fn();
    const { port } = fakePort((request) => (request.method === 'open' ? 'indexeddb' : 'closed'));
    const storage = await connectStorage(port, 'db', MODELS, { onClose });
    await storage.close();
    expect(onClose).toHaveBeenCalledOnce();
    await expect(storage.readMeta()).rejects.toBeInstanceOf(StorageUnavailableError);
  });
});

describe('IndexedDB upgrade blocked by another tab', () => {
  it('rejects instead of waiting for the other tab forever', async () => {
    const name = uniqueName();
    const first = await IndexedDbStorage.open(name, MODELS);
    await first.close();
    // An old tab that ignores version changes keeps the database open.
    const stubborn = await openDB(name);
    await expect(IndexedDbStorage.open(name, [...MODELS, 'Card'])).rejects.toThrow(
      /Close other Surface tabs/,
    );
    stubborn.close();
  });
});

describe('a worker that cannot run', () => {
  it('falls back to IndexedDB on this thread when the worker fails (e.g. a CSP without worker-src)', async () => {
    const { port, emit } = fakePort(() => undefined);
    const terminate = vi.fn();
    const opening = connectWithFallback(uniqueName(), MODELS, () => ({ ...port, terminate }));
    emit('error');
    const storage = await opening;
    expect(storage.kind).toBe('indexeddb');
    expect(terminate).toHaveBeenCalledOnce();
    await storage.close();
  });

  it('falls back to IndexedDB on this thread when the worker cannot even be created', async () => {
    const storage = await connectWithFallback(uniqueName(), MODELS, () => {
      throw new Error('Refused to create a worker');
    });
    expect(storage.kind).toBe('indexeddb');
    await storage.close();
  });
});

// PLAN-021 S10: a write that fails inside IndexedDB (a full disk, an aborted transaction) leaves
// the rows and the sizes as they were, because both are in one transaction.
describe('replica sizes when an IndexedDB write fails', () => {
  const SIZE_MODELS = ['Task'];
  const SHAPE = { issue: 'Task', children: [], content: [] };
  const row = (n: string) => ({ id: n, teamId: 't', groups: ['team:t'] });

  async function seeded() {
    const storage = await IndexedDbStorage.open(uniqueName(), SIZE_MODELS, [], SHAPE);
    const generation = await storage.beginBootstrap({
      schemaHash: 'a'.repeat(64),
      lastSyncId: 10,
      // The team's cursor is saved by the bootstrap, as in the app: sizes are reported with it.
      groups: ['workspace', 'team:t'],
    });
    await storage.writeBootstrapRows(generation, [
      { model: 'Task', row: row('a'), archived: false },
    ]);
    await storage.finishBootstrap(generation);
    return { storage, generation };
  }
  const unchanged = async (storage: IndexedDbStorage) => {
    // `{"id":"a","teamId":"t","groups":["team:t"]}` is 43 bytes.
    expect(await storage.readBytes()).toEqual({ storedBytes: 43, teamBytes: { t: 43 } });
    expect((await storage.readRows('Task', undefined, 10)).rows.map((r) => r.row.id)).toEqual([
      'a',
    ]);
  };

  /** Make the `nth` `put` into the Task store fail, as `how` says. */
  function failPut(nth: number, how: (store: IDBObjectStore) => void) {
    const original: unknown = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      'put',
    )?.value;
    if (typeof original !== 'function') throw new Error('IDBObjectStore.put is missing');
    let seen = 0;
    return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === 'row:Task') {
        seen += 1;
        if (seen === nth) how(this);
      }
      return Reflect.apply(original, this, [value, key]) as IDBRequest<IDBValidKey>;
    });
  }
  const full = () => {
    throw new DOMException('The disk is full.', 'QuotaExceededError');
  };
  const cannotClone = () => {
    throw new DOMException('The row cannot be stored.', 'DataCloneError');
  };
  const abort = (store: IDBObjectStore) => {
    store.transaction.abort();
  };

  it.each([
    ['a full disk', full],
    ['a put that throws at once (DataCloneError)', cannotClone],
    ['an aborted transaction', abort],
  ])('keeps rows and sizes whole through %s in a bootstrap chunk', async (_label, how) => {
    const { storage, generation } = await seeded();
    failPut(2, how);
    await expect(
      storage.writeBootstrapRows(generation, [
        { model: 'Task', row: row('b'), archived: false },
        { model: 'Task', row: row('c'), archived: false },
      ]),
    ).rejects.toThrow();
    vi.restoreAllMocks();
    await unchanged(storage);
  });

  it.each([
    ['a full disk', full],
    ['an aborted transaction', abort],
  ])('keeps rows and sizes whole through %s in a delta', async (_label, how) => {
    const { storage, generation } = await seeded();
    failPut(2, how);
    await expect(
      storage.applyChanges(
        generation,
        [
          { kind: 'upsert', model: 'Task', version: 11, row: row('b') },
          { kind: 'upsert', model: 'Task', version: 11, row: row('c') },
        ],
        11,
      ),
    ).rejects.toThrow();
    vi.restoreAllMocks();
    await unchanged(storage);
    expect((await storage.readMeta())?.lastSyncId).toBe(10);
  });

  it('keeps rows and sizes whole through a full disk in a partial write and a removal', async () => {
    const { storage, generation } = await seeded();
    failPut(1, full);
    await expect(
      storage.writePartialRows(generation, {
        shape: SHAPE,
        teams: ['t'],
        version: 11,
        through: 11,
        rows: [{ model: 'Task', row: row('b'), archived: false }],
      }),
    ).rejects.toThrow();
    vi.restoreAllMocks();
    await unchanged(storage);
    // The meta put of a removal fails after the delete: the row stays and so do the sizes.
    const original: unknown = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      'put',
    )?.value;
    if (typeof original !== 'function') throw new Error('IDBObjectStore.put is missing');
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === 'meta') full();
      return Reflect.apply(original, this, [value, key]) as IDBRequest<IDBValidKey>;
    });
    await expect(
      storage.removeTeamRows(generation, { shape: SHAPE, teams: ['t'], keep: [] }),
    ).rejects.toThrow();
    vi.restoreAllMocks();
    await unchanged(storage);
  });
});

// PLAN-021 S11a: the saved on-demand list is written in the transaction of the rows it goes with, so
// a write that fails inside IndexedDB leaves the rows, the cursor and the list as they were.
describe('the saved on-demand list when an IndexedDB write fails', () => {
  const SHAPE = { issue: 'Task', children: [], content: [] };
  const row = (n: string) => ({ id: n, teamId: 't', groups: ['team:t'] });

  async function seeded() {
    const storage = await IndexedDbStorage.open(uniqueName(), ['Task'], [], SHAPE);
    const generation = await storage.beginBootstrap({
      schemaHash: 'a'.repeat(64),
      lastSyncId: 10,
      groups: ['workspace'],
    });
    await storage.finishBootstrap(generation);
    await storage.writePartialRows(generation, {
      shape: SHAPE,
      teams: ['t'],
      version: 11,
      through: 11,
      rows: [{ model: 'Task', row: row('a'), archived: false }],
      onDemand: ['t'],
    });
    return { storage, generation };
  }

  /** Make every `put` into the saved list throw, as a full disk does. */
  function failListPut() {
    const original: unknown = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      'put',
    )?.value;
    if (typeof original !== 'function') throw new Error('IDBObjectStore.put is missing');
    return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === 'subscriptions') {
        throw new DOMException('The disk is full.', 'QuotaExceededError');
      }
      return Reflect.apply(original, this, [value, key]) as IDBRequest<IDBValidKey>;
    });
  }

  it('removes neither the rows nor the entry when the list cannot be saved with a removal', async () => {
    const { storage, generation } = await seeded();
    failListPut();
    await expect(
      storage.removeTeamRows(generation, {
        shape: SHAPE,
        teams: ['t'],
        keep: [],
        onDemand: true,
      }),
    ).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await storage.readOnDemand()).toEqual(['t']);
    expect((await storage.readRows('Task', undefined, 10)).rows.map((r) => r.row.id)).toEqual([
      'a',
    ]);
    expect(Object.keys((await storage.readBytes())?.teamBytes ?? {})).toEqual(['t']);
  });

  it('saves neither the rows nor the cursor when the entry cannot be saved with them', async () => {
    const { storage, generation } = await seeded();
    await storage.removeTeamRows(generation, {
      shape: SHAPE,
      teams: ['t'],
      keep: [],
      onDemand: true,
    });
    failListPut();
    await expect(
      storage.writePartialRows(generation, {
        shape: SHAPE,
        teams: ['t'],
        version: 12,
        through: 12,
        rows: [{ model: 'Task', row: row('b'), archived: false }],
        onDemand: ['t'],
      }),
    ).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await storage.readOnDemand()).toEqual([]);
    expect((await storage.readRows('Task', undefined, 10)).rows).toEqual([]);
    expect(Object.keys((await storage.readBytes())?.teamBytes ?? {})).toEqual([]);
  });

  it('leaves the list as it was when a touch cannot be saved', async () => {
    const { storage } = await seeded();
    failListPut();
    await expect(storage.touchOnDemand(['u'])).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await storage.readOnDemand()).toEqual(['t']);
  });
});
