import { CYCLE_STATES, defineFilterFields, type Filter } from '@surface/domain';
import { cycleList } from '@surface/operations';
import { sql } from 'drizzle-orm';
import { cycles } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { defineFilterModel } from '../../executor/filter-sql.js';
import { defineListModel } from '../../executor/list.js';
import { resolved } from '../teams/shared.js';
import { cycleOutput } from './core.js';

export const cycleListModel = defineListModel({
  table: cycles,
  filter: defineFilterModel({
    fields: defineFilterFields({
      teamId: { type: 'ref' },
      number: { type: 'number' },
      name: { type: 'text' },
      state: { type: 'enum', values: CYCLE_STATES },
      startsAt: { type: 'instant' },
      endsAt: { type: 'instant' },
      completedAt: { type: 'instant' },
    }),
    columns: () => ({
      teamId: sql`${cycles.teamId}`,
      number: sql`${cycles.number}`,
      name: sql`${cycles.name}`,
      state: sql`${cycles.state}`,
      startsAt: sql`${cycles.startsAt}`,
      endsAt: sql`${cycles.endsAt}`,
      completedAt: sql`${cycles.completedAt}`,
    }),
  }),
  order: { number: 'number', startsAt: 'instant', endsAt: 'instant' },
  defaultOrder: { field: 'number', direction: 'asc' },
  teamColumn: 'teamId',
});

export default handler(cycleList, async (ctx, input) => {
  const team: Filter = {
    field: 'teamId',
    op: 'eq',
    value: resolved(ctx.refs['team'], 'team').id,
  };
  const filter: Filter = { and: [team, ...(input.filter === undefined ? [] : [input.filter])] };
  const page = await ctx.query.list(cycleListModel, { ...input, filter });
  return { ...page, nodes: page.nodes.map(cycleOutput) };
});
