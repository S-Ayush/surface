import { issueBulkDelete } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { addSkips, applyBulkDelete, lifecycleItems } from './bulk-lifecycle.js';
import { lifecycleContext } from './lifecycle-access.js';

/** SPEC-022 §4.2, PLAN-022 S11: `issue.delete` over a chunk, each issue judged on its own. */
export default handler(issueBulkDelete, async (ctx, input) => {
  const first = lifecycleItems(input.issues, ctx.elementRefs('issues'));
  const done = await applyBulkDelete(lifecycleContext(ctx), first.items);
  const skipped = [...first.skipped, ...done.skipped];
  addSkips(ctx, skipped);
  // Counts only, never ids (SPEC-022 §10).
  ctx.log.info({ deleted: done.deleted.length, skipped: skipped.length }, 'issue.bulkDelete');
  return { deleted: done.deleted };
});
