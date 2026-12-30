// PLAN-023 S12, AC-9, AC-10, AC-36: the index follows the replica, a row that leaves the replica
// leaves the index before the next question, and a worker that fails is noticed. The pool is the
// real one, the worker in-process.
import { recentsOf, entityOf } from '../src/command-menu/entity.js';
import { menuRows } from '../src/command-menu/search-rows.js';
import { Issue, PRODUCTION_MODELS } from '@surface/domain/model';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
// The package exports no writable pool: a test needs one to take rows away.
import { ObjectPool } from '../../../packages/sync-client/src/pool.js';
import { createSearchHandler } from '../src/search/handler.js';
import { SearchService } from '../src/search/service.js';
import type { FromWorker, SearchOptions, ToWorker } from '../src/search/types.js';
import { createSearchWorker, type SearchWorker } from '../src/search/worker-factory.js';

const at = '2026-12-01T00:00:00.000Z';
const team = { id: 't', key: 'SEC', name: 'Secret', color: 'teal' };
const status = { id: 's', category: 'started', color: 'blue', teamId: 't' };
const row = (id: string, number: number, title: string) => ({
  id,
  teamId: 't',
  statusId: 's',
  number,
  title,
  priority: 0,
  assigneeId: null,
  deletedAt: null,
  archivedAt: null,
  updatedAt: at,
  createdAt: at,
});
const options: SearchOptions = { limits: { issue: 5000, team: 5, label: 5 } };

function inProcess() {
  let answer: (message: FromWorker) => void = () => undefined;
  let failed: () => void = () => undefined;
  const handle = createSearchHandler((message) => {
    answer(message);
  });
  const worker = {
    terminated: false,
    hung: false,
    sent: [] as ToWorker[],
    post(message: ToWorker) {
      this.sent.push(message);
      if (!this.hung) handle(message);
    },
    listen(listener: (message: FromWorker) => void, onFail: () => void) {
      answer = listener;
      failed = onFail;
    },
    fail: () => {
      failed();
    },
    terminate() {
      this.terminated = true;
    },
  };
  return worker satisfies SearchWorker;
}

function setup(make?: () => SearchWorker, now?: () => number) {
  const pool = new ObjectPool(PRODUCTION_MODELS);
  const upsert = (model: string, data: { id: string } & Record<string, unknown>) => {
    pool.applyBase([{ kind: 'upsert', model, row: data }]);
  };
  upsert('Team', team);
  upsert('WorkflowStatus', status);
  upsert('Issue', row('a', 1, 'Rotate the keys'));
  const later: (() => void)[] = [];
  const workers: ReturnType<typeof inProcess>[] = [];
  const factory =
    make ??
    (() => {
      const worker = inProcess();
      workers.push(worker);
      return worker;
    });
  const service = new SearchService(pool, factory, {
    later: (run) => later.push(run),
    ...(now ? { now } : {}),
  });
  const build = () => {
    for (let run = later.shift(); run; run = later.shift()) run();
  };
  const found = async (query: string) =>
    (await service.query(query, options)).matches.issue.map((m) => m.id).sort();
  return { pool, service, workers, later, build, found, upsert };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the search service', () => {
  it('builds from the replica and then follows changes', async () => {
    const { service, build, found, upsert } = setup();
    expect(service.incomplete).toBe(true);
    build();
    expect(service.incomplete).toBe(false);
    expect(await found('keys')).toEqual(['a']);
    upsert('Issue', row('b', 2, 'Audit keys'));
    expect(await found('keys')).toEqual(['a', 'b']);
    expect(await found('sec-2')).toEqual(['b']);
  });

  it('drops issues whose team left the replica, before their own rows do', async () => {
    const { pool, build, found } = setup();
    build();
    pool.applyBase([{ kind: 'delete', model: 'Team', id: 't' }]);
    expect(await found('keys')).toEqual([]);
  });

  it('leaves nothing of a purged private team: index, open results, recents, quick results', async () => {
    const { pool, service, build, found, upsert } = setup();
    upsert('Label', {
      id: 'l',
      teamId: 't',
      name: 'keys',
      parentId: null,
      isGroup: false,
    });
    upsert('Recent', {
      id: 'r',
      userId: 'me',
      target: 'issue',
      issueId: 'a',
      openedAt: at,
    });
    build();
    const context = { pool, labelTeamKey: undefined };
    const shown = async (query: string) => {
      const result = await service.query(query, options);
      return menuRows({
        commands: [],
        offered: () => undefined,
        query,
        mode: null,
        entities: context,
        userId: 'me',
        result,
        building: false,
      }).filter((r) => r.kind === 'entity');
    };
    expect(recentsOf(context, 'me').items).toHaveLength(1);
    expect(await shown('keys')).toHaveLength(2);
    const open = await service.query('keys', options);
    // What leaving a private team does: its rows go, in one batch.
    pool.applyBase(
      (['Issue a', 'Label l', 'WorkflowStatus s', 'Team t'] as const).map((key) => {
        const [model = '', id = ''] = key.split(' ');
        return { kind: 'delete' as const, model, id };
      }),
    );
    // Results already on screen, before the index is asked again.
    expect(open.matches.issue.map((m) => entityOf(context, 'issue', m.id))).toEqual([undefined]);
    expect(open.matches.label.map((m) => entityOf(context, 'label', m.id))).toEqual([undefined]);
    expect(recentsOf(context, 'me').items).toEqual([]);
    expect(await shown('')).toEqual([]);
    const after = await service.query('keys', options);
    expect([after.matches.issue, after.matches.label, after.matches.team]).toEqual([[], [], []]);
    expect(await found('sec-1')).toEqual([]);
  });

  it('never sends a row removed while the first build is running', async () => {
    const { pool, build, found } = setup();
    pool.applyBase([{ kind: 'delete', model: 'Issue', id: 'a' }]);
    build();
    expect(await found('keys')).toEqual([]);
  });

  it('takes an identifier from the team as it is now, and ignores a change that shows nowhere', async () => {
    const { pool, build, found, upsert } = setup();
    build();
    const read = vi.spyOn(pool, 'get');
    upsert('Team', { ...team, name: 'Renamed' });
    await found('keys');
    expect(
      read.mock.calls.filter(([model]) => model === 'Issue' || (model as unknown) === Issue),
    ).toHaveLength(0);
    upsert('Team', { ...team, key: 'OPS' });
    build();
    expect(await found('ops-1')).toEqual(['a']);
    expect(await found('sec-1')).toEqual([]);
  });

  it('works through a large load in slices, says so meanwhile, and removes at once', async () => {
    let time = 0;
    const { pool, service, build, found, later } = setup(undefined, () => (time += 1));
    build();
    pool.applyBase(
      Array.from({ length: 40 }, (_, i) => ({
        kind: 'upsert' as const,
        model: 'Issue',
        row: row(`n${String(i)}`, i + 2, 'keys'),
      })),
    );
    expect((await found('keys')).length).toBeLessThan(41);
    expect(service.incomplete).toBe(true);
    expect(later.length).toBeGreaterThan(0);
    pool.applyBase([{ kind: 'delete', model: 'Issue', id: 'a' }]);
    expect(await found('rotate')).toEqual([]);
    build();
    expect(service.incomplete).toBe(false);
    expect(await found('keys')).toHaveLength(40);
  });

  it('holds exactly the replica’s issues after any sequence of changes', async () => {
    const step = fc.record({
      id: fc.constantFrom('a', 'b', 'c', 'd'),
      kind: fc.constantFrom('upsert', 'delete', 'softDelete'),
      ask: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
        const { pool, service, build, found, upsert } = setup();
        build();
        const held = new Set(['a']);
        for (const { id, kind, ask } of steps) {
          if (kind === 'delete') {
            pool.applyBase([{ kind: 'delete', model: 'Issue', id }]);
            held.delete(id);
          } else {
            const deletedAt = kind === 'softDelete' ? at : null;
            upsert('Issue', { ...row(id, 1, 'keys'), deletedAt });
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
    const { service, workers, build, found } = setup();
    build();
    service.dispose();
    expect(workers[0]?.terminated).toBe(true);
    expect(await found('keys')).toEqual([]);
  });
});

describe('a worker that fails', () => {
  it('settles what was asked, starts once more with everything, then gives up', async () => {
    const { service, workers, build, found } = setup();
    build();
    const first = workers[0]!;
    first.hung = true;
    const waiting = found('keys');
    first.fail();
    expect(await waiting).toEqual([]);
    expect(first.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    build();
    expect(await found('keys')).toEqual(['a']);
    workers[1]!.fail();
    expect(workers).toHaveLength(2);
    expect(service.unavailable).toBe(true);
    expect(service.incomplete).toBe(false);
    expect(await found('keys')).toEqual([]);
  });

  it('is unavailable when no worker can be made', async () => {
    const { service, found } = setup(() => {
      throw new Error('blocked');
    });
    expect(service.unavailable).toBe(true);
    expect(await found('keys')).toEqual([]);
  });

  it('counts a post that throws as a failure', async () => {
    let made = 0;
    const { service, build, found } = setup(() => {
      made += 1;
      const worker = inProcess();
      worker.post = () => {
        throw new Error('gone');
      };
      return worker;
    });
    build();
    expect(await found('keys')).toEqual([]);
    expect(made).toBe(2);
    expect(service.unavailable).toBe(true);
  });

  it('is started from a same-origin module URL, and its errors are heard', () => {
    const made = vi.fn();
    class FakeWorker {
      static last: FakeWorker;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      onmessage: unknown = null;
      constructor(url: URL, init: unknown) {
        made(url, init);
        FakeWorker.last = this;
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    const onFail = vi.fn();
    createSearchWorker()?.listen(() => undefined, onFail);
    FakeWorker.last.onerror?.();
    FakeWorker.last.onmessageerror?.();
    expect(onFail).toHaveBeenCalledTimes(2);
    const [url, init] = made.mock.calls[0] as [URL, unknown];
    expect(url.protocol).not.toMatch(/blob|data/);
    expect(url.pathname).toMatch(/search\.worker\.ts$/);
    expect(init).toEqual({ type: 'module' });
  });
});
