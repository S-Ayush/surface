import { defineFilterFields, type Filter } from '@surface/domain';
import { templateList } from '@surface/operations';
import { sql } from 'drizzle-orm';
import { templates } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { defineFilterModel } from '../../executor/filter-sql.js';
import { defineListModel } from '../../executor/list.js';
import { resolved } from '../teams/shared.js';
import { templateOutputs } from './access.js';

/** `template.list`: by name. The sync groups and the key's teams hide the rest (SPEC-044 §5). */
export const templateListModel = defineListModel({
  table: templates,
  filter: defineFilterModel({
    fields: defineFilterFields({
      teamId: { type: 'ref' },
      name: { type: 'text' },
      createdAt: { type: 'instant' },
    }),
    columns: () => ({
      teamId: sql`${templates.teamId}`,
      name: sql`${templates.name}`,
      createdAt: sql`${templates.createdAt}`,
    }),
  }),
  order: { name: 'text', createdAt: 'instant' },
  defaultOrder: { field: 'name', direction: 'asc' },
  teamColumn: 'teamId',
});

export default handler(templateList, async (ctx, input) => {
  const conditions: Filter[] = [];
  if (input.team !== undefined) {
    conditions.push({ field: 'teamId', op: 'eq', value: resolved(ctx.refs['team'], 'team').id });
  }
  if (input.filter !== undefined) conditions.push(input.filter);
  const page = await ctx.query.list(templateListModel, {
    ...input,
    ...(conditions.length === 0 ? {} : { filter: { and: conditions } }),
  });
  return { ...page, nodes: await templateOutputs(ctx, page.nodes) };
});
