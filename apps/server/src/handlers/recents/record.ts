// `recent.record` (SPEC-023 §4.5, §6; PLAN-023 S10).
import { recentColumns, recentOverflow, type RecentKey } from '@surface/domain/model';
import { recentRecord } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { recents } from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { lockOwnerAndTarget, targetLockAccess, type LockTarget } from '../personal/lock-target.js';
import { resolved } from '../teams/shared.js';
import { recentOwner } from './owner.js';

export default handler(recentRecord, async (ctx, input) => {
  const userId = recentOwner(ctx.actor);
  const { target } = input;
  let key: RecentKey;
  let lock: LockTarget = { kind: 'user' };
  let notFound = (): Error => new Error('This target is never deleted');
  if (target.issue !== undefined) {
    const sent = target.issue;
    const id = resolved(ctx.refs['target.issue'], 'target.issue').id;
    key = { target: 'issue', issueId: id };
    lock = { kind: 'issue', id };
    notFound = () => refNotFound('IssueRef', sent, ['target', 'issue']);
  } else if (target.user !== undefined) {
    key = { target: 'user', targetUserId: resolved(ctx.refs['target.user'], 'target.user').id };
  } else if (target.command !== undefined) {
    key = { target: 'command', commandId: target.command };
  } else {
    throw new Error('A recent target named nothing');
  }
  // The owner's lock comes first, so the upsert and the cap are read under it.
  await lockOwnerAndTarget(targetLockAccess(ctx), { actor: ctx.actor, userId }, lock, notFound);

  const now = ctx.now();
  const rows = await ctx.tx
    .select()
    .from(recents)
    .where(and(eq(recents.userId, userId)));
  const c = recentColumns(key);
  const existing = rows.find(
    (row) =>
      row.target === c.target &&
      row.issueId === c.issueId &&
      row.targetUserId === c.targetUserId &&
      row.commandId === c.commandId,
  );
  if (existing !== undefined) {
    await ctx.repo.update('Recent', existing.id, { openedAt: now });
    return { recent: { id: existing.id } };
  }
  const id = input.id ?? uuidv7();
  await ctx.repo.insert('Recent', { id, userId, ...c, openedAt: now });
  const after = [...rows, { id, target: c.target, openedAt: now }];
  for (const gone of recentOverflow(after, c.target, id)) await ctx.repo.purge('Recent', gone);
  return { recent: { id } };
});
