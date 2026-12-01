import { defineFilterFields, type Actor, type Filter } from '@surface/domain';
import { VIEW_SCOPES } from '@surface/domain/model';
import { viewList } from '@surface/operations';
import { sql } from 'drizzle-orm';
import { customViews } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { defineFilterModel } from '../../executor/filter-sql.js';
import { defineListModel } from '../../executor/list.js';
import { resolved } from '../teams/shared.js';
import { viewConditions, viewOutputs } from './access.js';

const fields = defineFilterFields({
  name: { type: 'text' },
  scope: { type: 'enum', values: VIEW_SCOPES },
  teamId: { type: 'ref' },
  ownerId: { type: 'ref' },
  createdAt: { type: 'instant' },
  updatedAt: { type: 'instant' },
});

/**
 * The list model of one actor. `teamColumn` is null because a key limited to some teams still
 * reads workspace views (SPEC-021 §5.2); `scope` adds the rest of the rule (`viewConditions`: no
 * personal view that isn't the actor's own, none at all for a limited key, and a limited key's
 * teams) to the sync groups the list always applies. It runs before filters, ordering, cursors and
 * limits, so a hidden view changes none of them: its name, id and position never show, and
 * `hasNextPage` and the cursors come from visible views only. The list has no `totalCount`
 * (SPEC-021 §6 gives no `withTotal`).
 */
export function viewListModel(actor: Actor) {
  return defineListModel({
    table: customViews,
    filter: defineFilterModel({
      fields,
      columns: () => ({
        name: sql`${customViews.name}`,
        scope: sql`${customViews.scope}`,
        teamId: sql`${customViews.teamId}`,
        ownerId: sql`${customViews.ownerId}`,
        createdAt: sql`${customViews.createdAt}`,
        updatedAt: sql`${customViews.updatedAt}`,
      }),
    }),
    order: { name: 'text', createdAt: 'instant', updatedAt: 'instant' },
    // SPEC-021 §4.1: views are listed by name.
    defaultOrder: { field: 'name', direction: 'asc' },
    teamColumn: null,
    scope: () => viewConditions(actor) ?? sql`TRUE`,
  });
}

export default handler(viewList, async (ctx, input) => {
  const conditions: Filter[] = [];
  if (input.scope !== undefined) conditions.push({ field: 'scope', op: 'eq', value: input.scope });
  if (input.team !== undefined) {
    conditions.push({
      field: 'teamId',
      op: 'eq',
      value: resolved(ctx.refs['team'], 'team').id,
    });
  }
  if (input.filter !== undefined) conditions.push(input.filter);
  const filter: Filter | undefined = conditions.length === 0 ? undefined : { and: conditions };
  const page = await ctx.query.list(viewListModel(ctx.actor), {
    ...input,
    ...(filter === undefined ? {} : { filter }),
  });
  return { ...page, nodes: await viewOutputs(ctx, page.nodes) };
});
