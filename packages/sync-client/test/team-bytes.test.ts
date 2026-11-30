// PLAN-021 S10, SPEC-021 AC-18 (the measuring half): the replica keeps `teamBytes` and its stored
// size in `meta`, updated by the writes that change the rows, the same on every backend.
import { utf8Length } from '@surface/domain';
import { afterAll, describe, expect, it } from 'vitest';
import type { IssueShape, StoredChange, SyncStorage } from '../src/storage/types.js';
import { id } from './support/models.js';
import { BACKENDS, closePorts, uniqueName } from './support/storage.js';

const MODELS = ['Task', 'TaskPart', 'TaskNote', 'Other'];
const SHAPE: IssueShape = {
  issue: 'Task',
  children: [{ model: 'TaskPart', field: 'issueId' }],
  content: [{ model: 'TaskNote', field: 'issueId' }],
};
const CONTENT = [{ model: 'TaskNote', field: 'issueId', parent: 'Task' }];
const SQUAD_A = id(1);
const SQUAD_B = id(2);
const ME = id(9);
const HASH = 'a'.repeat(64);

const task = (n: number, team: string, fields: Record<string, unknown> = {}) => ({
  id: id(n),
  teamId: team,
  title: `Task ${n}`,
  groups: [`team:${team}`],
  ...fields,
});
const part = (n: number, issue: number, team: string) => ({
  id: id(n),
  issueId: id(issue),
  teamId: team,
  groups: [`team:${team}`],
  name: `part-${n}`,
});
const note = (n: number, issue: number) => ({ id: id(n), issueId: id(issue), body: `Note ${n}` });
const other = (n: number) => ({ id: id(n), name: `Other ${n}` });
/** What `issue-size.test.ts` counts: the compact JSON of the stored row, in UTF-8 bytes. */
const size = (row: object) => utf8Length(JSON.stringify(row));
const upsert = (model: string, version: number, row: { id: string }): StoredChange => ({
  kind: 'upsert',
  model,
  version,
  row,
});

afterAll(closePorts);

describe.each(BACKENDS)('$name storage, replica sizes', (backend) => {
  const open = (name: string) => backend.open(name, MODELS, CONTENT, SHAPE);

  /** Bootstrapped at 10 with squad A's group: two tasks, a part, a note and another model. */
  async function replica(name = uniqueName()) {
    const storage = await open(name);
    const generation = await storage.beginBootstrap({
      schemaHash: HASH,
      lastSyncId: 10,
      groups: ['workspace', `team:${SQUAD_A}`],
    });
    await storage.writeBootstrapRows(generation, [
      { model: 'Task', row: task(1, SQUAD_A), archived: false },
      { model: 'Task', row: task(2, SQUAD_A, { title: 'Überprüfung 🚀' }), archived: false },
      { model: 'TaskPart', row: part(11, 1, SQUAD_A), archived: false },
      { model: 'TaskNote', row: note(21, 1), archived: false },
      { model: 'Other', row: other(31), archived: false },
    ]);
    await storage.finishBootstrap(generation);
    return { storage, generation, name };
  }
  const bytes = async (storage: SyncStorage) => storage.readBytes();

  it('counts a stored row as its UTF-8 JSON, per team and in total, without content rows', async () => {
    const { storage } = await replica();
    const team = size(task(1, SQUAD_A)) + size(task(2, SQUAD_A, { title: 'Überprüfung 🚀' }));
    expect(await bytes(storage)).toEqual({
      storedBytes: team + size(part(11, 1, SQUAD_A)) + size(other(31)),
      teamBytes: { [SQUAD_A]: team + size(part(11, 1, SQUAD_A)) },
    });
  });

  it('starts a new bootstrap at zero', async () => {
    const { storage } = await replica();
    await storage.beginBootstrap({ schemaHash: HASH, lastSyncId: 30, groups: ['workspace'] });
    expect(await bytes(storage)).toEqual({ storedBytes: 0, teamBytes: {} });
  });

  it('replaces the size of a row a delta rewrites, and ignores a delta older than the row', async () => {
    const { storage, generation } = await replica();
    const before = (await bytes(storage))?.storedBytes ?? 0;
    const longer = task(1, SQUAD_A, { title: 'A much longer title than before' });
    await storage.applyChanges(generation, [upsert('Task', 11, longer)], 11);
    const grown = (await bytes(storage))?.storedBytes ?? 0;
    expect(grown - before).toBe(size(longer) - size(task(1, SQUAD_A)));
    await storage.applyChanges(generation, [upsert('Task', 5, task(1, SQUAD_A))], 12);
    expect((await bytes(storage))?.storedBytes).toBe(grown);
  });

  it('removes the size of a deleted row, and an entry that reaches zero', async () => {
    const { storage, generation } = await replica();
    await storage.applyChanges(
      generation,
      [
        { kind: 'delete', model: 'Task', version: 11, id: id(1) },
        { kind: 'delete', model: 'Task', version: 11, id: id(2) },
        { kind: 'delete', model: 'TaskPart', version: 11, id: id(11) },
      ],
      11,
    );
    expect(await bytes(storage)).toEqual({ storedBytes: size(other(31)), teamBytes: {} });
  });

  it('counts a row held only through a user group in the total, not in the team', async () => {
    const { storage, generation } = await replica();
    const mine = task(5, SQUAD_B, { groups: [`user:${ME}`] });
    await storage.applyChanges(generation, [upsert('Task', 11, mine)], 11);
    const now = await bytes(storage);
    expect(now?.teamBytes[SQUAD_B]).toBeUndefined();
    expect(now?.storedBytes).toBe(
      size(task(1, SQUAD_A)) +
        size(task(2, SQUAD_A, { title: 'Überprüfung 🚀' })) +
        size(part(11, 1, SQUAD_A)) +
        size(other(31)) +
        size(mine),
    );
  });

  it('keeps the sizes through a partial write, its sweep and the removal of the team', async () => {
    const { storage, generation } = await replica();
    const answer = [
      { model: 'Task', row: task(41, SQUAD_B), archived: false },
      {
        model: 'Task',
        row: task(42, SQUAD_B, { groups: [`team:${SQUAD_B}`, `user:${ME}`] }),
        archived: false,
      },
      { model: 'TaskPart', row: part(51, 41, SQUAD_B), archived: false },
    ];
    await storage.writePartialRows(generation, {
      shape: SHAPE,
      teams: [SQUAD_B],
      version: 20,
      through: 20,
      rows: answer,
    });
    const loaded =
      size(answer[0]?.row ?? {}) + size(answer[1]?.row ?? {}) + size(answer[2]?.row ?? {});
    expect((await bytes(storage))?.teamBytes[SQUAD_B]).toBe(loaded);
    // A later answer without task 42 and the part sweeps them.
    await storage.writePartialRows(generation, {
      shape: SHAPE,
      teams: [SQUAD_B],
      version: 30,
      through: 30,
      rows: [{ model: 'Task', row: task(41, SQUAD_B, { title: 'Again' }), archived: false }],
    });
    expect((await bytes(storage))?.teamBytes[SQUAD_B]).toBe(
      size(task(41, SQUAD_B, { title: 'Again' })),
    );
    const total = (await bytes(storage))?.storedBytes ?? 0;
    await storage.removeTeamRows(generation, { shape: SHAPE, teams: [SQUAD_B], keep: [] });
    const after = await bytes(storage);
    expect(after?.teamBytes[SQUAD_B]).toBeUndefined();
    expect(after?.storedBytes).toBe(total - size(task(41, SQUAD_B, { title: 'Again' })));
  });

  it('keeps the bytes of an issue that stays after an unsubscribe because a user group holds it', async () => {
    const { storage, generation } = await replica();
    const kept = task(42, SQUAD_B, { groups: [`team:${SQUAD_B}`, `user:${ME}`] });
    const gone = task(43, SQUAD_B);
    await storage.writePartialRows(generation, {
      shape: SHAPE,
      teams: [SQUAD_B],
      version: 20,
      through: 20,
      rows: [
        { model: 'Task', row: kept, archived: false },
        { model: 'Task', row: gone, archived: false },
      ],
    });
    await storage.removeTeamRows(generation, {
      shape: SHAPE,
      teams: [SQUAD_B],
      keep: [`user:${ME}`],
    });
    // The kept row still lists the team group, so it stays in the team's entry: the figures
    // equal a recount of what is stored, which is what the rebuild would give.
    expect((await bytes(storage))?.teamBytes[SQUAD_B]).toBe(size(kept));
  });

  it('does not count content rows: a content answer and its eviction leave the sizes alone', async () => {
    const { storage, generation } = await replica();
    const before = await bytes(storage);
    await storage.writeContent(generation, {
      parents: [id(1)],
      rows: [{ model: 'TaskNote', row: note(22, 1), archived: false }],
      version: 12,
      openedAt: 1,
      replay: [],
    });
    await storage.evictContent(generation, [{ parent: id(1), openedAt: 1 }]);
    expect(await bytes(storage)).toEqual(before);
  });

  it('reads the sizes back after a reload', async () => {
    const { storage, name } = await replica();
    const written = await bytes(storage);
    await storage.close();
    const again = await open(name);
    expect(await bytes(again)).toEqual(written);
  });

  it('reports no sizes for a replica that was never bootstrapped', async () => {
    const storage = await open(uniqueName());
    expect(await bytes(storage)).toBeUndefined();
  });
});

describe('every backend reports the same sizes for the same writes', () => {
  it('agrees after a bootstrap, deltas, a partial write and a removal', async () => {
    const results = [];
    for (const backend of BACKENDS) {
      const storage = await backend.open(uniqueName(), MODELS, CONTENT, SHAPE);
      const generation = await storage.beginBootstrap({
        schemaHash: HASH,
        lastSyncId: 10,
        groups: ['workspace', `team:${SQUAD_A}`],
      });
      await storage.writeBootstrapRows(generation, [
        { model: 'Task', row: task(1, SQUAD_A), archived: false },
        { model: 'TaskPart', row: part(11, 1, SQUAD_A), archived: false },
        { model: 'Other', row: other(31), archived: false },
      ]);
      await storage.finishBootstrap(generation);
      await storage.applyChanges(
        generation,
        [upsert('Task', 11, task(1, SQUAD_A, { title: 'Ünïcödé' }))],
        11,
      );
      await storage.writePartialRows(generation, {
        shape: SHAPE,
        teams: [SQUAD_B],
        version: 20,
        through: 20,
        rows: [{ model: 'Task', row: task(41, SQUAD_B), archived: false }],
      });
      await storage.removeTeamRows(generation, { shape: SHAPE, teams: [SQUAD_B], keep: [] });
      results.push({ backend: backend.name, bytes: await storage.readBytes() });
    }
    const [first, ...rest] = results;
    for (const result of rest) expect(result.bytes).toEqual(first?.bytes);
    expect(first?.bytes?.storedBytes).toBeGreaterThan(0);
  });
});
