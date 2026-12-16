import { cycleGet } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { cycles } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { refNotFound } from '../../executor/refs/sources.js';
import { resolved } from '../teams/shared.js';
import { cycleOutput } from './core.js';

export default handler(cycleGet, async (ctx, input) => {
  const [row] = await ctx.tx
    .select()
    .from(cycles)
    .where(eq(cycles.id, resolved(ctx.refs['cycle'], 'cycle').id));
  if (row === undefined) throw refNotFound('CycleRef', String(input.cycle), ['cycle']);
  return cycleOutput(row);
});
