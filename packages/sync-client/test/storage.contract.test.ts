import { afterAll, describe, expect, it } from 'vitest';
import type {
  IssueShape,
  PendingRecord,
  QueueClaim,
  StoredChange,
  SyncStorage,
} from '../src/storage/types.js';
import { QueueFencedError, StorageFencedError } from '../src/storage/types.js';
import { debugRow, id, noteRow } from './support/models.js';
import { BACKENDS, closePorts, uniqueName } from './support/storage.js';

const MODELS = ['DebugItem', 'Card'];
const HASH = 'a'.repeat(64);
const start = (lastSyncId = 10) => ({
  schemaHash: HASH,
  lastSyncId,
  groups: ['workspace' as const],
});
const rows = (...ns: number[]) =>
  ns.map((n) => ({ model: 'DebugItem', row: debugRow(n), archived: false }));

async function readAll(storage: SyncStorage, model = 'DebugItem', pageSize = 1000) {
  const all = [];
  let after: string | undefined;
  do {
    const page = await storage.readRows(model, after, pageSize);
    all.push(...page.rows);
    after = page.next;
  } while (after !== undefined);
  return all;
}

const upsert = (
  version: number,
  n: number,
  fields: Record<string, unknown> = {},
): StoredChange => ({
  kind: 'upsert',
  model: 'DebugItem',
  version,
  row: debugRow(n, fields),
});
const AT = '2026-11-12T10:00:00.000Z';
/** An archive carries the row with `archivedAt` set, an unarchive with it cleared (v0.7). */
const change = (
  kind: 'archive' | 'unarchive' | 'delete',
  version: number,
  n: number,
  fields: Record<string, unknown> = {},
): StoredChange =>
  kind === 'delete'
    ? { kind, model: 'DebugItem', version, id: id(n) }
    : {
        kind,
        model: 'DebugItem',
        version,
        row: debugRow(n, { archivedAt: kind === 'archive' ? AT : null, ...fields }),
      };

afterAll(closePorts);

describe.each(BACKENDS)('$name storage', (backend) => {
  const open = (name: string) => backend.open(name, MODELS);

  it('stores a bootstrap and reads it back, marking it ready only at the end', async () => {
    const storage = await open(uniqueName());
    expect(await storage.readMeta()).toBeUndefined();
    const generation = await storage.beginBootstrap(start());
    await storage.writeBootstrapRows(generation, rows(1, 2, 3));
    expect(await storage.readMeta()).toMatchObject({ state: 'bootstrapping', lastSyncId: 10 });
    await storage.finishBootstrap(generation);
    expect(await storage.readMeta()).toMatchObject({
      state: 'ready',
      generation,
      schemaHash: HASH,
    });
    expect((await readAll(storage)).map((r) => r.row)).toEqual([
      debugRow(1),
      debugRow(2),
      debugRow(3),
    ]);
    await storage.close();
  });

  it('keeps the archived flag of bootstrap rows', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start());
    await storage.writeBootstrapRows(generation, [
      { model: 'DebugItem', row: debugRow(1), archived: true },
    ]);
    expect(await readAll(storage)).toEqual([{ row: debugRow(1), archived: true }]);
    await storage.close();
  });

  it('pages through rows in id order', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start());
    await storage.writeBootstrapRows(generation, rows(5, 1, 4, 2, 3));
    const first = await storage.readRows('DebugItem', undefined, 2);
    expect(first.rows.map((r) => r.row.id)).toEqual([id(1), id(2)]);
    expect(first.next).toBe(id(2));
    expect((await readAll(storage, 'DebugItem', 2)).length).toBe(5);
    await storage.close();
  });

  it('starts every bootstrap from an empty replica', async () => {
    const storage = await open(uniqueName());
    const first = await storage.beginBootstrap(start());
    await storage.writeBootstrapRows(first, rows(1, 2));
    const second = await storage.beginBootstrap(start(20));
    await storage.writeBootstrapRows(second, rows(3));
    expect((await readAll(storage)).map((r) => r.row.id)).toEqual([id(3)]);
    await storage.close();
  });

  it('applies deltas and advances lastSyncId in the same write', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start(10));
    await storage.writeBootstrapRows(generation, rows(1, 2));
    await storage.applyChanges(
      generation,
      [upsert(11, 1, { title: 'Renamed' }), change('archive', 12, 2), upsert(13, 3)],
      13,
    );
    const stored = await readAll(storage);
    expect(stored).toEqual([
      { row: debugRow(1, { title: 'Renamed' }), archived: false },
      { row: debugRow(2, { archivedAt: AT }), archived: true },
      { row: debugRow(3), archived: false },
    ]);
    expect((await storage.readMeta())?.lastSyncId).toBe(13);
    await storage.close();
  });

  it('keeps a lagging tab from undoing newer changes (versions, tombstones, lastSyncId)', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start(10));
    await storage.writeBootstrapRows(generation, rows(1, 2));
    // The fast tab is at 20: row 1 renamed at 15, row 2 deleted at 18.
    await storage.applyChanges(
      generation,
      [upsert(15, 1, { title: 'New' }), change('delete', 18, 2)],
      20,
    );
    // The slow tab replays 11–14: an older rename of row 1 and an older update of row 2.
    await storage.applyChanges(
      generation,
      [upsert(11, 1, { title: 'Old' }), upsert(14, 2, { title: 'Zombie' })],
      14,
    );
    expect((await readAll(storage)).map((r) => r.row)).toEqual([debugRow(1, { title: 'New' })]);
    expect((await storage.readMeta())?.lastSyncId).toBe(20);
    await storage.close();
  });

  // SPEC-011 §5.5: archive and unarchive are an upsert plus the flag.
  it('stores the row an archive or unarchive carries, even one it never stored', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start());
    await storage.applyChanges(
      generation,
      [change('unarchive', 11, 7, { title: 'Restored' }), change('archive', 12, 8)],
      12,
    );
    expect(await readAll(storage)).toEqual([
      { row: debugRow(7, { title: 'Restored' }), archived: false },
      { row: debugRow(8, { archivedAt: AT }), archived: true },
    ]);
    await storage.close();
  });

  it('keeps an archived row archived through an update, and restores a deleted row from a newer unarchive', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start(10));
    await storage.writeBootstrapRows(generation, rows(1, 2));
    await storage.applyChanges(
      generation,
      [
        change('archive', 11, 1),
        upsert(12, 1, { title: 'Edited', archivedAt: AT }),
        change('delete', 13, 2),
        change('unarchive', 14, 2, { title: 'Back' }),
      ],
      14,
    );
    expect(await readAll(storage)).toEqual([
      { row: debugRow(1, { title: 'Edited', archivedAt: AT }), archived: true },
      { row: debugRow(2, { title: 'Back' }), archived: false },
    ]);
    await storage.close();
  });

  it('never lets an older archive or unarchive overwrite a newer update or delete', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start(10));
    await storage.writeBootstrapRows(generation, rows(1, 2, 3));
    // The fast tab is at 20: row 1 updated at 15, row 2 deleted at 16, row 3 archived at 17.
    await storage.applyChanges(
      generation,
      [upsert(15, 1, { title: 'Newer' }), change('delete', 16, 2), change('archive', 17, 3)],
      20,
    );
    // The slow tab replays 11–13: an older archive of row 1, an older unarchive of row 2 (the
    // tombstone keeps it deleted) and an older unarchive of row 3.
    await storage.applyChanges(
      generation,
      [change('archive', 11, 1), change('unarchive', 12, 2), change('unarchive', 13, 3)],
      13,
    );
    expect(await readAll(storage)).toEqual([
      { row: debugRow(1, { title: 'Newer' }), archived: false },
      { row: debugRow(3, { archivedAt: AT }), archived: true },
    ]);
    expect((await storage.readMeta())?.lastSyncId).toBe(20);
    await storage.close();
  });

  it('fences a tab once another tab re-bootstraps the replica', async () => {
    const name = uniqueName();
    const tabA = await open(name);
    const tabB = await open(name);
    const generationA = await tabA.beginBootstrap(start());
    await tabA.writeBootstrapRows(generationA, rows(1));
    const generationB = await tabB.beginBootstrap(start(30));

    await expect(tabA.writeBootstrapRows(generationA, rows(2))).rejects.toBeInstanceOf(
      StorageFencedError,
    );
    await expect(tabA.applyChanges(generationA, [upsert(31, 1)], 31)).rejects.toBeInstanceOf(
      StorageFencedError,
    );
    await expect(tabA.finishBootstrap(generationA)).rejects.toBeInstanceOf(StorageFencedError);
    // The fenced writes changed nothing.
    await tabB.finishBootstrap(generationB);
    expect(await readAll(tabB)).toEqual([]);
    expect((await tabB.readMeta())?.lastSyncId).toBe(30);
    await tabA.close();
    await tabB.close();
  });

  it('clears rows and meta on resync', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start());
    await storage.writeBootstrapRows(generation, rows(1));
    await storage.finishBootstrap(generation);
    await storage.clear();
    expect(await storage.readMeta()).toBeUndefined();
    expect(await readAll(storage)).toEqual([]);
    await expect(storage.applyChanges(generation, [upsert(11, 1)], 11)).rejects.toBeInstanceOf(
      StorageFencedError,
    );
    await storage.close();
  });

  it('rejects models it was not opened with', async () => {
    const storage = await open(uniqueName());
    await expect(storage.readRows('Nope', undefined, 10)).rejects.toThrow(/Unknown model Nope/);
    await storage.close();
  });

  it('writes nothing from a batch that names an unknown model', async () => {
    const storage = await open(uniqueName());
    const generation = await storage.beginBootstrap(start(10));
    await storage.writeBootstrapRows(generation, rows(1));
    const bad: StoredChange = { kind: 'delete', model: 'Nope', version: 12, id: id(9) };
    await expect(
      storage.applyChanges(generation, [upsert(11, 1, { title: 'Renamed' }), bad], 12),
    ).rejects.toThrow();
    expect(await readAll(storage)).toEqual([{ row: debugRow(1), archived: false }]);
    expect((await storage.readMeta())?.lastSyncId).toBe(10);
    await storage.close();
  });

  describe('mutation queue (PLAN-002 S8)', () => {
    const CLIENT = '0190f4c4-0000-7000-8000-0000000000a1';
    const OTHER = '0190f4c4-0000-7000-8000-0000000000b2';
    const entry = (seq: number, clientId = CLIENT): PendingRecord => ({
      clientId,
      seq,
      op: 'debug.touch',
      input: { id: id(seq) },
      at: '2026-11-06T10:00:00.000Z',
    });
    /** `fresh: null`: adopt only. */
    const claim = (
      owner: string,
      now: number,
      more: { clientId?: string; fresh?: string | null } = {},
    ): QueueClaim => {
      const fresh = more.fresh === undefined ? OTHER : more.fresh;
      return {
        owner,
        now,
        leaseUntil: now + 15_000,
        ...(fresh === null ? {} : { fresh }),
        ...(more.clientId === undefined ? {} : { clientId: more.clientId }),
      };
    };

    it('claims a named queue, stores entries in seq order, and keeps them through a re-bootstrap', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      expect(await storage.claimQueue(claim('tab-a', 0, { clientId: CLIENT }))).toEqual({
        client: { clientId: CLIENT, nextSeq: 1, owner: 'tab-a', leaseUntil: 15_000 },
        pending: [],
      });
      await storage.writeQueue({
        clientId: CLIENT,
        owner: 'tab-a',
        nextSeq: 4,
        put: [entry(3), entry(1), entry(2)],
      });
      await storage.writeQueue({
        clientId: CLIENT,
        owner: 'tab-a',
        remove: [1],
        put: [{ ...entry(2), lastSyncId: 40 }],
      });
      await storage.beginBootstrap(start());
      await storage.clear();

      const queue = await storage.readQueue();
      expect(queue.clients).toEqual([
        { clientId: CLIENT, nextSeq: 4, owner: 'tab-a', leaseUntil: 15_000 },
      ]);
      expect(queue.pending).toEqual([{ ...entry(2), lastSyncId: 40 }, entry(3)]);
      await storage.close();
    });

    it('round-trips skipped and acked (PLAN-022 S6), and still loads records without them', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      await storage.claimQueue(claim('tab-a', 0, { clientId: CLIENT }));
      // The largest result the codec allows: 250 entries of a 240-byte message and a 6-part path.
      const skipped = Array.from({ length: 250 }, (_, index) => ({
        index,
        code: 'NOT_FOUND',
        message: `${'é'.repeat(118)}…`,
        path: ['updates', index, 'status', 'a', 'b', 'c'],
      }));
      await storage.writeQueue({
        clientId: CLIENT,
        owner: 'tab-a',
        nextSeq: 4,
        put: [entry(1), { ...entry(2), lastSyncId: 41, skipped }, { ...entry(3), acked: true }],
      });
      const { pending } = await storage.readQueue();
      expect(pending).toEqual([
        entry(1),
        { ...entry(2), lastSyncId: 41, skipped },
        { ...entry(3), acked: true },
      ]);
      // The old record carries neither key, as before.
      expect(Object.keys(pending[0] ?? {})).not.toContain('acked');
      expect(Object.keys(pending[0] ?? {})).not.toContain('skipped');
      await storage.close();
    });

    it('fences the old owner once another tab claims its queue', async () => {
      const name = uniqueName();
      const a = await backend.open(name, MODELS);
      const b = await backend.open(name, MODELS);
      await a.claimQueue(claim('tab-a', 0, { clientId: CLIENT }));
      await b.claimQueue(claim('tab-b', 0, { clientId: CLIENT }));
      await expect(
        a.writeQueue({ clientId: CLIENT, owner: 'tab-a', put: [entry(1)] }),
      ).rejects.toBeInstanceOf(QueueFencedError);
      await b.writeQueue({ clientId: CLIENT, owner: 'tab-b', put: [entry(1)] });
      expect((await b.readQueue()).pending).toEqual([entry(1)]);
      await a.close();
      await b.close();
    });

    it('without a named queue, adopts one whose lease ran out, else starts a new one', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      await storage.claimQueue(claim('tab-a', 0, { clientId: CLIENT })); // lease until 15 s
      await storage.writeQueue({ clientId: CLIENT, owner: 'tab-a', put: [entry(1)] });
      const early = await storage.claimQueue(claim('tab-b', 10_000));
      expect(early?.client).toMatchObject({ clientId: OTHER, owner: 'tab-b', nextSeq: 1 });
      const late = await storage.claimQueue(claim('tab-c', 20_000));
      expect(late?.client).toMatchObject({ clientId: CLIENT, owner: 'tab-c' });
      await storage.close();
    });

    it('adopts an abandoned queue with mutations before an empty one, and returns them with the claim', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      const EMPTY = '0190f4c4-0000-7000-8000-000000000001'; // sorts before CLIENT
      await storage.claimQueue(claim('tab-a', 0, { clientId: EMPTY }));
      await storage.claimQueue(claim('tab-b', 0, { clientId: CLIENT }));
      await storage.writeQueue({
        clientId: CLIENT,
        owner: 'tab-b',
        nextSeq: 3,
        put: [entry(1), entry(2)],
      });

      const adopted = await storage.claimQueue(claim('tab-c', 20_000));
      expect(adopted).toEqual({
        client: { clientId: CLIENT, nextSeq: 3, owner: 'tab-c', leaseUntil: 35_000 },
        pending: [entry(1), entry(2)],
      });
      await storage.close();
    });

    it('leaves an expired queue with nothing pending to its tab, and forgets abandoned empty ones (review M1)', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      const THIRD = '0190f4c4-0000-7000-8000-0000000000c3';
      const FOURTH = '0190f4c4-0000-7000-8000-0000000000d4';
      const ids = async () => (await storage.readQueue()).clients.map((c) => c.clientId);
      await storage.claimQueue(claim('tab-a', 0, { clientId: CLIENT })); // empty, lease until 15 s

      // Its tab may only be frozen: adopting an empty queue gains nothing and fences it.
      const b = await storage.claimQueue(claim('tab-b', 20_000));
      expect(b?.client.clientId).toBe(OTHER);
      expect(await ids()).toEqual([CLIENT, OTHER]);

      // B closes cleanly (lease 0): its empty queue is forgotten at the next claim.
      await storage.writeQueue({ clientId: OTHER, owner: 'tab-b', leaseUntil: 0 });
      await storage.claimQueue(claim('tab-c', 21_000, { fresh: THIRD }));
      expect(await ids()).toEqual([CLIENT, THIRD]);

      // A day after their leases ended, empty queues are forgotten too.
      await storage.claimQueue(claim('tab-d', 36_000 + 86_400_000 + 1, { fresh: FOURTH }));
      expect(await ids()).toEqual([FOURTH]);
      await storage.close();
    });

    it('without `fresh`, only adopts: nothing to adopt claims nothing (review M1)', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      expect(await storage.claimQueue(claim('tab-a', 0, { fresh: null }))).toBeUndefined();
      expect((await storage.readQueue()).clients).toEqual([]);

      await storage.claimQueue(claim('tab-b', 0, { clientId: CLIENT }));
      await storage.writeQueue({ clientId: CLIENT, owner: 'tab-b', put: [entry(1)] });
      const adopted = await storage.claimQueue(claim('tab-c', 20_000, { fresh: null }));
      expect(adopted).toMatchObject({
        client: { clientId: CLIENT, owner: 'tab-c' },
        pending: [entry(1)],
      });
      await storage.close();
    });

    it('cannot write a queue nobody claimed', async () => {
      const storage = await backend.open(uniqueName(), MODELS);
      await expect(
        storage.writeQueue({ clientId: CLIENT, owner: 'tab-a', put: [entry(1)] }),
      ).rejects.toBeInstanceOf(QueueFencedError);
      expect((await storage.readQueue()).pending).toEqual([]);
      await storage.close();
    });
  });
});

// SPEC-011 §5.3 steps 3–4, §5.4, E18, E23, E24, E25; PLAN-011 S5b: content rows and the hydrated set.
describe.each(BACKENDS)('$name content storage', (backend) => {
  const CONTENT_MODELS = ['DebugItem', 'Note'];
  const REFS = [{ model: 'Note', field: 'itemId', parent: 'DebugItem' }];
  const open = (name: string) => backend.open(name, CONTENT_MODELS, REFS);
  const note = (version: number, n: number, item: number, body?: string): StoredChange => ({
    kind: 'upsert',
    model: 'Note',
    version,
    row: noteRow(n, item, body),
  });
  const noteGone = (version: number, n: number): StoredChange => ({
    kind: 'delete',
    model: 'Note',
    version,
    id: id(n),
  });
  /** A replica at id 10 holding items 1 and 2, nothing hydrated. */
  async function seeded(name = uniqueName()) {
    const storage = await open(name);
    const generation = await storage.beginBootstrap(start());
    await storage.writeBootstrapRows(generation, rows(1, 2));
    await storage.finishBootstrap(generation);
    return { storage, generation, name };
  }
  const answer = (
    version: number,
    parents: number[],
    notes: [number, number, string?][],
    replay: StoredChange[] = [],
  ) => ({
    parents: parents.map(id),
    rows: notes.map(([n, item, body]) => ({
      model: 'Note',
      row: noteRow(n, item, body),
      archived: false,
    })),
    version,
    openedAt: 1,
    replay,
  });
  /** What the stored generation holds for `item`. */
  const content = async (storage: SyncStorage, item: number) => {
    const meta = await storage.readMeta();
    if (meta === undefined) return { hydrated: false, rows: [] };
    const read = await storage.readContent(meta.generation, id(item));
    return {
      hydrated: read.hydrated,
      rows: read.records.map((r) => [r.row.id, r.row['body'], r.version]).sort(),
    };
  };

  it('stores an answer’s rows and marks its parents hydrated together', async () => {
    const { storage, generation } = await seeded();
    await storage.writeContent(
      generation,
      answer(
        12,
        [1],
        [
          [11, 1],
          [12, 1],
        ],
      ),
    );
    expect(await content(storage, 1)).toEqual({
      hydrated: true,
      rows: [
        [id(11), 'Note 11', 12],
        [id(12), 'Note 12', 12],
      ],
    });
    expect(await storage.readHydrated()).toEqual([id(1)]);
    expect(await content(storage, 2)).toEqual({ hydrated: false, rows: [] });
    await storage.close();
  });

  it('stores the replay above C with the answer: another tab reading right after sees it (§5.3 step 3)', async () => {
    const { storage: tabA, generation, name } = await seeded();
    const tabB = backend.name === 'memory' ? tabA : await open(name);
    // Packets 13–15 arrived while the answer at 12 was in flight; storage dropped them then.
    await tabA.applyChanges(generation, [note(13, 11, 1, 'Edited'), note(14, 13, 1)], 15);
    await tabA.writeContent(
      generation,
      answer(
        12,
        [1, 2],
        [
          [11, 1],
          [12, 1],
        ],
        [note(14, 13, 1), note(13, 11, 1, 'Edited'), noteGone(15, 12), note(15, 21, 2)],
      ),
    );
    // In version order, under the delta rules: 11 edited, 12 tombstoned, 13 added.
    expect(await content(tabB, 1)).toEqual({
      hydrated: true,
      rows: [
        [id(11), 'Edited', 13],
        [id(13), 'Note 13', 14],
      ],
    });
    expect(await content(tabB, 2)).toEqual({ hydrated: true, rows: [[id(21), 'Note 21', 15]] });
    await tabA.close();
    if (tabB !== tabA) await tabB.close();
  });

  it('replays no upsert of a parent the answer skips, nor over a newer row', async () => {
    const { storage, generation } = await seeded();
    await storage.applyChanges(generation, [change('delete', 11, 2)], 11);
    await storage.writeContent(generation, answer(11, [1], []));
    await storage.applyChanges(generation, [note(16, 11, 1, 'Newer')], 16);
    await storage.writeContent(
      generation,
      answer(12, [1, 2], [], [note(14, 11, 1, 'Older'), note(14, 21, 2)]),
    );
    expect(await content(storage, 1)).toEqual({ hydrated: true, rows: [[id(11), 'Newer', 16]] });
    expect(await content(storage, 2)).toEqual({ hydrated: false, rows: [] });
    await storage.close();
  });

  it('writes neither rows nor marks for a fenced generation', async () => {
    const { storage, generation, name } = await seeded();
    const other = backend.name === 'memory' ? storage : await open(name);
    const next = await other.beginBootstrap(start(20));
    await other.writeBootstrapRows(next, rows(1));
    await other.finishBootstrap(next);
    await expect(
      storage.writeContent(generation, answer(12, [1], [[11, 1]])),
    ).rejects.toBeInstanceOf(StorageFencedError);
    // Nor does it read another generation's content: it may lag the fenced tab (PLAN-011 S5b).
    await expect(storage.readContent(generation, id(1))).rejects.toBeInstanceOf(StorageFencedError);
    expect(await content(other, 1)).toEqual({ hydrated: false, rows: [] });
    await storage.close();
    if (other !== storage) await other.close();
  });

  it('skips a parent it doesn’t hold or holds as a tombstone, with its rows (E23)', async () => {
    const { storage, generation } = await seeded();
    await storage.applyChanges(generation, [change('delete', 11, 2)], 11);
    await storage.writeContent(
      generation,
      answer(
        12,
        [1, 2, 3],
        [
          [11, 1],
          [21, 2],
          [31, 3],
        ],
      ),
    );
    expect(await storage.readHydrated()).toEqual([id(1)]);
    expect(await content(storage, 2)).toEqual({ hydrated: false, rows: [] });
    expect(await content(storage, 3)).toEqual({ hydrated: false, rows: [] });
    await storage.close();
  });

  it('keeps content upserts only for hydrated parents (§5.3 step 4)', async () => {
    const { storage, generation } = await seeded();
    await storage.writeContent(generation, answer(11, [1], []));
    await storage.applyChanges(generation, [note(12, 11, 1), note(13, 21, 2)], 13);
    expect(await content(storage, 1)).toEqual({ hydrated: true, rows: [[id(11), 'Note 11', 12]] });
    expect(await content(storage, 2)).toEqual({ hydrated: false, rows: [] });
    await storage.close();
  });

  it('hydrates the parents a batch names, before its content (an Issue I, §5.3 step 5)', async () => {
    const { storage, generation } = await seeded();
    await storage.applyChanges(generation, [upsert(11, 3), note(12, 31, 3)], 12, undefined, [
      id(3),
    ]);
    expect(await content(storage, 3)).toEqual({ hydrated: true, rows: [[id(31), 'Note 31', 12]] });
    await storage.close();
  });

  it('stores a content D as a tombstone, so an older answer can’t bring the row back (E25)', async () => {
    const { storage, generation } = await seeded();
    await storage.applyChanges(generation, [noteGone(14, 11)], 14);
    await storage.writeContent(
      generation,
      answer(
        12,
        [1],
        [
          [11, 1],
          [12, 1],
        ],
      ),
    );
    expect(await content(storage, 1)).toEqual({ hydrated: true, rows: [[id(12), 'Note 12', 12]] });
    await storage.close();
  });

  it('never lets an answer overwrite a newer row', async () => {
    const { storage, generation } = await seeded();
    await storage.writeContent(generation, answer(11, [1], []));
    await storage.applyChanges(generation, [note(14, 11, 1, 'Newer')], 14);
    await storage.writeContent(generation, answer(12, [1], [[11, 1, 'Older']]));
    expect(await content(storage, 1)).toEqual({ hydrated: true, rows: [[id(11), 'Newer', 14]] });
    await storage.close();
  });

  it('drops the content and mark of a parent a batch leaves deleted, and keeps them across D+U (E24)', async () => {
    const { storage, generation } = await seeded();
    await storage.writeContent(
      generation,
      answer(
        11,
        [1, 2],
        [
          [11, 1],
          [21, 2],
        ],
      ),
    );
    await storage.applyChanges(generation, [change('delete', 12, 1), upsert(13, 1)], 13);
    expect(await content(storage, 1)).toEqual({ hydrated: true, rows: [[id(11), 'Note 11', 11]] });
    await storage.applyChanges(generation, [change('delete', 14, 2)], 14);
    expect(await content(storage, 2)).toEqual({ hydrated: false, rows: [] });
    expect(await storage.readHydrated()).toEqual([id(1)]);
    await storage.close();
  });

  it('shares the hydrated set between tabs: one tab’s hydration keeps the other’s packets (E18)', async () => {
    const { storage: tabA, generation, name } = await seeded();
    const tabB = backend.name === 'memory' ? tabA : await open(name);
    await tabA.writeContent(generation, answer(11, [1], [[11, 1]]));
    await tabB.applyChanges(generation, [note(12, 12, 1)], 12);
    expect(await content(tabA, 1)).toEqual({
      hydrated: true,
      rows: [
        [id(11), 'Note 11', 11],
        [id(12), 'Note 12', 12],
      ],
    });
    expect(await tabB.readHydrated()).toEqual([id(1)]);
    await tabA.close();
    if (tabB !== tabA) await tabB.close();
  });

  describe('the content cache (§5.4, Q11; PLAN-011 S7)', () => {
    const marks = async (storage: SyncStorage) =>
      [...(await storage.readContentMarks())].sort((a, b) => (a.parent < b.parent ? -1 : 1));

    it('keeps when each hydrated parent was last opened: 0 for one an I packet hydrated', async () => {
      const { storage, generation } = await seeded();
      await storage.writeContent(generation, { ...answer(11, [1], [[11, 1]]), openedAt: 500 });
      await storage.applyChanges(generation, [upsert(12, 2)], 12, undefined, [id(2)]);
      expect(await marks(storage)).toEqual([
        { parent: id(1), openedAt: 500 },
        { parent: id(2), openedAt: 0 },
      ]);
      await storage.touchContent(generation, [id(2), id(3)], 700);
      // Only later times move a mark; a parent not hydrated gets none.
      await storage.touchContent(generation, [id(1)], 400);
      expect(await marks(storage)).toEqual([
        { parent: id(1), openedAt: 500 },
        { parent: id(2), openedAt: 700 },
      ]);
      await storage.close();
    });

    it('evicts a parent’s rows and mark together, keeping its tombstones and other parents', async () => {
      const { storage, generation } = await seeded();
      await storage.writeContent(
        generation,
        answer(
          11,
          [1, 2],
          [
            [11, 1],
            [12, 1],
            [21, 2],
          ],
        ),
      );
      await storage.applyChanges(generation, [noteGone(13, 12)], 13);
      expect(await storage.evictContent(generation, [{ parent: id(1), openedAt: 1 }])).toEqual([
        id(1),
      ]);
      expect(await content(storage, 1)).toEqual({ hydrated: false, rows: [] });
      expect(await content(storage, 2)).toEqual({
        hydrated: true,
        rows: [[id(21), 'Note 21', 11]],
      });
      // Its packets are dropped now, as for any parent no tab hydrated…
      await storage.applyChanges(generation, [note(14, 11, 1, 'Edited')], 14);
      expect(await content(storage, 1)).toEqual({ hydrated: false, rows: [] });
      // …and the tombstone of note 12 still keeps an older answer from bringing it back (E25).
      await storage.writeContent(
        generation,
        answer(
          12,
          [1],
          [
            [11, 1],
            [12, 1],
          ],
        ),
      );
      expect(await content(storage, 1)).toEqual({
        hydrated: true,
        rows: [[id(11), 'Note 11', 12]],
      });
      await storage.close();
    });

    it('keeps a parent opened since its mark was read, and skips one not hydrated', async () => {
      const { storage, generation } = await seeded();
      await storage.writeContent(generation, answer(11, [1], [[11, 1]]));
      await storage.touchContent(generation, [id(1)], 900);
      const evicted = await storage.evictContent(generation, [
        { parent: id(1), openedAt: 1 },
        { parent: id(2), openedAt: 1 },
      ]);
      expect(evicted).toEqual([]);
      expect(await content(storage, 1)).toEqual({
        hydrated: true,
        rows: [[id(11), 'Note 11', 11]],
      });
      await storage.close();
    });

    it('refuses to evict or touch from another generation', async () => {
      const { storage } = await seeded();
      await expect(
        storage.evictContent('elsewhere', [{ parent: id(1), openedAt: 1 }]),
      ).rejects.toBeInstanceOf(StorageFencedError);
      await expect(storage.touchContent('elsewhere', [id(1)], 1)).rejects.toBeInstanceOf(
        StorageFencedError,
      );
      await storage.close();
    });
  });

  it('clears the hydrated set and content on re-bootstrap and resync (§5.3 step 7)', async () => {
    const { storage, generation } = await seeded();
    await storage.writeContent(generation, answer(11, [1], [[11, 1]]));
    const next = await storage.beginBootstrap(start(20));
    await storage.writeBootstrapRows(next, rows(1));
    await storage.finishBootstrap(next);
    expect(await content(storage, 1)).toEqual({ hydrated: false, rows: [] });
    await storage.writeContent(next, answer(21, [1], [[11, 1]]));
    await storage.clear();
    expect(await storage.readHydrated()).toEqual([]);
    expect(await content(storage, 1)).toEqual({ hydrated: false, rows: [] });
    await storage.close();
  });
});

// PLAN-021 S10: replica sizes. The byte counts below are written out by hand from the row's JSON
// (one byte per character except where noted), so the test does not check the counting code
// against itself. Rows use one-character ids and a one-character team so the counts stay readable.
describe.each(BACKENDS)('$name storage, replica size contract', (backend) => {
  const SIZE_MODELS = ['Task', 'TaskPart', 'Other'];
  const SHAPE: IssueShape = {
    issue: 'Task',
    children: [{ model: 'TaskPart', field: 'issueId' }],
    content: [],
  };
  type Row = { id: string; [field: string]: unknown };
  /** `{"id":"a","teamId":"t","groups":["team:t"]}` is 43 bytes. */
  const row = (rowId: string, extra: Record<string, unknown> = {}): Row => ({
    id: rowId,
    teamId: 't',
    groups: ['team:t'],
    ...extra,
  });
  const record = (model: string, r: Row) => ({ model, row: r, archived: false });
  const T = 't';

  async function open() {
    const storage = await backend.open(uniqueName(), SIZE_MODELS, [], SHAPE);
    const generation = await storage.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      // A team is reported only while its cursor is saved: the bootstrap's `team:` groups set it
      // and a finished bootstrap reports it, as the app's own start does.
      groups: ['workspace', `team:${T}`],
    });
    await storage.finishBootstrap(generation);
    return { storage, generation };
  }
  const sizes = (storage: SyncStorage) => storage.readBytes();
  /** An independent recount: the stored rows measured with a TextEncoder. */
  async function recount(storage: SyncStorage) {
    let stored = 0;
    const teams: Record<string, number> = {};
    for (const model of SIZE_MODELS) {
      const page = await storage.readRows(model, undefined, 1000);
      for (const { row: r } of page.rows) {
        const bytes = new TextEncoder().encode(JSON.stringify(r)).length;
        stored += bytes;
        const groups = r['groups'];
        const team = r['teamId'];
        const inTeam =
          model !== 'Other' &&
          typeof team === 'string' &&
          (!Array.isArray(groups) || groups.includes(`team:${team}`));
        if (inTeam) teams[team] = (teams[team] ?? 0) + bytes;
      }
    }
    return { storedBytes: stored, teamBytes: teams };
  }

  it('measures rows by hand-counted UTF-8 JSON bytes', async () => {
    const { storage, generation } = await open();
    await storage.writeBootstrapRows(generation, [
      record('Task', row('a')), // 43
      record('Task', row('b', { title: 'é' })), // 43 + 13: `,"title":"é"` with é as 2 bytes
      record('Task', row('c', { title: '🚀' })), // 43 + 15: the emoji is 4 bytes
      record('Task', row('d', { title: '\uD800' })), // 43 + 17: a lone surrogate is escaped, `"\ud800"`
      record('Task', { id: 'e', teamId: T }), // 23: `{"id":"e","teamId":"t"}`, no groups
      record('Task', row('f', { note: undefined })), // 43: an undefined field is not in the JSON
      record('Task', { id: 'u', teamId: T, groups: ['user:m'] }), // 43, in the total only
      record('Other', { id: 'o', n: 1 }), // 16: `{"id":"o","n":1}`
    ]);
    // Team t: 43 + 56 + 58 + 60 + 23 + 43 = 283. Total: 283 + 43 + 16 = 342.
    expect(await sizes(storage)).toEqual({ storedBytes: 342, teamBytes: { [T]: 283 } });
    expect(await recount(storage)).toEqual({ storedBytes: 342, teamBytes: { [T]: 283 } });
  });

  it('counts rows sent again, and a row twice in one chunk, once', async () => {
    const { storage, generation } = await open();
    const chunk = [record('Task', row('a')), record('Task', row('b'))];
    await storage.writeBootstrapRows(generation, chunk);
    await storage.writeBootstrapRows(generation, chunk);
    expect(await sizes(storage)).toEqual({ storedBytes: 86, teamBytes: { [T]: 86 } });
    await storage.writeBootstrapRows(generation, [
      record('Task', row('c')),
      record('Task', row('c', { title: 'é' })),
    ]);
    // `c` counts as its last copy, 56: 86 + 56.
    expect(await sizes(storage)).toEqual({ storedBytes: 142, teamBytes: { [T]: 142 } });
  });

  it('replaces and deletes by the size of the stored row, and reports the loaded team at 0 when it has no rows', async () => {
    const { storage, generation } = await open();
    await storage.writeBootstrapRows(generation, [record('Task', row('a'))]);
    await storage.applyChanges(
      generation,
      [{ kind: 'upsert', model: 'Task', version: 11, row: row('a', { title: 'é' }) }],
      11,
    );
    expect(await sizes(storage)).toEqual({ storedBytes: 56, teamBytes: { [T]: 56 } });
    await storage.applyChanges(
      generation,
      [{ kind: 'delete', model: 'Task', version: 12, id: 'a' }],
      12,
    );
    expect(await sizes(storage)).toEqual({ storedBytes: 0, teamBytes: { [T]: 0 } });
  });

  it('keeps sizes untouched when a write names another generation', async () => {
    const { storage, generation } = await open();
    await storage.writeBootstrapRows(generation, [record('Task', row('a'))]);
    await expect(
      storage.applyChanges(
        'elsewhere',
        [{ kind: 'upsert', model: 'Task', version: 11, row: row('b') }],
        11,
      ),
    ).rejects.toBeInstanceOf(StorageFencedError);
    await expect(
      storage.writePartialRows('elsewhere', {
        shape: SHAPE,
        teams: [T],
        version: 11,
        through: 11,
        rows: [record('Task', row('b'))],
      }),
    ).rejects.toBeInstanceOf(StorageFencedError);
    await expect(
      storage.removeTeamRows('elsewhere', { shape: SHAPE, teams: [T], keep: [] }),
    ).rejects.toBeInstanceOf(StorageFencedError);
    expect(await sizes(storage)).toEqual({ storedBytes: 43, teamBytes: { [T]: 43 } });
    expect((await storage.readRows('Task', undefined, 10)).rows).toHaveLength(1);
  });

  it('leaves rows and sizes as they were when a row in the write cannot be measured', async () => {
    const { storage, generation } = await open();
    await storage.writeBootstrapRows(generation, [record('Task', row('a'))]);
    const cyclic = row('x');
    cyclic['self'] = cyclic;
    const unchanged = async () => {
      expect(await sizes(storage)).toEqual({ storedBytes: 43, teamBytes: { [T]: 43 } });
      const ids = (await storage.readRows('Task', undefined, 10)).rows.map((r) => r.row.id);
      expect(ids).toEqual(['a']);
    };
    await expect(
      storage.writeBootstrapRows(generation, [record('Task', row('b')), record('Task', cyclic)]),
    ).rejects.toThrow();
    await unchanged();
    await expect(
      storage.applyChanges(
        generation,
        [
          { kind: 'upsert', model: 'Task', version: 11, row: row('b') },
          { kind: 'upsert', model: 'Task', version: 11, row: cyclic },
        ],
        11,
      ),
    ).rejects.toThrow();
    await unchanged();
    await expect(
      storage.writePartialRows(generation, {
        shape: SHAPE,
        teams: [T],
        version: 12,
        through: 12,
        rows: [record('Task', row('b')), record('Task', cyclic)],
      }),
    ).rejects.toThrow();
    await unchanged();
  });
});

describe.each(BACKENDS)('$name storage, a failed write changes nothing else either', (backend) => {
  const SHAPE: IssueShape = { issue: 'Task', children: [], content: [] };
  const CONTENT = [{ model: 'Note', field: 'taskId', parent: 'Task' }];
  const task = (rowId: string): { id: string; [field: string]: unknown } => ({
    id: rowId,
    teamId: 't',
    groups: ['team:t'],
  });

  async function open() {
    const storage = await backend.open(uniqueName(), ['Task', 'Note'], CONTENT, SHAPE);
    const generation = await storage.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      groups: ['workspace'],
    });
    await storage.writeBootstrapRows(generation, [
      { model: 'Task', row: task('a'), archived: false },
    ]);
    await storage.finishBootstrap(generation);
    return { storage, generation };
  }

  it('leaves the hydrated set alone when a delta fails while measuring', async () => {
    const { storage, generation } = await open();
    const cyclic = task('x');
    cyclic['self'] = cyclic;
    await expect(
      storage.applyChanges(
        generation,
        [
          { kind: 'upsert', model: 'Task', version: 11, row: task('b') },
          { kind: 'upsert', model: 'Task', version: 11, row: cyclic },
        ],
        11,
        undefined,
        ['a'],
      ),
    ).rejects.toThrow();
    expect(await storage.readHydrated()).toEqual([]);
    expect((await storage.readRows('Task', undefined, 10)).rows.map((r) => r.row.id)).toEqual([
      'a',
    ]);
  });

  it('applies the marks of a delta to the content rows of the same delta', async () => {
    const { storage, generation } = await open();
    await storage.applyChanges(
      generation,
      [{ kind: 'upsert', model: 'Note', version: 11, row: { id: 'n', taskId: 'a' } }],
      11,
      undefined,
      ['a'],
    );
    expect(await storage.readHydrated()).toEqual(['a']);
    const read = await storage.readContent(generation, 'a');
    expect(read.records.map((record) => record.row.id)).toEqual(['n']);
  });
});
