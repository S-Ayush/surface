// SPEC-042 §4.2, §4.5, §5: the paths into and around Triage, run through their real handlers and
// rules. Creation and the automations run over the in-memory workspace; turning triage off runs
// over a scripted database, so its queue query's filter is not proven here (integration).
import { getTableName, type Table } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { autoArchiveIssue, autoCloseIssue } from '../src/handlers/issues/auto-core.js';
import bulkCreate from '../src/handlers/issues/bulk-create.js';
import create from '../src/handlers/issues/create.js';
import updateTriage from '../src/handlers/teams/update-triage.js';
import { memoryAuto, seedIssue } from './support/memory-auto.js';
import { ADA_ACTOR, memoryIssues, type MemoryIssues } from './support/memory-issues.js';

const workspace = vi.hoisted((): { current?: unknown } => ({}));

vi.mock('../src/handlers/issues/access.js', () => ({
  descriptionInput: vi.fn(),
  issueWriteContext: () => (workspace.current as MemoryIssues).ctx,
  issueOutput: (_ctx: unknown, row: { id: string }) =>
    Promise.resolve({ id: row.id, identifier: 'ENG-2' }),
}));
vi.mock('../src/handlers/issues/planning.js', async (original) => ({
  ...(await original()),
  applyIssuePlan: (_ctx: unknown, _plan: unknown, row: unknown) => Promise.resolve(row),
}));

type Run = (ctx: HandlerContext, input: unknown) => Promise<unknown>;
const PARENT = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const PARENT_CYCLE = '0192f0c1-7e5a-7b3c-9d4e-0000000000c9';

/** The reads planning makes for a new sub-issue of a parent in the same team. */
function planningContext(m: MemoryIssues, memberOf: readonly string[]): HandlerContext {
  const team = { ...m.eng, cyclesEnabled: true };
  const parent = {
    id: PARENT,
    teamId: team.id,
    deletedAt: null,
    cycleId: PARENT_CYCLE,
    projectId: null,
    priority: 1,
    private: false,
  };
  const at = new Date('2026-12-01T00:00:00Z');
  const cycle = { id: PARENT_CYCLE, number: 1, state: 'active', startsAt: at, endsAt: at };
  const select = (fields?: Record<string, unknown>) => {
    let joined = false;
    let locked = false;
    const rows = () => {
      if (joined) return [parent];
      if (locked) return [cycle];
      if (fields === undefined) return [team];
      return 'category' in fields ? [{ category: 'backlog' }] : [];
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
    actor: { ...ADA_ACTOR, memberOf },
    refs: { team: { id: team.id }, parent: { id: PARENT } },
    tx: { select, execute: () => Promise.resolve({ rows: [{ id: PARENT }] }) },
  } as unknown as HandlerContext;
}

describe.each([
  ['issue.create', create, { title: 'Child' }],
  ['issue.bulkCreate', bulkCreate, { titles: ['Child', 'Second'] }],
] as const)('%s of a sub-issue in a triage team', (_name, handler, base) => {
  async function run(isMember: boolean) {
    const m = memoryIssues();
    m.setEstimates(m.eng, { triageEnabled: true });
    const memberOf = isMember ? [m.eng.id] : [];
    m.as({ ...ADA_ACTOR, memberOf });
    workspace.current = m;
    const input = handler.op.input.parse({ team: 'ENG', parent: PARENT, ...base });
    await (handler.run as Run)(planningContext(m, memberOf), input);
    return { m, rows: [...m.issues.values()] };
  }

  it("files a non-member's in Triage, without the parent's cycle", async () => {
    const { m, rows } = await run(false);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.statusId).toBe(m.status(m.eng, 'Triage').id);
      expect(row.cycleId).toBeNull();
      expect(row.priority).toBe(1);
    }
  });

  it("creates a member's in the default status", async () => {
    const { m, rows } = await run(true);
    for (const row of rows) expect(row.statusId).toBe(m.eng.defaultStatusId);
  });
});

describe('the automations and a Triage issue', () => {
  const LATER = new Date('2029-01-01T00:00:00.000Z');

  async function seeded(status: string) {
    const m = memoryIssues();
    const issue = await seedIssue(m);
    m.issues.set(issue.id, { ...issue, statusId: m.status(m.eng, status).id });
    const { ctx } = memoryAuto(m, { now: LATER });
    return { m, ctx, target: { issueId: issue.id, teamId: m.eng.id } };
  }

  it('auto-close leaves it, however old, and closes a Backlog issue of the same age', async () => {
    const queued = await seeded('Triage');
    await expect(autoCloseIssue(queued.ctx, queued.target)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(queued.m.writes).toEqual([]);
    const backlog = await seeded('Backlog');
    await autoCloseIssue(backlog.ctx, backlog.target);
    expect(backlog.m.writes.length).toBeGreaterThan(0);
  });

  it('auto-archive leaves it, however old, and archives a Done issue of the same age', async () => {
    const queued = await seeded('Triage');
    await expect(autoArchiveIssue(queued.ctx, queued.target)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(queued.m.writes).toEqual([]);
    const done = await seeded('Done');
    const stored = done.m.issues.get(done.target.issueId);
    if (stored === undefined) throw new Error('not seeded');
    const completedAt = new Date('2026-01-01T00:00:00.000Z');
    done.m.issues.set(stored.id, { ...stored, completedAt });
    await autoArchiveIssue(done.ctx, done.target);
    expect(done.m.writes.map((w) => w.action)).toContain('archive');
  });
});

describe('turning triage off and on', () => {
  const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
  const QUEUED = ['i1', 'i2'];

  async function run(before: boolean, enabled: boolean) {
    const tables: Record<string, unknown[]> = {
      teams: [{ id: TEAM, triageEnabled: before, defaultStatusId: 's-backlog' }],
      team_memberships: [],
      issues: QUEUED.map((id) => ({ id })),
    };
    const chain = (rows: unknown[]): unknown =>
      new Proxy(Promise.resolve(rows), {
        get: (promise, key) => {
          if (key === 'then') return promise.then.bind(promise);
          if (key === 'from') return (table: Table) => chain(tables[getTableName(table)] ?? []);
          return () => chain(rows);
        },
      });
    const repo = { update: vi.fn(), updateWhere: vi.fn() };
    const emit = vi.fn();
    const now = new Date('2026-12-30T10:00:00.000Z');
    const ctx = {
      tx: { select: () => chain([]), execute: () => Promise.resolve() },
      repo,
      emit,
      refs: { team: { id: TEAM } },
      now: () => now,
    } as unknown as HandlerContext;
    const input = updateTriage.op.input.parse({ team: 'ENG', enabled });
    const output = await (updateTriage.run as Run)(ctx, input);
    return { output, repo, emit, now };
  }

  it('moves every queued issue to the default status, with no history or issue event', async () => {
    const { output, repo, emit, now } = await run(true, false);
    expect(repo.updateWhere).toHaveBeenCalledExactlyOnceWith(
      'Issue',
      QUEUED,
      {
        statusId: 's-backlog',
        triagedAt: now,
        snoozedUntil: null,
        completedAt: null,
        canceledAt: null,
      },
      { touchUpdatedAt: false },
    );
    expect(repo.update).toHaveBeenCalledExactlyOnceWith('Team', TEAM, { triageEnabled: false });
    expect(emit.mock.calls.map(([e]) => (e as { type: string }).type)).toEqual(['team.updated']);
    expect(output).toMatchObject({ triageEnabled: false, moved: 2 });
  });

  it('moves nothing when it is turned on', async () => {
    const { output, repo } = await run(false, true);
    expect(repo.updateWhere).not.toHaveBeenCalled();
    expect(output).toMatchObject({ triageEnabled: true, moved: 0 });
  });
});
