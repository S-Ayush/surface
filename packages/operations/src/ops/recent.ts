/**
 * `recent.record` and `recent.remove` (SPEC-023 §4.5, §6; PLAN-023 S10): what the actor opened or
 * ran lately. The rows are synced only in `user:<id>` and hold ids, never text. Not undoable.
 */
import { IssueRef, orAbsent, RecentRef, UserRefIncludingInactive } from '@surface/domain';
import {
  RECENT_COMMAND_ID_MAX,
  RECENT_COMMAND_ID_PATTERN,
  recentColumns,
  recentOverflow,
  type RecentKey,
} from '@surface/domain/model';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';

/** One object with optional fields, not a union: references resolve only in object properties. */
const TargetSchema = z
  .strictObject({
    issue: IssueRef.optional(),
    user: UserRefIncludingInactive.optional(),
    command: z
      .string()
      .max(RECENT_COMMAND_ID_MAX)
      .regex(RECENT_COMMAND_ID_PATTERN, 'Use a command id, like issue:create')
      .optional(),
  })
  .superRefine((target, ctx) => {
    if (Object.values(target).filter((value) => value !== undefined).length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Name one target: issue, user or command. For example {issue: "ENG-42"}.',
      });
    }
  });

type Target = z.output<typeof TargetSchema>;

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

/** The key a target names in the replica, or `undefined` when the server has to decide. */
function keyOf(store: OptimisticStore, target: Target): RecentKey | undefined {
  if (target.issue !== undefined) {
    const issueId = text(store.get('Issue', target.issue), 'id');
    return issueId === undefined ? undefined : { target: 'issue', issueId };
  }
  if (target.user !== undefined) {
    const targetUserId = text(store.get('User', target.user), 'id');
    return targetUserId === undefined ? undefined : { target: 'user', targetUserId };
  }
  return target.command === undefined
    ? undefined
    : { target: 'command', commandId: target.command };
}

export const recentRecord = defineOperation({
  name: 'recent.record',
  kind: 'mutation',
  domain: 'personal',
  rateBucket: 'recent',
  summary: 'Record something you opened recently',
  description:
    'Puts an issue, a user’s profile or a command first in your recent history, and returns the entry’s id. Recording one you already have moves it to the front. The oldest entries are dropped past 50 issues and people, or 20 commands.',
  keywords: ['recent', 'history', 'recently opened'],
  input: z.object({
    /** Client-generated UUIDv7 for a new row; ignored when the entry already exists. */
    id: z.uuid({ version: 'v7', error: 'Use a UUIDv7 for id, or leave it out' }).optional(),
    target: TargetSchema,
  }),
  output: z.object({ recent: z.object({ id: z.uuid() }) }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ target: { command: 'issue:create' } }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (me === undefined) return;
    const key = keyOf(store, input.target);
    if (key === undefined) return;
    const columns = recentColumns(key);
    const at = store.now.toISOString();
    let id = text(store.find('Recent', { userId: me, ...columns })[0], 'id');
    if (id !== undefined) {
      store.patch('Recent', id, { openedAt: at, updatedAt: at });
    } else {
      // Without an id the server decides it; nothing to predict.
      if (input.id === undefined) return;
      id = input.id;
      store.insert('Recent', {
        id,
        userId: me,
        ...columns,
        openedAt: at,
        createdAt: at,
        updatedAt: at,
      });
    }
    const rows = store.find('Recent', { userId: me }).flatMap((row) => {
      const rowId = text(row, 'id');
      const target = text(row, 'target');
      const openedAt = text(row, 'openedAt');
      return rowId === undefined || target === undefined || openedAt === undefined
        ? []
        : [{ id: rowId, target, openedAt }];
    });
    for (const gone of recentOverflow(rows, key.target, id)) store.remove('Recent', gone);
  },
});

export const recentRemove = defineOperation({
  name: 'recent.remove',
  kind: 'mutation',
  domain: 'personal',
  rateBucket: 'recent',
  summary: 'Remove something from your recent history',
  description:
    'Removes one entry from your recent history, by its id. Someone else’s entry and an unknown id answer the same, as not found.',
  keywords: ['remove recent', 'clear history', 'recently opened'],
  input: z.object({ recent: orAbsent(RecentRef) }),
  output: z.object({}),
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ recent: '0192f0c1-7e5a-7b3c-9d4e-0000000000e1' }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    const row = store.get('Recent', input.recent);
    const id = text(row, 'id');
    if (id !== undefined && text(row, 'userId') === me) store.remove('Recent', id);
  },
});
