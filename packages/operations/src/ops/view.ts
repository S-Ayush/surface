/**
 * View operations, read side (SPEC-021 §6; PLAN-021 S4): `view.get` and `view.list`. The writes
 * (`view.create`, `.update`, `.delete`, `.setDefaultDisplay`) come in S7a, S7b and S8, in this file.
 *
 * A view is visible by its scope (SPEC-021 §3.4 item 1, §5.2): a workspace view to everyone, a
 * team view to those who see its team, a personal view to its owner alone. A view the caller
 * can't see is `NOT_FOUND`, answered exactly like an unknown id, and `view.list` leaves it out. An
 * API key limited to some teams reads workspace views and its teams' views, and never a personal
 * view, its owner's own included (SPEC-021 §5.2, E19). Both are queries: nothing here is
 * `optimistic`.
 */
import { FilterSchema, TeamRef, ViewRef, ViewStateSchema } from '@surface/domain';
import { VIEW_MODELS, VIEW_SCOPES } from '@surface/domain/model';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import { Timestamp } from './shared.js';

/** `ViewOutput` (SPEC-021 §6). */
export const ViewSchema = z.object({
  id: z.uuid(),
  model: z.enum(VIEW_MODELS),
  name: z.string(),
  description: z.string(),
  /** A Lucide icon name or one emoji; null for none. */
  icon: z.string().nullable(),
  /** A preset swatch or `#rrggbb`; null for none. */
  color: z.string().nullable(),
  scope: z.enum(VIEW_SCOPES),
  /** The team of a team view; null for a workspace or personal view. */
  team: z.object({ id: z.uuid(), key: z.string(), name: z.string() }).nullable(),
  owner: z.object({ id: z.uuid(), name: z.string() }),
  /** Relative values (`me`, `-P7D`) are stored and returned as written. */
  filters: FilterSchema,
  display: ViewStateSchema,
  /** Absolute link to `/view/:id/<slug>`. */
  url: z.string(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

export const viewGet = defineOperation({
  name: 'view.get',
  kind: 'query',
  domain: 'view',
  summary: 'Get a custom view',
  description:
    'Returns one custom view: its name, scope, team, owner, filters, display options and link. Accepts a view id or an exact view name. A view the caller cannot see is reported as not found, the same as one that does not exist. Pass its filters to issue.list to get the view’s issues.',
  keywords: ['get view', 'saved view', 'custom view', 'view filters'],
  input: z.object({ view: ViewRef }),
  output: ViewSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ view: 'Open bugs' }],
});

export const viewList = defineOperation({
  name: 'view.list',
  kind: 'query',
  domain: 'view',
  summary: 'List custom views',
  description:
    'Lists the custom views the caller can see, by name: workspace views, the views of teams the caller can see, and the caller’s own personal views. Filter by scope or team; sort by name, createdAt or updatedAt. An API key limited to some teams sees workspace views and those teams’ views, and no personal views.',
  keywords: ['list views', 'saved views', 'custom views', 'what views exist'],
  input: z.object({
    ...listInput,
    scope: z.enum(VIEW_SCOPES).optional(),
    team: TeamRef.optional(),
  }),
  output: connectionOf(ViewSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}, { scope: 'workspace' }, { team: 'ENG' }],
});
