// SPEC-042 §5, AC-3: the writers besides create and update leave a Triage issue where it is unless
// its team asks. A scripted database answers each query by the table it reads.
import { getTableName, type Table } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import automate from '../src/handlers/issues/automate.js';
import { MOVE_HANDLERS } from '../src/handlers/issues/move-team.js';
import { RELATION_HANDLERS } from '../src/handlers/relations/index.js';
import * as lifecycle from '../src/issues/lifecycle.js';

vi.mock('../src/issues/lifecycle.js', () => ({ lockIssueForWrite: vi.fn() }));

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

/** `select().from(table)…` resolves to that table's rows, whatever the rest of the chain. */
function scripted(tables: Record<string, unknown[]>) {
  const chain = (rows: unknown[]): unknown =>
    new Proxy(Promise.resolve(rows), {
      get: (promise, key) => {
        if (key === 'then') return promise.then.bind(promise);
        if (key === 'from') return (table: Table) => chain(tables[getTableName(table)] ?? []);
        return () => chain(rows);
      },
    });
  return { select: () => chain([]), execute: () => Promise.resolve() };
}

function context(tables: Record<string, unknown[]>, refs: object) {
  const writes = vi.fn(() => Promise.resolve());
  const ctx = {
    actor: {
      kind: 'user',
      userId: 'u1',
      role: 'member',
      memberOf: [OPS],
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
});
