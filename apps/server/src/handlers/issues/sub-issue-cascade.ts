/**
 * What `issue.delete` and `issue.restore` do to sub-issues (SPEC-030 §6): the descendants the
 * actor can see go with the issue and come back with it; the ones it can't see are detached.
 * Run under the `issue-tree` lock, which the handler takes before any row lock.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { issues } from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { visibleTo } from '../../executor/list.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import { writeLifecycleHistory } from '../../issues/lifecycle.js';

export async function deleteSubIssues(ctx: HandlerContext, rootId: string): Promise<void> {
  const { rows } = await ctx.tx.execute<{ id: string }>(sql`
    WITH RECURSIVE down(id, depth) AS (
      SELECT id, 1 FROM issues WHERE parent_id = ${rootId}::uuid
      UNION ALL
      SELECT i.id, down.depth + 1 FROM issues i JOIN down ON i.parent_id = down.id
       WHERE down.depth < 64
    )
    SELECT id FROM down`);
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  const live = await ctx.tx
    .select({ id: issues.id })
    .from(issues)
    .where(and(inArray(issues.id, ids), isNull(issues.deletedAt)))
    .orderBy(asc(issues.id))
    .for('update');
  if (live.length === 0) return;
  const liveIds = live.map((row) => row.id);
  const visible = new Set(
    (
      await ctx.tx
        .select({ id: issues.id })
        .from(issues)
        .where(
          and(inArray(issues.id, liveIds), visibleTo(ctx.actor, issues.syncGroups, issues.teamId)),
        )
    ).map((row) => row.id),
  );
  const hidden = liveIds.filter((id) => !visible.has(id));
  if (hidden.length > 0) {
    await ctx.repo.updateWhere(
      'Issue',
      hidden,
      { parentId: null, subIssueSortOrder: null },
      { touchUpdatedAt: false },
    );
  }
  for (const id of visible) {
    const row = await ctx.repo.update('Issue', id, {
      deletedAt: ctx.now(),
      deletedById: ctx.actor.userId ?? null,
      deletedWithId: rootId,
    });
    await writeLifecycleHistory(ctx, 'deleted', row);
    await refreshSourceOpen(ctx, id);
    ctx.emit({ type: 'issue.deleted', subject: { type: 'issue', id } });
  }
}

export async function restoreSubIssues(ctx: HandlerContext, rootId: string): Promise<void> {
  const held = await ctx.tx
    .select({ id: issues.id })
    .from(issues)
    .where(eq(issues.deletedWithId, rootId))
    .orderBy(asc(issues.id))
    .for('update');
  for (const { id } of held) {
    const row = await ctx.repo.update('Issue', id, {
      deletedAt: null,
      deletedById: null,
      deletedWithId: null,
    });
    await writeLifecycleHistory(ctx, 'restored', row);
    await refreshSourceOpen(ctx, id);
    ctx.emit({ type: 'issue.restored', subject: { type: 'issue', id } });
  }
}
