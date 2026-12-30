// PLAN-042 S2, SPEC-042 §5, AC-3, AC-6: who may move an issue into or out of Triage, and what
// leaving it records. `issue.update` (web, HTTP API, MCP, undo, redo, replay, board drag) runs
// `updateIssue`; `issue.bulkUpdate` runs `applyBulkUpdate`.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyBulkUpdate, type BulkItem } from '../src/handlers/issues/bulk-update.js';
import { createIssue, updateIssue, type IssueRow } from '../src/handlers/issues/core.js';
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
  // Filed by a non-member: it starts in Triage.
  const issue = await createIssue(m.ctx, {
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
  m.events.length = 0;
  return { m, issue };
}

const as = (m: MemoryIssues, who: 'member' | 'admin' | 'outsider') =>
  m.as({
    ...ADA_ACTOR,
    role: who === 'admin' ? 'admin' : 'member',
    memberOf: who === 'member' ? [m.eng.id] : [],
  });

const set = (m: MemoryIssues, issue: IssueRow, statusId: string) =>
  updateIssue(m.ctx, {
    issueId: issue.id,
    teamId: issue.teamId,
    statusId,
    addLabelIds: [],
    removeLabelIds: [],
  });

const item = (m: MemoryIssues, issue: IssueRow, statusId: string): BulkItem => ({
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
});

const REFUSAL = 'Only members of ENG can review its triage issues.';

describe('leaving Triage (AC-3)', () => {
  it('is refused to someone who is not a member, its creator included', async () => {
    const { m, issue } = await world();
    as(m, 'outsider');
    await expect(set(m, issue, m.status(m.eng, 'Todo').id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: REFUSAL,
    });
    expect(m.issues.get(issue.id)?.statusId).toBe(issue.statusId);
  });

  it.each(['member', 'admin'] as const)('stamps triagedAt and says so, for a %s', async (who) => {
    const { m, issue } = await world();
    as(m, who);
    const { row } = await set(m, issue, m.status(m.eng, 'Todo').id);
    expect(row).toMatchObject({ triagedAt: NOW, snoozedUntil: null });
    expect(m.events).toMatchObject([
      { type: 'issue.updated', data: { triaged: true } },
      { type: 'issue.triaged', data: { outcome: 'accepted' } },
    ]);
  });

  it.each([
    ['Canceled', 'declined'],
    ['Done', 'accepted'],
  ])('calls a change to %s %s', async (name, outcome) => {
    const { m, issue } = await world();
    as(m, 'member');
    await set(m, issue, m.status(m.eng, name).id);
    expect(m.events.at(-1)).toMatchObject({ type: 'issue.triaged', data: { outcome } });
  });

  it('clears the stamp on the way back in (undo), and marks the event', async () => {
    const { m, issue } = await world();
    as(m, 'member');
    await set(m, issue, m.status(m.eng, 'Todo').id);
    m.events.length = 0;
    const { row } = await set(m, issue, issue.statusId);
    expect(row).toMatchObject({ triagedAt: null, snoozedUntil: null });
    expect(m.events).toMatchObject([{ type: 'issue.updated', data: { triage: true } }]);
  });

  it('is refused to a non-member moving an issue in', async () => {
    const { m, issue } = await world();
    as(m, 'member');
    await set(m, issue, m.status(m.eng, 'Todo').id);
    as(m, 'outsider');
    await expect(set(m, issue, issue.statusId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('leaves other fields open to anyone who can see the issue', async () => {
    const { m, issue } = await world();
    as(m, 'outsider');
    await expect(
      updateIssue(m.ctx, {
        issueId: issue.id,
        teamId: issue.teamId,
        title: 'New title',
        addLabelIds: [],
        removeLabelIds: [],
      }),
    ).resolves.toMatchObject({ row: { title: 'New title' } });
  });

  it('skips the issue in a bulk change, with the same words', async () => {
    const { m, issue } = await world();
    as(m, 'outsider');
    const done = await applyBulkUpdate(m.ctx, [item(m, issue, m.status(m.eng, 'Todo').id)]);
    expect(done.updated).toEqual([]);
    expect(done.skipped.map((s) => [s.error.code, s.error.message])).toEqual([
      ['FORBIDDEN', REFUSAL],
    ]);
  });

  it('records the outcome in a bulk change too', async () => {
    const { m, issue } = await world();
    as(m, 'member');
    await applyBulkUpdate(m.ctx, [item(m, issue, m.status(m.eng, 'Canceled').id)]);
    expect(m.events.at(-1)).toMatchObject({
      type: 'issue.triaged',
      data: { outcome: 'declined' },
    });
  });
});
