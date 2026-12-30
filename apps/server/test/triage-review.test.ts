// SPEC-042 review fixes over the in-memory workspace: E-2 in bulk, undo marking on the way back
// into Triage, and the lock-time checks of snooze.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyBulkUpdate, type BulkItem } from '../src/handlers/issues/bulk-update.js';
import type { BulkHooks } from '../src/handlers/issues/bulk-hooks.js';
import { createIssue, updateIssue, type IssueRow } from '../src/handlers/issues/core.js';
import { snoozeIssue } from '../src/handlers/triage/core.js';
import {
  ADA_ACTOR,
  ADA_ID,
  memoryIssues,
  NOW,
  type MemoryIssues,
} from './support/memory-issues.js';

async function world() {
  const m = memoryIssues();
  m.setEstimates(m.eng, { triageEnabled: true });
  m.as({ ...ADA_ACTOR, memberOf: [m.eng.id, m.des.id] });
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
  m.writes.length = 0;
  return { m, issue };
}

const set = (m: MemoryIssues, issue: IssueRow, statusId: string) =>
  updateIssue(m.ctx, {
    issueId: issue.id,
    teamId: issue.teamId,
    statusId,
    addLabelIds: [],
    removeLabelIds: [],
  });

describe('issue.bulkUpdate and triage being turned off (E-2)', () => {
  it('judges the Triage status by the team as it is once its row is locked', async () => {
    const { m, issue } = await world();
    const statusId = m.status(m.eng, 'Triage').id;
    await set(m, issue, m.status(m.eng, 'Todo').id);
    m.writes.length = 0;
    const item: BulkItem = {
      index: 0,
      sent: 'ENG-1',
      positionText: undefined,
      issueId: issue.id,
      teamId: issue.teamId,
      statusId,
      input: {
        issueId: issue.id,
        teamId: issue.teamId,
        statusId,
        addLabelIds: [],
        removeLabelIds: [],
      },
    };
    // `team.updateTriage` commits while this call waits for the team row.
    const hooks: BulkHooks = {
      lock: () => {
        m.setEstimates(m.eng, { triageEnabled: false });
        return Promise.resolve([]);
      },
      load: () => Promise.resolve(),
      plan: (element) => element,
      accept: () => undefined,
      written: () => Promise.resolve(),
      finish: () => Promise.resolve(),
    };
    const done = await applyBulkUpdate(m.ctx, [item], [], hooks);
    expect(done.updated).toEqual([]);
    expect(done.skipped.map((s) => s.error.code)).toEqual(['INVALID_INPUT']);
    expect(m.writes).toEqual([]);
  });
});

describe('going back into Triage', () => {
  async function reentry(afterMs: number) {
    const { m, issue } = await world();
    await set(m, issue, m.status(m.eng, 'Todo').id);
    m.events.length = 0;
    m.at(new Date(NOW.getTime() + afterMs));
    await set(m, issue, issue.statusId);
    return m.events.find((e) => e.type === 'issue.updated');
  }

  it('straight after leaving is marked as a return, so nobody is told again', async () => {
    expect((await reentry(5_000))?.data).toEqual({ triage: true, returned: true });
  });

  it('a day later is a new stay', async () => {
    expect((await reentry(86_400_000))?.data).toEqual({ triage: true });
  });
});

describe('triage.snooze under the lock', () => {
  it('refuses an issue that moved to another team since it was resolved', async () => {
    const { m, issue } = await world();
    const target = { issueId: issue.id, teamId: m.des.id, teamKey: 'DES' };
    const until = new Date(NOW.getTime() + 3_600_000);
    await expect(snoozeIssue(m.ctx, target, until)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(m.writes).toEqual([]);
  });
});
