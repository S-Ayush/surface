// SPEC-042 §4.3, §5, §6: the triage handlers over the in-memory workspace, and who may change a
// team's triage settings (AC-8, AC-11, E-7).
import { randomUUID } from 'node:crypto';
import { getTableName, type Table } from 'drizzle-orm';
import { evaluatePermission, teamUpdateTriage } from '@surface/operations';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import updateTriage from '../src/handlers/teams/update-triage.js';
import { TRIAGE_HANDLERS } from '../src/handlers/triage/index.js';
import { createIssue, updateIssue } from '../src/handlers/issues/core.js';
import { triageListModel, triageQueueModel } from '../src/handlers/issues/list-model.js';
import {
  ADA_ACTOR,
  ADA_ID,
  memoryIssues,
  NOW,
  type MemoryIssues,
} from './support/memory-issues.js';

const world = vi.hoisted((): { current?: unknown } => ({}));
const memory = () => world.current as MemoryIssues;

vi.mock('../src/handlers/issues/access.js', () => ({
  issueWriteContext: () => (world.current as MemoryIssues).ctx,
  issueOutput: (_ctx: unknown, row: object) => Promise.resolve(row),
  issueOutputsWithoutReactions: (_ctx: unknown, rows: readonly { id: string }[]) =>
    Promise.resolve(rows.map((row) => ({ id: row.id }))),
}));
vi.mock('../src/handlers/issues/planning.js', () => ({
  planIssueWrite: () => {
    (world.current as MemoryIssues).calls.push('plan');
    return Promise.resolve({ input: {} });
  },
  applyIssuePlan: (_ctx: unknown, _plan: unknown, row: unknown) => Promise.resolve(row),
}));
vi.mock('../src/handlers/comments/access.js', () => ({ commentWriteContext: () => ({}) }));
vi.mock('../src/handlers/comments/core.js', () => ({
  createComment: (_ctx: unknown, input: { body: string }) => {
    (world.current as MemoryIssues).calls.push(`comment:${input.body}`);
    return Promise.resolve();
  },
}));
vi.mock('../src/issues/relations.js', () => ({ refreshSourceOpen: vi.fn() }));

type Run = (ctx: HandlerContext, input: unknown) => Promise<unknown>;
const [list, accept, decline] = TRIAGE_HANDLERS;

async function queued() {
  const m = memoryIssues();
  world.current = m;
  m.setEstimates(m.eng, { triageEnabled: true });
  m.as({ ...ADA_ACTOR, memberOf: [m.eng.id] });
  const issue = await createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    statusId: m.status(m.eng, 'Triage').id,
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
  m.events.length = 0;
  m.calls.length = 0;
  const enqueue = vi.fn(() => Promise.resolve());
  const ctx = {
    actor: m.ctx.actor,
    refs: { issue: { id: issue.id, teamId: m.eng.id, teamKey: 'ENG' } },
    enqueueIssueAutomation: enqueue,
  } as unknown as HandlerContext;
  return { m, issue, ctx, enqueue };
}

describe('triage.accept and decline', () => {
  it('accept moves it to the default status and queues the automations', async () => {
    const { m, issue, ctx, enqueue } = await queued();
    await (accept.run as Run)(ctx, {});
    expect(m.issues.get(issue.id)).toMatchObject({
      statusId: m.eng.defaultStatusId,
      triagedAt: NOW,
    });
    expect(enqueue).toHaveBeenCalledWith(issue.id);
  });

  it('decline writes the comment, then moves it to Canceled', async () => {
    const { m, issue, ctx } = await queued();
    await (decline.run as Run)(ctx, { comment: 'No' });
    expect(m.issues.get(issue.id)?.statusId).toBe(m.status(m.eng, 'Canceled').id);
    expect(m.events.at(-1)).toMatchObject({
      type: 'issue.triaged',
      data: { outcome: 'declined' },
    });
    expect(m.calls).toContain('comment:No');
  });

  // SPEC-011 §4.8: the plan's locks and the status key come before the issue row, which the
  // comment takes.
  it('takes the planning and status locks before the comment locks the issue', async () => {
    const { m, ctx } = await queued();
    await (decline.run as Run)(ctx, { comment: 'No' });
    const at = (call: string) => m.calls.indexOf(call);
    expect(at('plan')).toBeGreaterThanOrEqual(0);
    expect(at('plan')).toBeLessThan(at('comment:No'));
    expect(at('shareStatus:Canceled')).toBeGreaterThanOrEqual(0);
    expect(at('shareStatus:Canceled')).toBeLessThan(at('comment:No'));
  });
});

describe('triage.list', () => {
  it.each([
    [undefined, triageQueueModel],
    [true, triageListModel],
  ])('gives each row its snooze time (includeSnoozed %s)', async (includeSnoozed, model) => {
    const nodes = [
      { id: 'a', snoozedUntil: NOW },
      { id: 'b', snoozedUntil: null },
    ];
    const query = vi.fn(() => Promise.resolve({ nodes }));
    const ctx = {
      refs: { team: { id: randomUUID() } },
      query: { list: query },
    } as unknown as HandlerContext;
    const out = await (list.run as Run)(ctx, { includeSnoozed });
    expect(query.mock.calls[0]).toMatchObject([model, expect.anything()]);
    expect(out).toMatchObject({
      nodes: [
        { id: 'a', snoozedUntil: NOW.toISOString() },
        { id: 'b', snoozedUntil: null },
      ],
    });
  });
});

describe('team.updateTriage', () => {
  const TEAM = '01930000-0000-7000-8000-00000000000a';
  const [LEO, DANA] = [
    '01930000-0000-7000-8000-0000000000b1',
    '01930000-0000-7000-8000-0000000000b2',
  ];

  function context(responsible: readonly string[]) {
    const tables: Record<string, unknown[]> = {
      teams: [{ id: TEAM, triageEnabled: true, defaultStatusId: 's-back' }],
      team_memberships: [
        { id: 'm-leo', userId: LEO, triageResponsible: true },
        { id: 'm-dana', userId: DANA, triageResponsible: false },
      ],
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
    const ctx = {
      tx: { select: () => chain([]), execute: () => Promise.resolve() },
      repo,
      emit: vi.fn(),
      refs: { team: { id: TEAM }, responsible: responsible.map((id) => ({ id })) },
      now: () => NOW,
    } as unknown as HandlerContext;
    return { ctx, repo };
  }
  const input = (value: object) => updateTriage.op.input.parse({ team: 'ENG', ...value });

  it('replaces the responsible members, writing only the ones that change', async () => {
    const { ctx, repo } = context([DANA]);
    const out = await (updateTriage.run as Run)(ctx, input({ responsible: [DANA] }));
    expect(repo.update.mock.calls).toEqual([
      ['TeamMembership', 'm-leo', { triageResponsible: false }],
      ['TeamMembership', 'm-dana', { triageResponsible: true }],
    ]);
    expect(out).toMatchObject({ responsible: [DANA] });
  });

  // Writing the Team row raises its lock to FOR UPDATE, which an edit of a queued issue waits
  // for: the issues are locked first.
  it('locks the queued issues before it writes the team row', async () => {
    const { ctx, repo } = context([]);
    const order: string[] = [];
    repo.update.mockImplementation((model: string) => void order.push(`write:${model}`));
    const select = ctx.tx.select.bind(ctx.tx);
    Object.assign(ctx.tx, {
      select: (fields: Parameters<typeof select>[0]) => {
        const chain = select(fields) as unknown as { from: (table: Table) => unknown };
        return {
          from: (table: Table) => (order.push(`read:${getTableName(table)}`), chain.from(table)),
        };
      },
    });
    await (updateTriage.run as Run)(ctx, input({ enabled: false }));
    expect(order.indexOf('read:issues')).toBeLessThan(order.indexOf('write:Team'));
  });

  it('refuses someone who is not a member of the team', async () => {
    const outsider = randomUUID();
    const { ctx, repo } = context([outsider]);
    await expect(
      (updateTriage.run as Run)(ctx, input({ responsible: [outsider] })),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it.each([
    ['a member of the team', 'member', [TEAM], true],
    ['an Admin', 'admin', [], true],
    ['anyone else', 'member', [], false],
  ] as const)('is open to %s: %s', (_who, role, memberOf, allowed) => {
    const viewer = { ...ADA_ACTOR, role, memberOf } as never;
    const refs = { team: { id: TEAM } } as never;
    expect(
      evaluatePermission(teamUpdateTriage, viewer, refs, input({ enabled: false })).allowed,
    ).toBe(allowed);
  });

  // E-7: the undo of an accept is an `issue.update` back to the Triage status.
  it('leaves an accept that can no longer be undone once triage is off', async () => {
    const { m, issue, ctx } = await queued();
    await (accept.run as Run)(ctx, {});
    m.setEstimates(m.eng, { triageEnabled: false });
    await expect(
      updateIssue(memory().ctx, {
        issueId: issue.id,
        teamId: issue.teamId,
        statusId: issue.statusId,
        addLabelIds: [],
        removeLabelIds: [],
      }),
    ).rejects.toMatchObject({
      message: 'Triage is off for ENG. Turn it on in team settings, or pick another status.',
    });
  });
});
