import { cycleList } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { cycleOutput, teamCycles } from './core.js';

export default handler(cycleList, async (ctx) => {
  const rows = await teamCycles(ctx, resolved(ctx.refs['team'], 'team').id);
  return { cycles: rows.map(cycleOutput) };
});
