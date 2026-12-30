// SPEC-030 AC-1: what a new sub-issue takes from its parent, and `null` meaning "don't inherit".
// The real handlers and planning run over a fake transaction; the issue write itself is stubbed.
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import bulkCreate from '../src/handlers/issues/bulk-create.js';
import create from '../src/handlers/issues/create.js';
import * as core from '../src/handlers/issues/core.js';
import * as planning from '../src/handlers/issues/planning.js';
import type * as Planning from '../src/handlers/issues/planning.js';

vi.mock('../src/handlers/issues/core.js', async (original) => ({
  ...(await original()),
  createIssue: vi.fn((_ctx, input: { id: string }) => Promise.resolve({ id: input.id })),
}));
vi.mock('../src/handlers/issues/access.js', () => ({
  issueWriteContext: () => ({}),
  issueOutput: (_ctx: unknown, row: { id: string }) =>
    Promise.resolve({ id: row.id, identifier: 'ENG-2' }),
}));
vi.mock('../src/handlers/issues/planning.js', async (original) => {
  const real = await original<typeof Planning>();
  return { ...real, planIssueWrite: vi.fn(real.planIssueWrite), applyIssuePlan: vi.fn() };
});

const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const PARENT = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const CYCLE = '0192f0c1-7e5a-7b3c-9d4e-0000000000c9';
const PROJECT = '0192f0c1-7e5a-7b3c-9d4e-0000000000d9';

/** Every query answers with the next queued rows. */
function context(refs: Record<string, unknown>): HandlerContext {
  const parent = {
    id: PARENT,
    teamId: TEAM,
    deletedAt: null,
    cycleId: CYCLE,
    projectId: PROJECT,
    priority: 1,
    private: false,
  };
  const at = new Date('2026-12-01T00:00:00Z');
  const tables = new Map<string, unknown[]>([
    ['parent', [parent]],
    ['team', [{ id: TEAM, cyclesEnabled: true, defaultStatusId: 's1' }]],
    ['cycle', [{ id: CYCLE, number: 1, state: 'active', startsAt: at, endsAt: at }]],
    ['status', [{ category: 'unstarted' }]],
  ]);
  const select = (fields?: Record<string, unknown>) => {
    let joined = false;
    let locked = false;
    const rows = () => {
      if (joined) return tables.get('parent');
      if (locked) return tables.get('cycle');
      if (fields === undefined) return tables.get('team');
      if ('category' in fields) return tables.get('status');
      return [];
    };
    const chain: Record<string, unknown> = {
      then: (done: (value: unknown) => unknown) => done(rows()),
    };
    for (const step of ['from', 'where', 'orderBy', 'limit']) chain[step] = () => chain;
    chain['innerJoin'] = () => ((joined = true), chain);
    chain['for'] = () => ((locked = true), chain);
    return chain;
  };
  return {
    actor: { kind: 'user', userId: 'u1' },
    refs,
    tx: {
      select,
      execute: () => Promise.resolve({ rows: [{ id: PARENT }] }),
    },
  } as unknown as HandlerContext;
}

const refs = { team: { id: TEAM }, parent: { id: PARENT } };
type Run = (ctx: HandlerContext, input: unknown) => Promise<unknown>;

async function run(handler: typeof create | typeof bulkCreate, extra: Record<string, unknown>) {
  vi.mocked(core.createIssue).mockClear();
  vi.mocked(planning.planIssueWrite).mockClear();
  const input = handler.op.input.parse({ team: 'ENG', parent: PARENT, ...extra });
  // `joinProject` needs tables this fake doesn't hold: a plan that asks for it fails.
  await (handler.run as Run)(context(refs), input).catch((error: unknown) => {
    if (vi.mocked(core.createIssue).mock.calls.length === 0) throw error;
  });
  const plan = (await vi.mocked(planning.planIssueWrite).mock.results[0]?.value) as Awaited<
    ReturnType<typeof Planning.planIssueWrite>
  >;
  return { created: vi.mocked(core.createIssue).mock.calls[0]?.[1], plan };
}

const none = { cycle: null, project: null };

describe.each([
  ['issue.create', create, { title: 'Child' }],
  ['issue.bulkCreate', bulkCreate, { titles: ['Child'] }],
] as const)('%s under a parent', (_name, handler, base) => {
  it('takes the parent priority when none is given', async () => {
    expect((await run(handler, { ...base, ...none })).created?.priority).toBe(1);
  });

  it('inherits neither cycle nor project when they are null', async () => {
    const { plan } = await run(handler, { ...base, ...none });
    expect(plan.input.cycleId ?? null).toBeNull();
    expect(plan.input.projectId ?? null).toBeNull();
  });
});

it('keeps a given priority, also 0', async () => {
  const { created } = await run(create, { title: 'Child', priority: 0, ...none });
  expect(created?.priority).toBe(0);
});
