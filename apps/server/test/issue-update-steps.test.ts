// PLAN-022 S9a, first commit: the CHARACTERIZATION of `updateIssue` before it is split into the
// four shared steps (key locks, issue lock, `checkUpdate`, `writeUpdate`). It pins what a single
// `issue.update` does today, on the in-memory workspace whose access records its calls: the lock
// order (SPEC-011 §4.8), the order of the refusals (SPEC-011 AC-23, E8, E12, E19, E22), the no-op,
// and the history and events of a real change. The refactor keeps every line green; none of these
// expectations is changed by it. It was written and run against the code as it was after
// PLAN-020 S9, and run again after the split.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  createIssue,
  LABEL_GONE,
  STATUS_GONE,
  updateIssue,
  type IssueRow,
  type UpdateIssueInput,
} from '../src/handlers/issues/core.js';
import { ADA_ID, memoryIssues, NOW, type MemoryIssues } from './support/memory-issues.js';

async function create(m: MemoryIssues, extra: { estimate?: number | null } = {}) {
  return createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: extra.estimate ?? null,
    dueDate: null,
    creatorId: ADA_ID,
  });
}

function update(m: MemoryIssues, issue: IssueRow, extra: Partial<UpdateIssueInput> = {}) {
  return updateIssue(m.ctx, {
    issueId: issue.id,
    teamId: issue.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    ...extra,
  });
}

async function failure(run: Promise<unknown>): Promise<SurfaceError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof SurfaceError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** A workspace with one live ENG issue, and the records cleared. */
async function workspace(extra: { estimate?: number | null } = {}) {
  const m = memoryIssues();
  const issue = await create(m, extra);
  for (const list of [m.calls, m.writes, m.events, m.lockModes]) list.length = 0;
  m.historyRows.length = 0;
  return { m, issue };
}

describe('single issue.update: lock order (SPEC-011 §4.8)', () => {
  it('reads the team, locks the status, then the labels in ascending id, then the issue, in that order', async () => {
    const { m, issue } = await workspace();
    const bug = m.addLabel({ name: 'Bug' });
    const ux = m.addLabel({ name: 'UX', exclusive: false });
    const labels = [bug, ux].sort((a, b) => (a.id < b.id ? -1 : 1));
    await update(m, issue, {
      statusId: m.status(m.eng, 'In Progress').id,
      addLabelIds: [ux.id, bug.id],
    });
    const lockCalls = m.calls.filter((c) =>
      /^(readTeam|shareStatus|shareLabels|lockIssue|lockOrder)/.test(c),
    );
    expect(lockCalls).toEqual([
      'readTeam',
      'shareStatus:In Progress',
      `shareLabels:${labels.map((l) => l.name).join(',')}`,
      'lockIssue',
    ]);
    expect(m.lockModes).toEqual(['edit']);
  });

  it('takes no key lock after the issue lock, and never the order lock without a position', async () => {
    const { m, issue } = await workspace();
    const bug = m.addLabel({ name: 'Bug' });
    await update(m, issue, { statusId: m.status(m.eng, 'Done').id, addLabelIds: [bug.id] });
    const afterIssue = m.calls.slice(m.calls.indexOf('lockIssue') + 1);
    expect(afterIssue.filter((c) => c.startsWith('share'))).toEqual([]);
    expect(m.calls).not.toContain('lockOrder');
  });

  it('locks only what the edit sets: no status or label lock for a title change', async () => {
    const { m, issue } = await workspace();
    await update(m, issue, { title: 'Fix the login' });
    expect(m.calls.filter((c) => c.startsWith('share'))).toEqual([]);
    expect(m.calls.slice(0, 2)).toEqual(['readTeam', 'lockIssue']);
  });

  it('writes after every lock: the first write comes after the issue lock', async () => {
    const { m, issue } = await workspace();
    await update(m, issue, { priority: 2 });
    expect(m.calls.indexOf('lockIssue')).toBeGreaterThanOrEqual(0);
    expect(m.writes.map((w) => w.action)).toEqual(['update', 'insert']);
  });
});

describe('single issue.update: the order of the refusals', () => {
  it('re-reads the status and the labels under their locks first: a deleted one is CONFLICT before the issue is looked at (E19, E22)', async () => {
    const { m, issue } = await workspace();
    m.issues.set(issue.id, { ...issue, archivedAt: NOW });
    const goneStatus = await failure(update(m, issue, { statusId: randomUUID() }));
    expect([goneStatus.code, goneStatus.message]).toEqual(['CONFLICT', STATUS_GONE]);
    const goneLabel = await failure(update(m, issue, { addLabelIds: [randomUUID()] }));
    expect([goneLabel.code, goneLabel.message]).toEqual(['CONFLICT', LABEL_GONE]);
    // The issue was never locked: the refusal came first.
    expect(m.calls).not.toContain('lockIssue');
  });

  it('refuses an archived or deleted issue before any input check, even a no-op (AC-23)', async () => {
    for (const state of [{ archivedAt: NOW }, { deletedAt: NOW }]) {
      const { m, issue } = await workspace();
      m.issues.set(issue.id, { ...issue, ...state });
      const bug = m.addLabel({ name: 'Bug' });
      for (const extra of [
        {},
        { statusId: m.status(m.eng, 'Triage').id },
        { addLabelIds: [bug.id], removeLabelIds: [bug.id] },
        { priority: issue.priority },
      ]) {
        const error = await failure(update(m, issue, extra));
        expect(error.code).toBe('CONFLICT');
        expect(error.message).toMatch(/ENG-1 (is archived|was deleted)\. Restore it to edit it\./);
      }
      expect(m.writes).toEqual([]);
    }
  });

  it('checks, in order: the issue moved to another team, the status, both lists, the labels, the estimate', async () => {
    const { m, issue } = await workspace({ estimate: null });
    const bug = m.addLabel({ name: 'Bug' });
    const archivedLabel = m.addLabel({ name: 'Old', archivedAt: NOW });
    const triage = m.status(m.eng, 'Triage').id;
    const message = async (extra: Partial<UpdateIssueInput>, teamId = issue.teamId) =>
      (await failure(updateIssue(m.ctx, { ...baseInput(issue, teamId), ...extra }))).message;

    // 1. The team the executor resolved is not the issue's: before the status check.
    expect(await message({ statusId: triage }, m.des.id)).toBe(
      'This issue moved to another team. Reload and try again.',
    );
    // 2. The status, before both-lists, labels and estimate.
    const everything = {
      statusId: triage,
      addLabelIds: [bug.id, archivedLabel.id],
      removeLabelIds: [bug.id],
      estimate: 3,
    };
    expect(await message(everything)).toBe(
      'Triage is off for ENG. Turn it on in team settings, or pick another status.',
    );
    // 3. Both lists, before the labels and the estimate.
    const noStatus = { ...everything, statusId: undefined };
    expect(await message(noStatus)).toBe("A label can't be in both addLabels and removeLabels.");
    // 4. The labels, before the estimate.
    const labelError = await message({ addLabelIds: [archivedLabel.id], estimate: 3 });
    expect(labelError).not.toMatch(/estimate/i);
    // 5. The estimate last.
    expect(await message({ estimate: 3 })).toBe(
      "ENG doesn't use estimates. Turn them on in team settings, or leave the estimate empty.",
    );
    expect(m.writes).toEqual([]);
  });
});

function baseInput(issue: IssueRow, teamId: string): UpdateIssueInput {
  return { issueId: issue.id, teamId, addLabelIds: [], removeLabelIds: [] };
}

describe('single issue.update: a change that changes nothing (E12, E8)', () => {
  it('writes, logs and emits nothing, and returns the issue and an empty change set', async () => {
    const { m, issue } = await workspace();
    const result = await update(m, issue, { title: issue.title, priority: issue.priority });
    expect(result.changes).toEqual({});
    expect(result.row.id).toBe(issue.id);
    expect(m.writes).toEqual([]);
    expect(m.historyRows).toEqual([]);
    expect(m.events).toEqual([]);
    // It still locked the issue: a no-op on an archived issue is refused (AC-23, above).
    expect(m.calls).toContain('lockIssue');
  });

  it('checks the estimate only when it changes', async () => {
    const { m, issue } = await workspace({ estimate: null });
    m.setEstimates(m.eng, { estimateScale: 'fibonacci' });
    const held = { ...issue, estimate: 4 };
    m.issues.set(issue.id, held);
    // 4 is off the Fibonacci scale, but it is not changed: allowed, and a no-op.
    expect((await update(m, held, { estimate: 4 })).changes).toEqual({});
    expect((await update(m, held, { priority: 2 })).row.estimate).toBe(4);
    // Changing it checks it.
    expect((await failure(update(m, held, { estimate: 4.5 }))).code).toBe('INVALID_INPUT');
  });
});

describe('single issue.update: history and events of a change', () => {
  it('writes the issue patch first and then one history entry, and emits one issue.updated with the change', async () => {
    const { m, issue } = await workspace();
    m.at(new Date('2026-11-13T12:00:00.000Z'));
    const status = m.status(m.eng, 'In Progress');
    const result = await update(m, issue, { statusId: status.id, priority: 2 });
    expect(Object.keys(result.changes).sort()).toEqual(['priority', 'statusId']);
    expect(m.writes.map((w) => [w.action, w.model ?? 'Issue'])).toEqual([
      ['update', 'Issue'],
      ['insert', 'IssueHistory'],
    ]);
    // The patch carries only what changed, plus the side effects of the new category (§4.6).
    expect([...(m.writes[0]?.fields ?? [])].sort()).toEqual(['priority', 'startedAt', 'statusId']);
    expect(m.historyRows).toHaveLength(1);
    expect(m.events).toHaveLength(1);
    expect(m.events[0]).toMatchObject({
      type: 'issue.updated',
      subject: { type: 'issue', id: issue.id },
      changes: result.changes,
    });
    expect(result.row).toMatchObject({ statusId: status.id, priority: 2 });
  });

  it('adds and removes labels in one write, replacing a label of the same exclusive group (D20)', async () => {
    const { m, issue } = await workspace();
    m.at(new Date('2026-11-13T12:00:00.000Z'));
    const group = m.addLabel({ name: 'Area', isGroup: true });
    const front = m.addLabel({ name: 'Front', parentId: group.id });
    const back = m.addLabel({ name: 'Back', parentId: group.id });
    await update(m, issue, { addLabelIds: [front.id] });
    await update(m, m.issues.get(issue.id) ?? issue, { addLabelIds: [back.id] });
    expect(m.issues.get(issue.id)?.labelIds).toEqual([back.id]);
  });
});
