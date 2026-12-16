import { cycleTick } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { tickTeam } from './core.js';

export default handler(cycleTick, async (ctx) => ({
  more: await tickTeam(ctx, resolved(ctx.refs['team'], 'team').id),
}));
