// SPEC-042 §5, AC-3: the writers besides create and update leave a Triage issue where it is unless
// its team asks. A scripted database answers each query by the table it reads.
import { getTableName, type Table } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import automate from '../src/handlers/issues/automate.js';
import { MOVE_HANDLERS } from '../src/handlers/issues/move-team.js';
import { RELATION_HANDLERS } from '../src/handlers/relations/index.js';
import * as history from '../src/issues/history.js';
import * as lifecycle from '../src/issues/lifecycle.js';

vi.mock('../src/issues/lifecycle.js', () => ({ lockIssueForWrite: vi.fn() }));
vi.mock('../src/issues/numbering.js', () => ({
  nextIssueNumber: () => Promise.resolve(7),
  firstSortKey: () => Promise.resolve('a0'),
}));
vi.mock('../src/issues/planning-history.js', () => ({ writePlanningHistory: vi.fn() }));
vi.mock('../src/issues/history.js', () => ({
  historyWriteContext: () => ({}),
  writeUpdatedHistory: vi.fn(),
}));
vi.mock('../src/issues/relations.js', () => ({ refreshSourceOpen: vi.fn() }));

const ENG = '01930000-0000-7000-8000-00000000000e';
const OPS = '01930000-0000-7000-8000-00000000000f';
const SOURCE = '01930000-0000-7000-8000-000000000001';
const TARGET = '01930000-0000-7000-8000-000000000002';

const issueRow = {
  id: SOURCE,
  teamId: ENG,
  statusId: 's-triage',
  labelIds: [],
  estimate: null,
  number: null,
  assigneeId: null,
  projectId: null,
  cycleId: null,
  triagedAt: null,
  snoozedUntil: null,
  startedAt: null,
  completedAt: null,
  canceledAt: null,
  creatorId: 'u2',
  parentId: null,
  archivedAt: null,
  deletedAt: null,
};
const team = (id: string, key: string) => ({
  id,
  key,
  private: false,
  triageEnabled: true,
  defaultStatusId: `s-back-${key}`,
  estimateScale: 'off',
  estimateExtended: false,
  estimateAllowZero: false,
});
const status = (id: string, teamId: string, category: string) => ({
  id,
  teamId,
  name: category,
  category,
  position: 'a0',
});
const TABLES: Record<string, unknown[]> = {
  issues: [issueRow],
  teams: [team(ENG, 'ENG'), team(OPS, 'OPS')],
  workflow_statuses: [
    status('s-triage', ENG, 'triage'),
    status('s-back-OPS', OPS, 'backlog'),
    status('s-triage-OPS', OPS, 'triage'),
  ],
};

/** Rows, or rows picked by the selected fields. */
type Tables = Record<string, unknown[] | ((fields: object) => unknown[])>;

/** `select().from(table)…` resolves to that table's rows, whatever the rest of the chain. */
function scripted(tables: Tables) {
  const chain = (rows: unknown[], fields: object): unknown =>
    new Proxy(Promise.resolve(rows), {
      get: (promise, key) => {
        if (key === 'then') return promise.then.bind(promise);
        if (key === 'from')
          return (table: Table) => {
            const found = tables[getTableName(table)] ?? [];
            return chain(typeof found === 'function' ? found(fields) : found, fields);
          };
        return () => chain(rows, fields);
      },
    });
  return { select: (fields: object = {}) => chain([], fields), execute: () => Promise.resolve() };
}

function context(tables: Tables, refs: object, memberOf: readonly string[] = [OPS]) {
  const writes = vi.fn(() => Promise.resolve());
  const ctx = {
    actor: {
      kind: 'user',
      userId: 'u1',
      role: 'member',
      memberOf,
      memberships: [],
      publicTeams: [ENG, OPS],
      syncGroups: [`team:${ENG}`],
      teamScope: null,
    },
    tx: scripted(tables),
    repo: { update: writes, insert: writes, updateWhere: writes, deleteWhere: writes },
    refs,
    now: () => new Date('2026-12-30T10:00:00.000Z'),
    emit: writes,
    enqueueIssueAutomation: writes,
  } as unknown as HandlerContext;
  return { ctx, writes };
}

/** `context` with each writer recorded apart. */
function recording(tables: Tables, refs: object) {
  const { ctx } = context(tables, refs, [ENG, OPS]);
  const repo = {
    insert: vi.fn(),
    update: vi.fn(),
    updateWhere: vi.fn(),
    deleteWhere: vi.fn(),
    moveIssue: vi.fn(),
  };
  const emit = vi.fn();
  Object.assign(ctx, { repo, emit });
  const events = () => emit.mock.calls.map(([event]) => event as { type: string; data?: object });
  return { ctx, repo, events };
}

type Run = (ctx: HandlerContext, input: unknown) => Promise<unknown>;
const REFUSED = {
  code: 'FORBIDDEN',
  message: 'Only members of ENG can review its triage issues.',
};

describe('Triage and the other writers (SPEC-042 AC-3)', () => {
  it('refuses a non-member who moves a Triage issue to another team', async () => {
    const preview = MOVE_HANDLERS[0];
    const { ctx, writes } = context(TABLES, { issue: { id: SOURCE }, team: { id: OPS } });
    await expect((preview.run as Run)(ctx, {})).rejects.toMatchObject(REFUSED);
    expect(writes).not.toHaveBeenCalled();
  });

  it('refuses a non-member who marks a Triage issue as a duplicate', async () => {
    const found = RELATION_HANDLERS.find((h) => h.op.name === 'relation.create');
    if (found === undefined) throw new Error('no handler');
    vi.mocked(lifecycle.lockIssueForWrite).mockImplementation((_tx, id) =>
      Promise.resolve({ ...issueRow, id, state: 'live' } as never),
    );
    const { ctx, writes } = context(
      { ...TABLES, issue_relations: [], workflow_statuses: [status('s-triage', ENG, 'triage')] },
      { issue: { id: SOURCE }, target: { id: TARGET } },
    );
    const input = found.op.input.parse({ issue: SOURCE, type: 'duplicate', target: TARGET });
    await expect((found.run as Run)(ctx, input)).rejects.toMatchObject(REFUSED);
    expect(writes).not.toHaveBeenCalled();
  });

  it('never lets the parent and sub-issue automations close a Triage issue', async () => {
    const tables = {
      issues: [
        { ...issueRow, category: 'completed' },
        { ...issueRow, id: TARGET, parentId: SOURCE },
      ],
      teams: [{ ...team(ENG, 'ENG'), parentAutoComplete: true, autoCloseSubIssues: true }],
      workflow_statuses: [status('s-triage', ENG, 'triage'), status('s-done', ENG, 'completed')],
    };
    const { ctx, writes } = context(tables, { issue: { id: SOURCE, teamId: ENG } });
    await expect((automate.run as Run)(ctx, {})).resolves.toEqual({ changed: 0 });
    expect(writes).not.toHaveBeenCalled();
  });

  it.each([
    ["into the other team's Triage, with a new wait", true, 's-triage-OPS', null],
    ['to the default status of a team without triage, as accepted', false, 's-back-OPS', 'date'],
  ] as const)('moves a Triage issue for a member %s', async (_name, on, statusId, triagedAt) => {
    vi.mocked(lifecycle.lockIssueForWrite).mockResolvedValue({
      ...issueRow,
      state: 'live',
    } as never);
    const teams = [team(ENG, 'ENG'), { ...team(OPS, 'OPS'), triageEnabled: on }];
    const { ctx, repo, events } = recording(
      { ...TABLES, teams, labels: [], issue_relations: [] },
      { issue: { id: SOURCE }, team: { id: OPS } },
    );
    const move = MOVE_HANDLERS[1];
    await (move.run as Run)(ctx, move.op.input.parse({ issue: SOURCE, team: 'OPS' }));
    expect(repo.moveIssue).toHaveBeenCalledExactlyOnceWith(
      SOURCE,
      expect.objectContaining({
        teamId: OPS,
        statusId,
        triagedAt: triagedAt === null ? null : ctx.now(),
        snoozedUntil: null,
      }),
    );
    const updated = events().find((e) => e.type === 'issue.updated');
    expect(updated?.data).toEqual(on ? { triage: true } : { triaged: true });
    expect(events().some((e) => e.type === 'issue.triaged')).toBe(!on);
  });

  it('lets a member mark a Triage issue as a duplicate, which accepts it out of the queue', async () => {
    const found = RELATION_HANDLERS.find((h) => h.op.name === 'relation.create');
    if (found === undefined) throw new Error('no handler');
    vi.mocked(lifecycle.lockIssueForWrite).mockImplementation((_tx, id) =>
      Promise.resolve({ ...issueRow, id, state: 'live' } as never),
    );
    const { ctx, repo, events } = recording(
      {
        ...TABLES,
        issue_relations: [],
        // The source's status is read for its category, then the team's Duplicate status by id.
        workflow_statuses: (fields) => [
          'category' in fields
            ? status('s-triage', ENG, 'triage')
            : status('s-dup', ENG, 'duplicate'),
        ],
      },
      { issue: { id: SOURCE }, target: { id: TARGET } },
    );
    const input = found.op.input.parse({ issue: SOURCE, type: 'duplicate', target: TARGET });
    await (found.run as Run)(ctx, input);
    expect(repo.update).toHaveBeenCalledExactlyOnceWith(
      'Issue',
      SOURCE,
      expect.objectContaining({ statusId: 's-dup', triagedAt: ctx.now(), snoozedUntil: null }),
    );
    expect(repo.insert).toHaveBeenCalledExactlyOnceWith(
      'IssueRelation',
      expect.objectContaining({ type: 'duplicate', sourceId: SOURCE, targetId: TARGET }),
    );
    expect(events().find((e) => e.type === 'issue.triaged')?.data).toEqual({
      outcome: 'duplicate',
    });
  });

  it('records history when a duplicate left in Triage is marked again', async () => {
    const found = RELATION_HANDLERS.find((h) => h.op.name === 'relation.create');
    if (found === undefined) throw new Error('no handler');
    vi.mocked(history.writeUpdatedHistory).mockClear();
    vi.mocked(lifecycle.lockIssueForWrite).mockImplementation((_tx, id) =>
      Promise.resolve({ ...issueRow, id, state: 'live' } as never),
    );
    const { ctx } = recording(
      {
        ...TABLES,
        issue_relations: [{ id: 'r1', targetId: TARGET }],
        workflow_statuses: (fields) => [
          'category' in fields
            ? status('s-triage', ENG, 'triage')
            : status('s-dup', ENG, 'duplicate'),
        ],
      },
      { issue: { id: SOURCE }, target: { id: TARGET } },
    );
    const input = found.op.input.parse({ issue: SOURCE, type: 'duplicate', target: TARGET });
    // The canonical walk stops at the target, which is no duplicate itself.
    await (found.run as Run)(ctx, input);
    expect(history.writeUpdatedHistory).toHaveBeenCalledOnce();
  });

  it('keeps a duplicate a Duplicate when a non-member moves it to a triage team', async () => {
    vi.mocked(lifecycle.lockIssueForWrite).mockResolvedValue({
      ...issueRow,
      statusId: 's-dup',
      state: 'live',
    } as never);
    const { ctx, repo } = recording(
      {
        ...TABLES,
        issues: [{ ...issueRow, statusId: 's-dup' }],
        labels: [],
        issue_relations: [],
        workflow_statuses: [
          status('s-dup', ENG, 'duplicate'),
          status('s-back-OPS', OPS, 'backlog'),
          status('s-triage-OPS', OPS, 'triage'),
          status('s-dup-OPS', OPS, 'duplicate'),
        ],
      },
      { issue: { id: SOURCE }, team: { id: OPS } },
    );
    Object.assign(ctx, { actor: { ...ctx.actor, memberOf: [ENG] } });
    const move = MOVE_HANDLERS[1];
    await (move.run as Run)(ctx, move.op.input.parse({ issue: SOURCE, team: 'OPS' }));
    expect(repo.moveIssue).toHaveBeenCalledExactlyOnceWith(
      SOURCE,
      expect.objectContaining({ statusId: 's-dup-OPS' }),
    );
  });
});
