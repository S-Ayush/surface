import { viewGet } from '@surface/operations';
import { and, eq } from 'drizzle-orm';
import { customViews } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { resolved } from '../teams/shared.js';
import { viewOutputs, viewVisibleSql } from './access.js';

/**
 * `view.get` (SPEC-021 §6). The executor resolved `ViewRef` among the views the actor can see
 * (`lookupView`); the row is read again under the same rule (`viewVisibleSql`), so a view that
 * isn't visible is the same `NOT_FOUND` as an unknown id however it got here.
 */
export default handler(viewGet, async (ctx, input) => {
  const ref = resolved(ctx.refs['view'], 'view');
  const [row] = await ctx.tx
    .select()
    .from(customViews)
    .where(and(eq(customViews.id, ref.id), viewVisibleSql(ctx.actor)))
    .limit(1);
  if (row === undefined) throw refNotFound('ViewRef', input.view, ['view']);
  const [output] = await viewOutputs(ctx, [row]);
  if (output === undefined) throw new Error('view.get produced no output');
  return output;
});
