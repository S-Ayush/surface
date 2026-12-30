// The planning of `issue.bulkUpdate` reads once per call, however many issues it names
// (PLAN-022 S4, NFR-07). No database: the statements are recorded and counted.
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { bulkPlanning } from '../src/handlers/issues/bulk-planning.js';
import type { BulkItem } from '../src/handlers/issues/bulk-update.js';
import type { IssueRow, UpdateCheck } from '../src/handlers/issues/core.js';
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
