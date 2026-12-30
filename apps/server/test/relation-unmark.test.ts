// SPEC-030 AC-7: removing a duplicate relation sets the team's default status, in the same
// transaction, through the repo, with activity. A status changed since the mark stays.
import { userActor } from '@surface/domain';
import { getTableName, type Table } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { RELATION_HANDLERS } from '../src/handlers/relations/index.js';
import * as history from '../src/issues/history.js';
import * as lifecycle from '../src/issues/lifecycle.js';
import * as relations from '../src/issues/relations.js';

vi.mock('../src/issues/lifecycle.js', () => ({ lockIssueForWrite: vi.fn() }));
vi.mock('../src/issues/relations.js', () => ({ refreshSourceOpen: vi.fn() }));
vi.mock('../src/issues/planning-history.js', () => ({ writePlanningHistory: vi.fn() }));
vi.mock('../src/issues/history.js', () => ({
  historyWriteContext: vi.fn(() => ({})),
  writeUpdatedHistory: vi.fn(),
}));

const DUP = '01930000-0000-7000-8000-000000000001';
const CANONICAL = '01930000-0000-7000-8000-000000000002';
const TEAM = '01930000-0000-7000-8000-00000000000a';
const DUPLICATE = '01930000-0000-7000-8000-0000000000d1';
const TODO = '01930000-0000-7000-8000-0000000000b1';
const STARTED = '01930000-0000-7000-8000-0000000000c1';
const NOW = new Date('2026-12-30T12:00:00.000Z');
const CATEGORY: Readonly<Record<string, string>> = {
  [DUPLICATE]: 'duplicate',
  [STARTED]: 'started',
};

async function unlink(options: { statusId?: string; type?: string; linked?: boolean } = {}) {
  const statusId = options.statusId ?? DUPLICATE;
  vi.mocked(lifecycle.lockIssueForWrite).mockImplementation((_tx, id) =>
    Promise.resolve({
      id,
      teamId: TEAM,
      statusId,
      startedAt: null,
      completedAt: null,
      canceledAt: null,
    } as never),
  );
  const rows: Readonly<Record<string, readonly unknown[]>> = {
    issue_relations: options.linked === false ? [] : [{ id: 'relation', sourceId: DUP }],
    workflow_statuses: [{ category: CATEGORY[statusId] }],
    teams: [{ id: TEAM, private: false, statusId: TODO, category: 'unstarted' }],
    issues: [],
  };
  const select = () => {
    let table = '';
    const query = {
      from: (from: Table) => {
        table = getTableName(from);
        return query;
      },
      innerJoin: () => query,
      where: () => query,
      orderBy: () => query,
      then: (resolve: (value: unknown) => unknown) => resolve(rows[table] ?? []),
    };
    return query;
  };
  const repo = { update: vi.fn(), deleteWhere: vi.fn() };
  const emit = vi.fn();
  const found = RELATION_HANDLERS.find((h) => h.op.name === 'relation.delete');
  if (found === undefined) throw new Error('no handler');
  const ctx = {
    actor: userActor({ userId: 'u', role: 'admin', memberships: [] }),
    tx: { select },
    repo,
    emit,
    now: () => NOW,
    refs: { issue: { id: DUP }, target: { id: CANONICAL } },
  } as unknown as HandlerContext;
  const input = found.op.input.parse({
    issue: DUP,
    type: options.type ?? 'duplicate',
    target: CANONICAL,
  });
  await (found.run as (ctx: HandlerContext, input: unknown) => Promise<unknown>)(ctx, input);
  return { repo, emit };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('removing a duplicate relation', () => {
  it('sets the team default status, with activity, on the duplicate only', async () => {
    const { repo, emit } = await unlink();
    expect(repo.update.mock.calls).toEqual([['Issue', DUP, { statusId: TODO }]]);
    expect(history.writeUpdatedHistory).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: DUP }),
      { statusId: { from: DUPLICATE, to: TODO } },
      { defaultStatusId: TODO },
    );
    expect(relations.refreshSourceOpen).toHaveBeenCalledWith(expect.anything(), DUP);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'issue.updated',
        changes: { statusId: { from: DUPLICATE, to: TODO } },
      }),
    );
  });

  it('leaves a status that was changed since the mark', async () => {
    const { repo } = await unlink({ statusId: STARTED });
    expect(repo.deleteWhere).toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(history.writeUpdatedHistory).not.toHaveBeenCalled();
  });

  it('changes nothing for another kind of relation or one that is not there', async () => {
    expect((await unlink({ type: 'related' })).repo.update).not.toHaveBeenCalled();
    expect((await unlink({ linked: false })).repo.update).not.toHaveBeenCalled();
  });
});
