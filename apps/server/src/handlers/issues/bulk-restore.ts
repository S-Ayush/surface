import { issueBulkRestore } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { addSkips, applyBulkRestore, lifecycleItems } from './bulk-lifecycle.js';
import { lifecycleContext } from './lifecycle-access.js';

/** SPEC-022 §4.2, PLAN-022 S11: `issue.restore` over a chunk, each issue judged on its own. */
export default handler(issueBulkRestore, async (ctx, input) => {
  const first = lifecycleItems(input.issues, ctx.elementRefs('issues'));
  const done = await applyBulkRestore(lifecycleContext(ctx), first.items);
  const skipped = [...first.skipped, ...done.skipped];
  addSkips(ctx, skipped);
  ctx.log.info({ restored: done.restored.length, skipped: skipped.length }, 'issue.bulkRestore');
  return { restored: done.restored };
});
