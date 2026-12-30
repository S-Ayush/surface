// The planning of `issue.bulkUpdate` (SPEC-030, SPEC-032 §6, SPEC-033 §6): it reads once per call,
// however many issues it names (PLAN-022 S4, NFR-07), and refuses as `issue.update` does. No
// database: the statements are recorded and answered by hand.
import { getTableColumns, type Table } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { cycles, teams } from '../src/db/schema/index.js';
import type { HandlerContext } from '../src/executor/context.js';
import { bulkPlanning } from '../src/handlers/issues/bulk-planning.js';
import type { BulkItem } from '../src/handlers/issues/bulk-update.js';
import type { IssueRow, UpdateCheck } from '../src/handlers/issues/core.js';
import type { LockedIssue } from '../src/issues/lifecycle.js';
import { recordingDb } from './support/scripted-db.js';

const uid = (n: number): string => `0192f0c1-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const TEAM = uid(1);
const DONE = uid(2);

async function run(count: number) {
  const { db, statements } = recordingDb((text) =>
    /from "workflow_statuses"/.test(text) ? [[DONE, TEAM, 'completed']] : [],
  );
  const enqueue = vi.fn(() => Promise.resolve());
  const ctx = {
    tx: db,
    repo: { update: vi.fn(), insert: vi.fn(), updateWhere: vi.fn() },
    enqueueIssueAutomations: enqueue,
  } as unknown as HandlerContext;
  const items = Array.from({ length: count }, (_, index): BulkItem => {
    const issueId = uid(100 + index);
    return {
      index,
      sent: `ENG-${index + 1}`,
      issueId,
      teamId: TEAM,
      statusId: DONE,
      planning: { cycleId: uid(3), projectId: uid(4), milestoneId: uid(5), parentId: uid(6) },
      input: { issueId, teamId: TEAM, statusId: DONE, addLabelIds: [], removeLabelIds: [] },
    };
  });
  const hooks = await bulkPlanning(ctx);
  await hooks.lock(items);
  await hooks.load(items);
  for (const item of items) {
    const check = { changes: { statusId: {} } } as unknown as UpdateCheck;
    await hooks.written(item, { statusId: DONE } as IssueRow, check);
  }
  await hooks.finish();
  return { statements, enqueue };
}

describe('issue.bulkUpdate planning queries', () => {
  it('does not grow with the number of issues', async () => {
    const two = await run(2);
    const many = await run(200);
    expect(many.statements.length).toBe(two.statements.length);
    expect(many.enqueue).toHaveBeenCalledTimes(1);
  });

  it('locks projects in ascending id', async () => {
    const { statements } = await run(2);
    const projects = statements.find((s) => /from "projects" .* for no key update$/.test(s.text));
    expect(projects?.text).toContain('order by "projects"."id" asc');
  });
});

/** A row of `select()`: every column of the table, in order. */
const rowOf = (table: Table, values: Record<string, unknown>): unknown[] =>
  Object.keys(getTableColumns(table)).map((key) => values[key] ?? null);

const [ISSUE, PROJECT, MILESTONE, CYCLE, OTHER_TEAM] = [20, 21, 22, 23, 24].map(uid) as [
  string,
  string,
  string,
  string,
  string,
];

/** One element planned over `answers` (rows by the table a statement reads). */
async function planned(planning: BulkItem['planning'], answers: Record<string, unknown[][]>) {
  const { db } = recordingDb((text) => {
    const table = /from "(\w+)"/.exec(text)?.[1] ?? '';
    return answers[table] ?? [];
  });
  const repo = { update: vi.fn(), insert: vi.fn(), updateWhere: vi.fn() };
  const enqueue = vi.fn(() => Promise.resolve());
  const ctx = { tx: db, repo, enqueueIssueAutomations: enqueue } as unknown as HandlerContext;
  const item: BulkItem = {
    index: 0,
    sent: 'ENG-1',
    issueId: ISSUE,
    teamId: TEAM,
    statusId: undefined,
    planning,
    input: { issueId: ISSUE, teamId: TEAM, addLabelIds: [], removeLabelIds: [] },
  };
  const hooks = await bulkPlanning(ctx);
  await hooks.lock([item]);
  await hooks.load([item]);
  const row = { id: ISSUE, statusId: DONE, projectId: null } as LockedIssue;
  return { hooks, item, repo, enqueue, plan: () => hooks.plan(item, row) };
}

const team = rowOf(teams, { id: TEAM, key: 'ENG', private: false, cyclesEnabled: true });

describe('issue.bulkUpdate planning refusals', () => {
  it('refuses a cycle that has ended', async () => {
    const ended = rowOf(cycles, {
      id: CYCLE,
      teamId: TEAM,
      number: 3,
      startsAt: '2026-01-01 00:00:00+00',
      endsAt: '2026-01-14 00:00:00+00',
      state: 'completed',
    });
    const { plan } = await planned({ cycleId: CYCLE }, { teams: [team], cycles: [ended] });
    expect(plan).toThrow(/ended|closed|completed/i);
  });

  it('refuses a milestone of another project', async () => {
    const { plan } = await planned(
      { milestoneId: MILESTONE },
      { teams: [team], project_milestones: [[MILESTONE, PROJECT]] },
    );
    expect(plan).toThrow('That milestone belongs to another project.');
  });

  it('refuses a private project another team’s issue can not join', async () => {
    const { plan } = await planned(
      { projectId: PROJECT },
      {
        teams: [team],
        projects: [[PROJECT, OTHER_TEAM, null]],
        project_teams: [[PROJECT, OTHER_TEAM, true, 'Security']],
      },
    );
    expect(plan).toThrow(/Security/);
  });

  it('closes blocking relations and queues automations once after a status change', async () => {
    const relation = uid(30);
    const { hooks, item, repo, enqueue } = await planned(undefined, {
      workflow_statuses: [[DONE, TEAM, 'completed']],
      issue_relations: [[relation, ISSUE, true]],
    });
    const changed = { ...item, statusId: DONE };
    await hooks.lock([changed]);
    const check = { changes: { statusId: {} } } as unknown as UpdateCheck;
    await hooks.written(changed, { statusId: DONE } as IssueRow, check);
    await hooks.finish();
    expect(repo.updateWhere).toHaveBeenCalledWith(
      'IssueRelation',
      [relation],
      { sourceOpen: false },
      { touchUpdatedAt: true },
    );
    expect(enqueue).toHaveBeenCalledWith([ISSUE]);
  });
});
