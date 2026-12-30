/**
 * `issue.lookup` (SPEC-040 §6, AC-16; PLAN-040 S4). One statement with the actor's sync groups, an
 * API key's teams and `deleted_at IS NULL` in SQL, so an invisible, deleted or unknown id is not a
 * row and nothing downstream can tell them apart. Archived issues are answered.
 */
import { issueLookup } from '@surface/operations';
import { and, inArray } from 'drizzle-orm';
import { issues } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { issueOutputsWithoutReactions } from './access.js';
import { issueListModel } from './list-model.js';

export default handler(issueLookup, async (ctx, input) => {
  const ids = [...new Set(input.issues.map((id) => id.toLowerCase()))];
  const visible = await ctx.query.where(issueListModel, { includeArchived: true });
  const rows = await ctx.tx
    .select()
    .from(issues)
    .where(and(visible, inArray(issues.id, ids)));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = ids.flatMap((id) => {
    const row = byId.get(id);
    return row === undefined ? [] : [row];
  });
  return { issues: await issueOutputsWithoutReactions(ctx, ordered) };
});
