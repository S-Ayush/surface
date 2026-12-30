// SPEC-042 AC-6: after any sequence of operations, `triagedAt`, `snoozedUntil` and `cycleId` follow
// INV-14 and INV-27, and no issue is in Triage with triage off (AC-8). One issue of the in-memory
// workspace is driven through every path that writes its status, each with its real handler or
// rules; the database reads of `relation`, `moveTeam` and `updateTriage` are scripted from it.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import { getTableName, type Table } from 'drizzle-orm';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { SurfaceError } from '../src/executor/errors.js';
import { bulkPlanning } from '../src/handlers/issues/bulk-planning.js';
import { applyBulkUpdate } from '../src/handlers/issues/bulk-update.js';
import { createIssue, updateIssue, type IssueRow } from '../src/handlers/issues/core.js';
import { MOVE_HANDLERS } from '../src/handlers/issues/move-team.js';
import { applyIssuePlan, decideCycle } from '../src/handlers/issues/planning.js';
import { RELATION_HANDLERS } from '../src/handlers/relations/index.js';
import updateTriage from '../src/handlers/teams/update-triage.js';
import {
  acceptStatus,
  declineStatus,
  leaveTriage,
  snoozeIssue,
  type TriageTarget,
} from '../src/handlers/triage/core.js';
import * as lifecycle from '../src/issues/lifecycle.js';
import { ADA_ACTOR, ADA_ID, memoryIssues, NOW } from './support/memory-issues.js';

vi.mock('../src/issues/lifecycle.js', async (original) => ({
  ...(await original()),
  lockIssueForWrite: vi.fn(),
}));
vi.mock('../src/issues/numbering.js', () => ({
  nextIssueNumber: () => Promise.resolve(9),
  firstSortKey: () => Promise.resolve('a0'),
}));
vi.mock('../src/issues/planning-history.js', () => ({ writePlanningHistory: vi.fn() }));
vi.mock('../src/issues/history.js', async (original) => ({
  ...(await original()),
  historyWriteContext: () => ({}),
  writeUpdatedHistory: vi.fn(),
}));
vi.mock('../src/issues/relations.js', () => ({ refreshSourceOpen: vi.fn() }));

type Run = (ctx: HandlerContext, input: unknown) => Promise<unknown>;
type TeamName = 'eng' | 'des';
const TARGET = '0192f0c1-7e5a-7b3c-9d4e-0000000000b2';
const CYCLE = '0192f0c1-7e5a-7b3c-9d4e-0000000000c9';
const STATUS_NAMES = ['Triage', 'Backlog', 'Todo', 'In Progress', 'Done', 'Canceled'] as const;

async function world(member: boolean, desTriage: boolean) {
  const m = memoryIssues();
  m.setEstimates(m.eng, { triageEnabled: true });
  m.setEstimates(m.des, { triageEnabled: desTriage });
  const reviewer = { ...ADA_ACTOR, role: 'member' as const, memberOf: [m.eng.id, m.des.id] };
  m.as(member ? reviewer : { ...ADA_ACTOR, memberOf: [] });
  const { id } = await createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
  m.as(reviewer);
  let linked = false;
  let minute = 0;
  const issue = (): IssueRow => m.issues.get(id) as IssueRow;
  const put = (patch: object) => m.issues.set(id, { ...issue(), ...patch });
  const categoryOf = (statusId: string) => m.statuses.get(statusId)?.category;
  m.repo.updateWhere = (_model, ids, patch) => {
    if (ids.includes(id)) put(patch);
    return Promise.resolve([...ids]);
  };
  m.repo.moveIssue = (_id, patch) => {
    put(patch);
    return Promise.resolve(issue() as never);
  };
  const insert = m.repo.insert.bind(m.repo);
  m.repo.insert = (model, values) => {
    if (model !== 'IssueRelation') return insert(model, values);
    linked = true;
    return Promise.resolve(values as never);
  };
  m.repo.deleteWhere = (model) => {
    if (model === 'IssueRelation') linked = false;
    return Promise.resolve([]);
  };

  const teamRow = (name: TeamName) => ({
    ...m[name],
    private: false,
    cyclesEnabled: true,
    cycleAutoAddStarted: true,
    cycleAutoAddCompleted: true,
  });
  const current = (): TeamName => (issue().teamId === m.eng.id ? 'eng' : 'des');
  const relationRows = () =>
    linked
      ? [
          {
            id: 'r1',
            sourceId: id,
            targetId: TARGET,
            sourceTeamId: issue().teamId,
            targetTeamId: m.eng.id,
            visible: true,
          },
        ]
      : [];
  const statusRows = [...m.statuses.values()].map((s) => ({ ...s, position: 'a0' }));
  /** A handler context whose reads answer from the workspace, whatever the `where`. */
  function context(teamFirst: TeamName, refs: object): HandlerContext {
    const rows = (table: string, fields: Record<string, unknown>): unknown[] => {
      const other: TeamName = teamFirst === 'eng' ? 'des' : 'eng';
      if (table === 'issues') {
        // The join is `updateTriage`'s queue; every other read is the issue itself.
        const queued = issue().teamId === m[teamFirst].id && categoryOf(issue().statusId);
        return 'joined' in fields ? (queued === 'triage' ? [{ id }] : []) : [issue()];
      }
      if (table === 'teams') {
        if (!('statusId' in fields)) return [teamRow(teamFirst), teamRow(other)];
        const statusId = m[current()].defaultStatusId;
        return [{ statusId, category: categoryOf(statusId) }];
      }
      if (table === 'workflow_statuses') {
        const own = statusRows.filter((s) => s.teamId === issue().teamId);
        if ('category' in fields && 'id' in fields) return statusRows;
        if ('category' in fields) return own.filter((s) => s.id === issue().statusId);
        if ('id' in fields) return own.filter((s) => s.category === 'duplicate');
        return statusRows;
      }
      if (table === 'cycles') {
        const day = new Date('2026-11-01T00:00:00Z');
        const window = { startsAt: day, endsAt: day };
        return [{ id: CYCLE, teamId: issue().teamId, number: 1, state: 'active', ...window }];
      }
      if (table === 'issue_relations') return 'targetId' in fields ? [] : relationRows();
      return [];
    };
    const select = (fields: Record<string, unknown> = {}) => {
      let table = '';
      let joined = false;
      const chain: Record<string, unknown> = {
        then: (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) =>
          Promise.resolve(rows(table, joined ? { ...fields, joined } : fields)).then(done, failed),
        from: (from: Table) => ((table = getTableName(from)), chain),
        innerJoin: () => ((joined = true), chain),
      };
      for (const step of ['where', 'orderBy', 'limit', 'for']) chain[step] = () => chain;
      return chain;
    };
    return {
      actor: { ...reviewer, memberships: [], publicTeams: [], syncGroups: [], teamScope: null },
      tx: {
        select,
        execute: () => Promise.resolve({ rows: [] }),
        // The move records the old identifier.
        insert: () => ({ values: () => ({ onConflictDoNothing: () => Promise.resolve() }) }),
      },
      repo: m.repo,
      refs,
      now: () => m.now,
      emit: () => undefined,
      enqueueIssueAutomation: () => Promise.resolve(),
      enqueueIssueAutomations: () => Promise.resolve(),
    } as unknown as HandlerContext;
  }

  vi.mocked(lifecycle.lockIssueForWrite).mockImplementation((_tx, issueId) =>
    Promise.resolve(
      (issueId === id
        ? { ...issue(), state: 'live' }
        : { ...issue(), id: TARGET, teamId: m.eng.id, state: 'live' }) as never,
    ),
  );

  const target = (): TriageTarget => ({
    issueId: id,
    teamId: issue().teamId,
    teamKey: current().toUpperCase(),
  });
  const update = (statusId: string) =>
    updateIssue(m.ctx, {
      issueId: id,
      teamId: issue().teamId,
      statusId,
      addLabelIds: [],
      removeLabelIds: [],
    });
  const relation = (op: 'relation.create' | 'relation.delete') => {
    const found = RELATION_HANDLERS.find((h) => h.op.name === op);
    if (found === undefined) throw new Error(`no handler for ${op}`);
    const input = found.op.input.parse({ issue: id, type: 'duplicate', target: TARGET });
    const ctx = context(current(), { issue: { id }, target: { id: TARGET } });
    return (found.run as Run)(ctx, input);
  };

  const at = new Date('2026-11-01T00:00:00Z');
  const cycle = { id: CYCLE, number: 1, state: 'active', startsAt: at, endsAt: at };
  /** A status change with the cycle rules of `planIssueWrite` around it, as the handlers run it. */
  const planned = async (statusId: string, named: boolean, write: () => Promise<IssueRow>) => {
    const team = current();
    const input = { cycleId: named ? CYCLE : undefined };
    const { cycleRule } = decideCycle({
      input,
      team: teamRow(team),
      teamCycles: [{ ...cycle, teamId: m[team].id } as never],
      category: categoryOf(statusId),
      previousCategory: categoryOf(issue().statusId),
    });
    const row = await write();
    await applyIssuePlan(context(team, {}), { input, cycleRule }, row, { created: false });
  };

  const apply = async (step: Step): Promise<void> => {
    m.at(new Date(NOW.getTime() + ++minute * 60_000));
    const team = current();
    const status = (name: string) => m.status(m[team], name).id;
    switch (step.kind) {
      case 'status': {
        const statusId = step.to === null ? issue().statusId : status(step.to);
        return planned(statusId, step.cycle, async () => (await update(statusId)).row);
      }
      case 'bulk': {
        const statusId = status(step.to);
        const input = {
          issueId: id,
          teamId: issue().teamId,
          statusId,
          addLabelIds: [],
          removeLabelIds: [],
        };
        const element = { index: 0, sent: 'ENG-1', issueId: id, teamId: input.teamId };
        const item = { ...element, statusId, input, planning: {} };
        const hooks = bulkPlanning(context(team, {}));
        return void (await applyBulkUpdate(m.ctx, [item], [], hooks));
      }
      case 'accept': {
        const statusId = await acceptStatus(m.ctx, target(), undefined);
        return planned(
          statusId,
          false,
          async () => (await leaveTriage(m.ctx, target(), statusId)).row,
        );
      }
      case 'decline': {
        const statusId = await declineStatus(m.ctx, target());
        return planned(
          statusId,
          false,
          async () => (await leaveTriage(m.ctx, target(), statusId)).row,
        );
      }
      case 'snooze': {
        const until = step.on ? new Date(m.now.getTime() + 3_600_000) : null;
        return void (await snoozeIssue(m.ctx, target(), until));
      }
      case 'duplicate':
        return void (await relation(step.on ? 'relation.create' : 'relation.delete'));
      case 'move': {
        const to: TeamName = team === 'eng' ? 'des' : 'eng';
        const move = MOVE_HANDLERS[1];
        const input = move.op.input.parse({ issue: id, team: to.toUpperCase() });
        const ctx = context(team, { issue: { id }, team: { id: m[to].id } });
        return void (await (move.run as Run)(ctx, input));
      }
      case 'triage': {
        const input = updateTriage.op.input.parse({ team: team.toUpperCase(), enabled: step.on });
        const ctx = context(team, { team: { id: m[team].id } });
        await (updateTriage.run as Run)(ctx, input);
        return void m.setEstimates(m[team], { triageEnabled: step.on });
      }
    }
  };

  const state = () => ({
    category: categoryOf(issue().statusId),
    triage: m[current()].triageEnabled,
    cycleId: issue().cycleId,
    triagedAt: issue().triagedAt,
    snoozedUntil: issue().snoozedUntil,
  });
  return { apply, state };
}

const to = fc.constantFrom(...STATUS_NAMES);
const step = fc.oneof(
  fc.record({ kind: fc.constant('status' as const), to: fc.option(to), cycle: fc.boolean() }),
  fc.record({ kind: fc.constant('bulk' as const), to }),
  fc.record({ kind: fc.constant('accept' as const) }),
  fc.record({ kind: fc.constant('decline' as const) }),
  fc.record({ kind: fc.constant('snooze' as const), on: fc.boolean() }),
  fc.record({ kind: fc.constant('duplicate' as const), on: fc.boolean() }),
  fc.record({ kind: fc.constant('move' as const) }),
  fc.record({ kind: fc.constant('triage' as const), on: fc.boolean() }),
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

it('AC-6 keeps the triage fields and the cycle consistent through every write path', async () => {
  const steps = fc.array(step, { minLength: 1, maxLength: 12 });
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.boolean(), steps, async (member, desTriage, sequence) => {
      const w = await world(member, desTriage);
      for (const next of sequence) {
        const before = w.state().category;
        // A refusal is an answer; anything else is a fault of the fake or the code.
        await w.apply(next).catch((error: unknown) => {
          if (!(error instanceof SurfaceError)) throw error;
        });
        const now = w.state();
        if (now.category === 'triage') {
          expect(now).toMatchObject({ triage: true, cycleId: null, triagedAt: null });
        } else {
          expect(now.snoozedUntil).toBeNull();
          // Every way out of Triage stamps the time (§4.3).
          if (before === 'triage') expect(now.triagedAt).not.toBeNull();
        }
      }
    }),
    propertyParameters({ numRuns: 300, seed: 42_005 }),
  );
});
