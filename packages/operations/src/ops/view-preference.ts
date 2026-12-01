/**
 * `viewPreference.set` and `viewPreference.reset` (SPEC-021 §3.6, §4.3, §6; PLAN-021 S5): the
 * user's own display for a team tab, a custom view, a My issues tab or a label page. The rows are
 * the actor's own, synced only in `user:<id>`; no operation returns one, so both answer `{}`
 * (SPEC-021 §4.4 item 5: a key never reads a preference back).
 *
 * **The target is one object, not a union.** SPEC-021 §6 writes it as `{team, tab} | {view} |
 * {myIssues} | {label}`. The executor resolves references only in object properties, never in a
 * union (`refs/plan.ts`), so the same wire shapes are one object with optional fields and a check
 * that exactly one target is named. Every JSON the spec accepts is accepted here, and no other.
 *
 * Both are optimistic. The input has no `id`, so the new row's real id is the server's; the
 * overlay uses a stand-in (`placeholderPreferenceId`) until the server's row arrives.
 */
import { LabelRef, TeamRef, ViewRef, ViewStateSchema } from '@surface/domain';
import {
  MY_ISSUES_TABS,
  placeholderPreferenceId,
  preferenceColumns,
  preferencesToEvict,
  TEAM_PREFERENCE_TABS,
  type PreferenceKey,
} from '@surface/domain/model';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';

/** The target fields as the schema parses them: exactly one of the four is named. */
const TargetSchema = z
  .strictObject({
    team: TeamRef.optional(),
    /** With `team`: `all`, `active` or `backlog`. */
    tab: z.enum(TEAM_PREFERENCE_TABS).optional(),
    view: ViewRef.optional(),
    /** SPEC-023's names, `assigned` or `created`. */
    myIssues: z.enum(MY_ISSUES_TABS).optional(),
    /** A label page; a label group too. */
    label: LabelRef.optional(),
  })
  .superRefine((target, ctx) => {
    const named = [
      target.team !== undefined,
      target.view !== undefined,
      target.myIssues !== undefined,
      target.label !== undefined,
    ].filter(Boolean).length;
    if (named !== 1) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Name one target: {team, tab}, {view}, {myIssues} or {label}. For example {team: "ENG", tab: "all"}.',
      });
      return;
    }
    if (target.team !== undefined && target.tab === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['tab'],
        message: 'A team target needs tab: all, active or backlog.',
      });
    }
    if (target.team === undefined && target.tab !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['tab'],
        message: 'Only a team target has a tab. Remove it, or name a team.',
      });
    }
  });

type Target = z.output<typeof TargetSchema>;

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

/**
 * The key a target names, from what the replica holds, or `undefined` when the replica can't
 * resolve a reference (the server decides then: it also sees what the replica doesn't). A view
 * given by name resolves only once the client maps `ViewRef` to its model (PLAN-021 S7a adds
 * `ViewRef: 'CustomView'` to `sync-client/src/refs.ts`); by id it resolves already.
 */
export function preferenceKeyOf(store: OptimisticStore, target: Target): PreferenceKey | undefined {
  if (target.team !== undefined) {
    const teamId = text(store.get('Team', target.team), 'id');
    return teamId === undefined || target.tab === undefined
      ? undefined
      : { target: 'team', teamId, tab: target.tab };
  }
  if (target.view !== undefined) {
    const viewId = text(store.get('CustomView', target.view), 'id');
    return viewId === undefined ? undefined : { target: 'view', viewId };
  }
  if (target.label !== undefined) {
    const labelId = text(store.get('Label', target.label), 'id');
    return labelId === undefined ? undefined : { target: 'label', labelId };
  }
  return target.myIssues === undefined ? undefined : { target: 'myIssues', tab: target.myIssues };
}

function findPreference(store: OptimisticStore, me: string, key: PreferenceKey) {
  return store.find('ViewPreference', { userId: me, ...preferenceColumns(key) })[0];
}

export const viewPreferenceSet = defineOperation({
  name: 'viewPreference.set',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Save your own display options for a view',
  description:
    'Saves your personal display (layout, grouping, ordering, properties, hidden columns) for a team tab ({team, tab}), a custom view ({view}), a My issues tab ({myIssues: assigned or created}) or a label page ({label}). It replaces your earlier display for that target and syncs to your devices. You keep at most 500: saving one more removes your least recently updated. Returns {}.',
  keywords: ['save display options', 'personal display', 'view preference', 'remember layout'],
  input: z.object({
    target: TargetSchema,
    /** A full view state (SPEC-021 §3.6 item 5), checked against SPEC-020 §4.1. */
    display: ViewStateSchema,
  }),
  output: z.object({}),
  // Anyone signed in, for their own rows only: the handler writes the actor's rows.
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    {
      target: { team: 'ENG', tab: 'all' },
      display: {
        version: 1,
        layout: 'board',
        grouping: 'status',
        subGrouping: 'none',
        ordering: { field: 'updatedAt', reversed: false },
        completedIssues: 'all',
        showEmptyGroups: { list: false, board: true },
        showSubIssues: true,
        groupCount: 'issues',
        properties: ['priority', 'status'],
        hiddenColumns: {},
      },
    },
  ],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    const key = preferenceKeyOf(store, input.target);
    if (key === undefined) return;
    const at = store.now.toISOString();
    const existing = findPreference(store, me, key);
    const existingId = text(existing, 'id');
    if (existingId !== undefined) {
      // Updating a row that exists pushes nothing out (SPEC-021 §4.3).
      store.patch('ViewPreference', existingId, { display: input.display, updatedAt: at });
      return;
    }
    const id = placeholderPreferenceId(me, key);
    store.insert('ViewPreference', {
      id,
      userId: me,
      ...preferenceColumns(key),
      display: input.display,
      createdAt: at,
      updatedAt: at,
    });
    // The cap, the way the handler does it (AC-31): the oldest by `updatedAt`, then id, among the
    // user's other rows. The row just saved is never one of them.
    const others = store.find('ViewPreference', { userId: me }).flatMap((row) => {
      const otherId = text(row, 'id');
      const updatedAt = text(row, 'updatedAt');
      return otherId === undefined || otherId === id || updatedAt === undefined
        ? []
        : [{ id: otherId, updatedAt }];
    });
    for (const gone of preferencesToEvict(others)) store.remove('ViewPreference', gone);
  },
});

export const viewPreferenceReset = defineOperation({
  name: 'viewPreference.reset',
  kind: 'mutation',
  domain: 'personal',
  summary: 'Reset your display options for a view to its default',
  description:
    'Deletes your personal display for a team tab ({team, tab}), a custom view ({view}), a My issues tab ({myIssues}) or a label page ({label}), so you see the default again. Resetting a target you have no display for succeeds and changes nothing. The target must be one you can see. Returns {}.',
  keywords: ['reset display options', 'reset to default', 'clear personal display', 'reset view'],
  input: z.object({ target: TargetSchema }),
  output: z.object({}),
  permission: (p) => p.any(),
  // It drops only the actor's own display, which they can set again: not a destructive operation
  // in the registry's sense (SPEC-003 §11 rule 5), like `draft.discard`.
  destructive: false,
  examples: [{ target: { team: 'ENG', tab: 'all' } }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    const key = preferenceKeyOf(store, input.target);
    if (key === undefined) return;
    const id = text(findPreference(store, me, key), 'id');
    if (id !== undefined) store.remove('ViewPreference', id);
  },
});
