// PLAN-042 S2, SPEC-042 §4.4, E-5: a new comment ends a triage snooze, in its transaction.
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createComment } from '../src/handlers/comments/core.js';
import { memoryComments, NOW } from './support/memory-comments.js';

async function comment(snoozedUntil: Date | null) {
  const m = memoryComments();
  const updateWhere = vi.fn(() => Promise.resolve([m.issue.id]));
  const ctx = m.ctx();
  const lockIssue = ctx.access.lockIssue.bind(ctx.access);
  await createComment(
    {
      ...ctx,
      repo: { ...ctx.repo, updateWhere },
      access: {
        ...ctx.access,
        lockIssue: async (id, mode) => ({ ...(await lockIssue(id, mode)), snoozedUntil }),
      },
    },
    { id: randomUUID(), issueId: m.issue.id, body: 'Still happening' },
  );
  return { updateWhere, issue: m.issue.id };
}

describe('comment.create on a snoozed issue', () => {
  it('ends the snooze without moving updatedAt', async () => {
    const { updateWhere, issue } = await comment(new Date(NOW.getTime() + 3_600_000));
    expect(updateWhere).toHaveBeenCalledWith(
      'Issue',
      [issue],
      { snoozedUntil: null },
      { touchUpdatedAt: false },
    );
  });

  it('writes nothing to an issue that is not snoozed', async () => {
    const { updateWhere } = await comment(null);
    expect(updateWhere).not.toHaveBeenCalled();
  });
});
