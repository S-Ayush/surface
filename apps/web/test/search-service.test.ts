// PLAN-023 S12, AC-9, AC-10, AC-36: the index follows the replica, and a row that leaves the
// replica leaves the index before the next question. The pool is a fake, the worker in-process.
import type { ReadonlyPool, RowListener } from '@surface/sync-client';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSearchHandler } from '../src/search/handler.js';
import { SearchService } from '../src/search/service.js';
import type { FromWorker, SearchOptions } from '../src/search/types.js';
import { createSearchWorker, type SearchWorker } from '../src/search/worker-factory.js';

const at = '2026-12-01T00:00:00.000Z';
const team = { id: 't', key: 'SEC', name: 'Secret' };
const status = { id: 's', category: 'started', teamId: 't' };
const row = (id: string, number: number, title: string) => ({
  id,
  teamId: 't',
  statusId: 's',
  number,
  title,
  deletedAt: null,
  archivedAt: null,
  updatedAt: at,
  createdAt: at,
});
const options: SearchOptions = { limits: { issue: 500, team: 5 } };

function inProcess(): SearchWorker & { terminated: boolean } {
  let answer: (message: FromWorker) => void = () => undefined;
  const handle = createSearchHandler((message) => {
    answer(message);
  });
  return {
    terminated: false,
    post: handle,
    listen(listener) {
      answer = listener;
    },
    terminate() {
      this.terminated = true;
    },
  };
}

type Data = Record<string, unknown> & { id: string };
type Change =
  { kind: 'upsert'; model: string; row: Data } | { kind: 'delete'; model: string; id: string };

/** What the service reads of the pool; every write reports its row, as the real one does. */
function fakePool() {
  const tables = new Map<string, Map<string, Data>>();
  const listeners = new Set<RowListener>();
  const table = (model: string | { name: string }) => {
    const name = typeof model === 'string' ? model : model.name;
    let rows = tables.get(name);
    if (rows === undefined) tables.set(name, (rows = new Map<string, Data>()));
    return rows;
  };
  const reads = {
    models: ['Issue', 'Team', 'User', 'WorkflowStatus'].map((name) => ({ name })),
    all: (model: string) => [...table(model).values()],
    get: (model: string, id: string) => table(model).get(id),
    findBy: () => [],
    onRowChange: (listener: RowListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return Object.assign(reads as unknown as ReadonlyPool, {
    applyBase(changes: readonly Change[]) {
      for (const change of changes) {
        const id = change.kind === 'delete' ? change.id : change.row.id;
        if (change.kind === 'delete') table(change.model).delete(id);
        else table(change.model).set(id, { $archived: false, ...change.row });
        for (const listener of listeners) listener(change.model, id);
      }
    },
  });
}

function setup() {
  const pool = fakePool();
  pool.applyBase([
    { kind: 'upsert', model: 'Team', row: team },
    { kind: 'upsert', model: 'WorkflowStatus', row: status },
    { kind: 'upsert', model: 'Issue', row: row('a', 1, 'Rotate the keys') },
  ]);
  const later: (() => void)[] = [];
  const worker = inProcess();
  const service = new SearchService(pool, worker, { later: (run) => later.push(run) });
  const build = () => {
    for (let run = later.shift(); run; run = later.shift()) run();
  };
  const found = async (query: string) =>
    (await service.query(query, options)).matches.issue.map((m) => m.id).sort();
  return { pool, service, worker, build, found };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the search service', () => {
  it('builds from the replica and then follows changes', async () => {
    const { pool, service, build, found } = setup();
    expect(service.building).toBe(true);
    build();
    expect(service.building).toBe(false);
    expect(await found('keys')).toEqual(['a']);
    pool.applyBase([{ kind: 'upsert', model: 'Issue', row: row('b', 2, 'Audit keys') }]);
    expect(await found('keys')).toEqual(['a', 'b']);
    expect(await found('sec-2')).toEqual(['b']);
  });

  it('drops a purged team’s rows before the next question', async () => {
    const { pool, build, found } = setup();
    build();
    pool.applyBase([
      { kind: 'delete', model: 'Issue', id: 'a' },
      { kind: 'delete', model: 'Team', id: 't' },
    ]);
    expect(await found('keys')).toEqual([]);
  });

  it('never sends a row removed while the first build is running', async () => {
    const { pool, build, found } = setup();
    pool.applyBase([{ kind: 'delete', model: 'Issue', id: 'a' }]);
    build();
    expect(await found('keys')).toEqual([]);
  });

  it('takes an identifier from the team as it is now', async () => {
    const { pool, build, found } = setup();
    build();
    pool.applyBase([{ kind: 'upsert', model: 'Team', row: { ...team, key: 'OPS' } }]);
    expect(await found('ops-1')).toEqual(['a']);
    expect(await found('sec-1')).toEqual([]);
  });

  it('holds exactly the replica’s issues after any sequence of changes', async () => {
    const step = fc.record({
      id: fc.constantFrom('a', 'b', 'c', 'd'),
      kind: fc.constantFrom('upsert', 'delete', 'softDelete'),
      ask: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
        const { pool, service, build, found } = setup();
        build();
        const held = new Set(['a']);
        for (const { id, kind, ask } of steps) {
          if (kind === 'delete') {
            pool.applyBase([{ kind: 'delete', model: 'Issue', id }]);
            held.delete(id);
          } else {
            const deletedAt = kind === 'softDelete' ? at : null;
            pool.applyBase([
              { kind: 'upsert', model: 'Issue', row: { ...row(id, 1, 'keys'), deletedAt } },
            ]);
            if (deletedAt === null) held.add(id);
            else held.delete(id);
          }
          if (ask) expect(await found('keys')).toEqual([...held].sort());
        }
        expect(await found('keys')).toEqual([...held].sort());
        service.dispose();
      }),
      { numRuns: 50, seed: 23 },
    );
  });

  it('ends the worker and answers nothing once disposed', async () => {
    const { service, worker, build, found } = setup();
    build();
    service.dispose();
    expect(worker.terminated).toBe(true);
    expect(await found('keys')).toEqual([]);
  });

  it('starts the worker from a same-origin module URL', () => {
    const made = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        constructor(url: URL, init: unknown) {
          made(url, init);
        }
      },
    );
    createSearchWorker();
    const [url, init] = made.mock.calls[0] as [URL, unknown];
    expect(url.protocol).not.toMatch(/blob|data/);
    expect(url.pathname).toMatch(/search\.worker\.ts$/);
    expect(init).toEqual({ type: 'module' });
  });
});
