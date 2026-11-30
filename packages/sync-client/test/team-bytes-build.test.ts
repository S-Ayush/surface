// PLAN-021 S10, SPEC-021 AC-18: a replica stored before sizes existed is counted once, in one
// atomic transaction, and several tabs writing rows at once end with the totals of a recount.
import { utf8Length } from '@surface/domain';
import fc from 'fast-check';
import { openDB } from 'idb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { byteRules, countBytes } from '../src/storage/bytes-plan.js';
import { IndexedDbStorage } from '../src/storage/indexeddb.js';
import { MemoryStorage } from '../src/storage/memory.js';
import type { IssueShape, StoredChange, StoredRecord } from '../src/storage/types.js';
import { PROPERTY_SEED, propertyParameters } from './support/fc.js';
import { id } from './support/models.js';
import { uniqueName } from './support/storage.js';

const MODELS = ['Task', 'TaskPart', 'TaskNote', 'Other'];
const SHAPE: IssueShape = {
  issue: 'Task',
  children: [{ model: 'TaskPart', field: 'issueId' }],
  content: [{ model: 'TaskNote', field: 'issueId' }],
};
const CONTENT = [{ model: 'TaskNote', field: 'issueId', parent: 'Task' }];
const TEAMS = [id(1), id(2), id(3)];
const HASH = 'a'.repeat(64);
const RULES = byteRules(CONTENT, SHAPE);

const task = (n: number, team: string, extra = '') => ({
  id: id(n),
  teamId: team,
  title: `Task ${n}${extra}`,
  groups: [`team:${team}`],
});
const part = (n: number, issue: number, team: string) => ({
  id: id(n),
  issueId: id(issue),
  teamId: team,
  groups: [`team:${team}`],
});
const upsert = (model: string, version: number, row: { id: string }): StoredChange => ({
  kind: 'upsert',
  model,
  version,
  row,
});

const open = (name: string) => IndexedDbStorage.open(name, MODELS, CONTENT, SHAPE);

/** The same writes the tests use for the replica and its row-by-row reference. */
const ROWS = [
  { model: 'Task', row: task(1, TEAMS[0] ?? '', ' é🚀'), archived: false },
  { model: 'Task', row: task(2, TEAMS[1] ?? ''), archived: false },
  { model: 'TaskPart', row: part(11, 1, TEAMS[0] ?? ''), archived: false },
  { model: 'Other', row: { id: id(31), name: 'Other' }, archived: false },
];

async function bootstrapped(name: string) {
  const storage = await open(name);
  const generation = await storage.beginBootstrap({
    schemaHash: HASH,
    lastSyncId: 10,
    // Every team has its cursor, as the app's bootstrap saves it: a team is reported with it.
    groups: ['workspace', ...TEAMS.map((team) => `team:${team}` as const)],
  });
  await storage.writeBootstrapRows(generation, ROWS);
  await storage.finishBootstrap(generation);
  return { storage, generation };
}

/** A replica as an older version wrote it: rows and `meta`, no size marker. */
async function withoutMarker(name: string) {
  const db = await openDB(name);
  const tx = db.transaction('meta', 'readwrite');
  const stored: unknown = await tx.store.get('meta');
  const meta: Record<string, unknown> =
    typeof stored === 'object' && stored !== null ? { ...stored } : {};
  delete meta['bytesBuilt'];
  delete meta['storedBytes'];
  delete meta['teamBytes'];
  await tx.store.put(meta, 'meta');
  await tx.done;
  db.close();
}

/** What a recount of the stored rows gives. */
async function recount(storage: IndexedDbStorage) {
  const records: { model: string; record: StoredRecord }[] = [];
  for (const model of MODELS) {
    const page = await storage.readRows(model, undefined, 100_000);
    for (const { row, archived } of page.rows) {
      records.push({ model, record: { id: row.id, version: 0, archived, row } });
    }
  }
  return countBytes(records, RULES);
}

/** A recount as the replica reports it: a loaded team with no rows is there with 0. */
function reported(counted: { storedBytes: number; teamBytes: Readonly<Record<string, number>> }) {
  return {
    storedBytes: counted.storedBytes,
    teamBytes: Object.fromEntries(TEAMS.map((team) => [team, counted.teamBytes[team] ?? 0])),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('building the sizes of a replica that has none', () => {
  it('counts exactly what a replica written row by row has', async () => {
    const reference = await bootstrapped(uniqueName());
    const name = uniqueName();
    const { storage } = await bootstrapped(name);
    await storage.close();
    await withoutMarker(name);
    const old = await open(name);
    expect(await old.readBytes()).toBeUndefined();
    expect(await old.buildBytes()).toBe(true);
    const built = await old.readBytes();
    expect(built).toEqual(await reference.storage.readBytes());
    expect(built?.storedBytes).toBeGreaterThan(utf8Length(JSON.stringify(ROWS[0]?.row)));
  });

  it('leaves the rows of a write that saw no marker to the build', async () => {
    const name = uniqueName();
    const { storage, generation } = await bootstrapped(name);
    await storage.close();
    await withoutMarker(name);
    const old = await open(name);
    await old.applyChanges(generation, [upsert('Task', 11, task(3, TEAMS[2] ?? ''))], 11);
    expect(await old.readBytes()).toBeUndefined();
    await old.buildBytes();
    // A write after the marker updates the sizes again.
    await old.applyChanges(
      generation,
      [upsert('Task', 12, task(3, TEAMS[2] ?? '', ' longer'))],
      12,
    );
    expect(await old.readBytes()).toEqual(reported(await recount(old)));
  });

  it('commits nothing when the build is interrupted, and the next start counts all again', async () => {
    const name = uniqueName();
    const { storage } = await bootstrapped(name);
    const expected = await storage.readBytes();
    await storage.close();
    await withoutMarker(name);
    const old = await open(name);
    const original: unknown = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      'put',
    )?.value;
    if (typeof original !== 'function') throw new Error('IDBObjectStore.put is missing');
    // The tab dies after the scan, as the sizes are about to be stored: the transaction aborts.
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (typeof value === 'object' && value !== null && 'bytesBuilt' in value) {
        this.transaction.abort();
      }
      return Reflect.apply(original, this, [value, key]) as IDBRequest<IDBValidKey>;
    });
    await expect(old.buildBytes()).rejects.toThrow();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(await old.readBytes()).toBeUndefined();
    const meta = await old.readMeta();
    expect(meta?.storedBytes).toBeUndefined();
    expect(meta?.teamBytes).toBeUndefined();
    expect(await old.buildBytes()).toBe(true);
    expect(await old.readBytes()).toEqual(expected);
  });

  it('builds once when two tabs start together', async () => {
    const name = uniqueName();
    const { storage } = await bootstrapped(name);
    const expected = await storage.readBytes();
    await storage.close();
    await withoutMarker(name);
    const [a, b] = await Promise.all([open(name), open(name)]);
    await Promise.all([a.buildBytes(), b.buildBytes()]);
    expect(await a.readBytes()).toEqual(expected);
    expect(await b.readBytes()).toEqual(expected);
  });

  it('builds nothing for a replica that was never bootstrapped', async () => {
    const storage = await open(uniqueName());
    expect(await storage.buildBytes()).toBe(true);
    expect(await storage.readBytes()).toBeUndefined();
  });
});

describe('two tabs writing one replica', () => {
  type Op =
    | {
        kind: 'put';
        tab: 0 | 1;
        n: number;
        team: number;
        pad: number;
        as: 'Task' | 'TaskPart' | 'Other';
      }
    | { kind: 'delete'; tab: 0 | 1; n: number; as: 'Task' | 'TaskPart' | 'Other' }
    | { kind: 'build'; tab: 0 | 1 };

  const model = fc.constantFrom<'Task' | 'TaskPart' | 'Other'>('Task', 'TaskPart', 'Other');
  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      kind: fc.constant('put' as const),
      tab: fc.constantFrom<0 | 1>(0, 1),
      n: fc.integer({ min: 1, max: 6 }),
      team: fc.integer({ min: 0, max: 2 }),
      pad: fc.integer({ min: 0, max: 30 }),
      as: model,
    }),
    fc.record({
      kind: fc.constant('delete' as const),
      tab: fc.constantFrom<0 | 1>(0, 1),
      n: fc.integer({ min: 1, max: 6 }),
      as: model,
    }),
    fc.record({ kind: fc.constant('build' as const), tab: fc.constantFrom<0 | 1>(0, 1) }),
  );

  it('ends with the totals of a recount, whatever the interleaving of writes and the build', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(fc.array(op, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 5 }),
        async (stripped, batches) => {
          const name = uniqueName();
          const first = await bootstrapped(name);
          await first.storage.close();
          if (stripped) await withoutMarker(name);
          const tabs = [await open(name), await open(name)] as const;
          const meta = await tabs[0].readMeta();
          const generation = meta?.generation ?? '';
          let version = 11;
          for (const batch of batches) {
            // The ops of a batch run at once: their transactions interleave across both tabs.
            await Promise.all(
              batch.map(async (step) => {
                const tab = tabs[step.tab];
                if (step.kind === 'build') {
                  await tab.buildBytes();
                  return;
                }
                version += 1;
                const row = (): { id: string } => {
                  const team = TEAMS[step.kind === 'put' ? step.team : 0] ?? '';
                  if (step.as === 'Task')
                    return task(step.n, team, step.kind === 'put' ? 'x'.repeat(step.pad) : '');
                  if (step.as === 'TaskPart') return part(step.n + 20, step.n, team);
                  return { id: id(step.n + 40) };
                };
                const rowId =
                  step.as === 'Task'
                    ? id(step.n)
                    : step.as === 'TaskPart'
                      ? id(step.n + 20)
                      : id(step.n + 40);
                const change: StoredChange =
                  step.kind === 'put'
                    ? upsert(step.as, version, row())
                    : { kind: 'delete', model: step.as, version, id: rowId };
                await tab.applyChanges(generation, [change], version);
              }),
            );
          }
          // A start that finds no marker counts it; with one it is a no-op.
          await tabs[0].buildBytes();
          const stored = await tabs[1].readBytes();
          const counted = await recount(tabs[0]);
          expect(stored).toEqual(reported(counted));
        },
      ),
      propertyParameters({ seed: PROPERTY_SEED, numRuns: 60 }),
    );
  });
});

describe('what the build counts and when it refuses', () => {
  it('skips content rows, as the writers do', async () => {
    const name = uniqueName();
    const { storage, generation } = await bootstrapped(name);
    await storage.writeContent(generation, {
      parents: [id(1)],
      rows: [
        { model: 'TaskNote', row: { id: id(21), issueId: id(1), body: 'a note' }, archived: false },
      ],
      version: 11,
      openedAt: 1,
      replay: [],
    });
    const expected = await storage.readBytes();
    await storage.close();
    await withoutMarker(name);
    const old = await open(name);
    expect(await old.buildBytes()).toBe(true);
    expect(await old.readBytes()).toEqual(expected);
  });

  it('reports not built, and writes nothing, for a meta it cannot read', async () => {
    const name = uniqueName();
    const { storage } = await bootstrapped(name);
    await storage.close();
    const db = await openDB(name);
    await db.put('meta', { unexpected: true }, 'meta');
    db.close();
    const broken = await open(name);
    expect(await broken.buildBytes()).toBe(false);
    expect(await broken.readBytes()).toBeUndefined();
    const raw = await openDB(name);
    expect(await raw.get('meta', 'meta')).toEqual({ unexpected: true });
    raw.close();
  });

  it('never claims sizes for a storage opened without an issue shape', async () => {
    const name = uniqueName();
    const storage = await IndexedDbStorage.open(name, MODELS, CONTENT);
    const generation = await storage.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      groups: ['workspace'],
    });
    await storage.writeBootstrapRows(generation, ROWS);
    expect(await storage.buildBytes()).toBe(false);
    expect(await storage.readBytes()).toBeUndefined();
    expect((await storage.readMeta())?.bytesBuilt).toBeUndefined();
    const memory = new MemoryStorage(MODELS, CONTENT);
    const memoryGeneration = await memory.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      groups: ['workspace'],
    });
    await memory.writeBootstrapRows(memoryGeneration, ROWS);
    expect(await memory.buildBytes()).toBe(false);
    expect(await memory.readBytes()).toBeUndefined();
  });

  it('never saves a negative figure when rows changed without their sizes', async () => {
    const name = uniqueName();
    const { storage, generation } = await bootstrapped(name);
    await storage.close();
    // An older app version in another tab removed a row and left the sizes alone: make `meta`
    // report less than the rows hold.
    const db = await openDB(name);
    const tx = db.transaction('meta', 'readwrite');
    const stored: unknown = await tx.store.get('meta');
    const meta = typeof stored === 'object' && stored !== null ? { ...stored } : {};
    await tx.store.put({ ...meta, storedBytes: 1, teamBytes: { [TEAMS[0] ?? '']: 1 } }, 'meta');
    await tx.done;
    db.close();
    const tab = await open(name);
    await tab.applyChanges(
      generation,
      [{ kind: 'delete', model: 'Task', version: 11, id: id(1) }],
      11,
    );
    const bytes = await tab.readBytes();
    expect(bytes?.storedBytes).toBeGreaterThanOrEqual(0);
    for (const size of Object.values(bytes?.teamBytes ?? {}))
      expect(size).toBeGreaterThanOrEqual(0);
  });

  it('opens a read-write transaction only when the sizes are missing, and checks again inside it', async () => {
    const name = uniqueName();
    const { storage } = await bootstrapped(name);
    await storage.close();
    await withoutMarker(name);
    const old = await open(name);
    const original: unknown = Object.getOwnPropertyDescriptor(
      IDBDatabase.prototype,
      'transaction',
    )?.value;
    if (typeof original !== 'function') throw new Error('IDBDatabase.transaction is missing');
    const modes: (IDBTransactionMode | undefined)[] = [];
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
      this: IDBDatabase,
      stores: string | Iterable<string>,
      mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ) {
      modes.push(mode);
      return Reflect.apply(original, this, [stores, mode, options]) as IDBTransaction;
    });
    // Missing: a read-write transaction counts them.
    expect(await old.buildBytes()).toBe(true);
    expect(modes.filter((mode) => mode === 'readwrite')).toHaveLength(1);
    // Built: nothing but a read.
    modes.length = 0;
    expect(await old.buildBytes()).toBe(true);
    expect(modes.filter((mode) => mode === 'readwrite')).toHaveLength(0);
    // Two tabs that both found the marker missing: the second finds it inside its transaction.
    vi.restoreAllMocks();
    await old.close();
    await withoutMarker(name);
    const [a, b] = await Promise.all([open(name), open(name)]);
    const expected = await Promise.all([a.buildBytes(), b.buildBytes()]);
    expect(expected).toEqual([true, true]);
    expect(await a.readBytes()).toEqual(await b.readBytes());
  });
});
