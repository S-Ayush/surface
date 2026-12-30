/**
 * Issue lifecycle operations (SPEC-015 §6.1; PLAN-015 S1): delete and restore, purge (S2), the
 * system-only `issue.autoArchive`/`issue.autoClose` (S3) and `issue.listDeleted` (S4). Anyone who can see an issue may delete and restore it (permissions §3.3,
 * D7), so the permission is `p.any()`: a private team's issue is `NOT_FOUND` before any
 * permission check. Delete is destructive, so an API key needs `allowDestructive`.
 *
 * Optimistic (§6.2, D17): delete removes the Issue from the overlay; restore predicts nothing,
 * because the replica holds no archived or deleted issue (PLAN-011 S4c), so the row comes back
 * with the server's `V` or `U`.
 */
import {
  canRestore,
  eachOrSkip,
  IssueRef,
  lifecycleOf,
  TeamRef,
  type LifecycleFields,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation, type InverseRead } from '../define.js';
import { chunked } from './inverse-support.js';
import { connectionOf, listInput } from '../list.js';
import { skippedSchema } from '../skipped.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import type { UiTarget } from '../ui.js';
import { IssueOutputSchema, IssueSummarySchema } from './issue.js';
import { Timestamp } from './shared.js';

/** The `get` of the client's `SyncStore.pool`, if `store` has one (`operations` can't import it). */
function poolOf(store: unknown): ((model: string, id: string) => unknown) | undefined {
  if (typeof store !== 'object' || store === null) return undefined;
  const pool: unknown = Reflect.get(store, 'pool');
  if (typeof pool !== 'object' || pool === null) return undefined;
  const get: unknown = Reflect.get(pool, 'get');
  if (typeof get !== 'function') return undefined;
  return (model, id): unknown => {
    const row: unknown = Reflect.apply(get, pool, [model, id]);
    return row;
  };
}

/**
 * The lifecycle fields of each target issue the client holds, or undefined for one it doesn't.
 * The replica holds live issues only (SPEC-011 §5.7): an archived or deleted issue is shown from
 * the server (PLAN-015 S4 and PLAN-012 S4b feed its state), so "not held" decides nothing here.
 */
function heldIssues(target: UiTarget, store: unknown): (LifecycleFields | undefined)[] {
  const get = poolOf(store);
  return target.ids.map((id) => {
    const row: unknown = get?.('Issue', id);
    if (typeof row !== 'object' || row === null) return undefined;
    const archivedAt: unknown = Reflect.get(row, 'archivedAt');
    const deletedAt: unknown = Reflect.get(row, 'deletedAt');
    return { archivedAt, deletedAt };
  });
}

export const issueDelete = defineOperation({
  name: 'issue.delete',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Delete an issue',
  description:
    'Moves an issue to Recently deleted, where anyone who can see it can restore it for 30 days (purgeAfter); after that it is deleted for good. Works on archived issues too. Deleting a deleted issue changes nothing. Name the issue by identifier, like ENG-42, or id.',
  keywords: ['delete issue', 'remove issue', 'trash this issue', 'get rid of ENG-42'],
  input: z.object({ issue: IssueRef }),
  output: z.object({
    issue: IssueSummarySchema,
    /** When the issue stops being restorable: `deletedAt` + 720 hours (SPEC-015 §4.2). */
    purgeAfter: Timestamp,
  }),
  permission: (p) => p.any(),
  destructive: true,
  // Restore runs after it on the same seed (ALL_OPERATIONS order) and brings ENG-3 back.
  examples: [{ issue: 'ENG-3' }],
  ui: {
    title: 'Delete issue',
    icon: 'trash',
    // A selection too (SPEC-022 §3.2 item 6): the command routes by target, `issue.bulkDelete`.
    contexts: ['issue', 'issues'],
    // `Mod+Backspace` (SPEC-015 §6.1) is bound to the app command `issue:delete`, which this
    // entry opens; the hint joins now that the build reaches M1 (PLAN-012 S7b).
    shortcut: 'Mod+Backspace',
    // Hidden on a deleted issue (§7). An issue the replica doesn't hold is archived, deleted or
    // of an unsubscribed team: the server decides, and deleting a deleted one changes nothing.
    available: (target, store) =>
      heldIssues(target, store).every((issue) => !issue || lifecycleOf(issue) !== 'deleted'),
  },
  optimistic: (store, input) => predictDelete(store, input.issue),
  // Restore, for an issue that was live (SPEC-022 §4.3, S20).
  inverse: (input, read) =>
    calls('issue.restore', 'issue', lifecycleInverse('delete', [input.issue], read)),
});

/** What `issue.delete` predicts for one issue; `issue.bulkDelete` runs it for each (SPEC-022 AC-7). */
function predictDelete(store: OptimisticStore, ref: string): void {
  const issue: StoreRow | undefined = store.get('Issue', ref);
  const id = issue?.['id'];
  if (!issue || typeof id !== 'string') return;
  const state = lifecycleOf({ archivedAt: issue['archivedAt'], deletedAt: issue['deletedAt'] });
  // A no-op on the server; and nothing to remove.
  if (state === 'deleted') return;
  // It leaves every list at once; its children are hidden with it. A rejection rolls it back.
  store.remove('Issue', id);
}

/** At most this many issues in one bulk call (SPEC-022 §4.2); the skip channel is bounded the same. */
export const BULK_LIFECYCLE_MAX = 250;

const NAME_ONCE = 'Each issue can be named once.';
const NAME_RANGE = `Name 1 to ${BULK_LIFECYCLE_MAX} issues.`;

/**
 * `issues[]` of the bulk lifecycle operations: each item is an `eachOrSkip` reference, so one that
 * does not resolve skips only its own element (SPEC-022 §6.2 item 1). Textual duplicates (trimmed,
 * case-folded) fail the call; `ENG-42` and its UUID are told apart by the handler once both resolve.
 */
const BulkIssues = z
  .array(eachOrSkip(IssueRef))
  .min(1, NAME_RANGE)
  .max(BULK_LIFECYCLE_MAX, NAME_RANGE)
  .superRefine((issues, ctx) => {
    const seen = new Set<string>();
    issues.forEach((ref, index) => {
      const key = ref.trim().toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: 'custom', message: NAME_ONCE, path: [index] });
      seen.add(key);
    });
  });

/**
 * The inverse of a delete or a restore of `refs` (SPEC-022 §4.3, S20). The earlier state is read
 * from the pre-state, where the replica holds live issues only: through the real reader only a
 * delete of live issues has one (S25 supplies the others). A delete's inverse restores the issues
 * that were live; a restore's inverse deletes those that were **deleted** (an archived one has none,
 * E15, and a delete of an archived issue could not be taken back exactly). No pre-state at all
 * makes the whole inverse `null`; nothing changed gives `[]`.
 */
export function lifecycleInverse(
  kind: 'delete' | 'restore',
  refs: readonly string[],
  read: InverseRead,
): string[] | null | 'none' {
  const ids: string[] = [];
  let unrestorable = 0;
  for (const ref of refs) {
    const row = read.get('Issue', ref);
    const id = row?.['id'];
    if (row === undefined || typeof id !== 'string') return null;
    const state = lifecycleOf({ archivedAt: row['archivedAt'], deletedAt: row['deletedAt'] });
    if (kind === 'delete') {
      if (state === 'live') ids.push(id);
      else if (state === 'archived') unrestorable += 1;
    } else if (state === 'deleted') ids.push(id);
    else if (state === 'archived') unrestorable += 1;
  }
  if (ids.length > 0) return ids;
  return unrestorable > 0 ? null : 'none';
}

const calls = (op: string, key: 'issue' | 'issues', ids: string[] | null | 'none') => {
  if (ids === null) return null;
  if (ids === 'none') return [];
  if (key === 'issue') return ids.map((issue) => ({ op, input: { issue } }));
  return chunked(ids, BULK_LIFECYCLE_MAX).map((issues) => ({ op, input: { issues } }));
};

export const issueBulkDelete = defineOperation({
  name: 'issue.bulkDelete',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Delete many issues at once',
  description:
    'Moves each named issue (1 to 250) to Recently deleted, as issue.delete does; each can be restored for 30 days (purgeAfter). Each issue can be named once. An issue that does not exist or that you cannot see is left out and listed in skipped; a deleted issue is deleted again with no change and its purgeAfter is the original one.',
  keywords: ['bulk delete issues', 'delete selected issues', 'delete many issues', 'trash issues'],
  input: z.object({ issues: BulkIssues }),
  output: z.object({
    deleted: z.array(z.object({ id: z.string(), identifier: z.string(), purgeAfter: Timestamp })),
    skipped: skippedSchema,
  }),
  permission: (p) => p.any(),
  destructive: true,
  skips: { inputKey: 'issues' },
  // Restore runs after it on the same seed (`issue.bulkRestore`) and brings ENG-3 back.
  examples: [{ issues: ['ENG-3'] }],
  // Each held issue leaves the lists, as for a single delete (SPEC-022 AC-7).
  optimistic: (store, input) => {
    for (const ref of input.issues) predictDelete(store, ref);
  },
  inverse: (input, read) =>
    calls('issue.bulkRestore', 'issues', lifecycleInverse('delete', input.issues, read)),
});

export const issueBulkRestore = defineOperation({
  name: 'issue.bulkRestore',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Restore many issues at once',
  description:
    'Brings each named archived or recently deleted issue (1 to 250) back to the live lists, as issue.restore does. Each issue can be named once. An issue that does not exist, that you cannot see, or that was deleted more than 30 days ago is left out and listed in skipped; a live issue is restored with no change.',
  keywords: ['bulk restore issues', 'restore selected issues', 'undelete many issues'],
  input: z.object({ issues: BulkIssues }),
  output: z.object({
    restored: z.array(z.object({ id: z.string(), identifier: z.string() })),
    skipped: skippedSchema,
  }),
  permission: (p) => p.any(),
  destructive: false,
  skips: { inputKey: 'issues' },
  examples: [{ issues: ['ENG-3'] }],
  // Nothing to predict, as for `issue.restore` (the replica holds no archived or deleted issue).
  optimistic: () => undefined,
  // Delete, for the issues that were deleted; none for an archived one (E15).
  inverse: (input, read) =>
    calls('issue.bulkDelete', 'issues', lifecycleInverse('restore', input.issues, read)),
});

export const issueRestore = defineOperation({
  name: 'issue.restore',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Restore an archived or deleted issue',
  description:
    'Brings an archived or recently deleted issue back to the live lists, clearing both states. A deleted issue can be restored until purgeAfter (30 days after it was deleted). Restoring a live issue changes nothing. Name the issue by identifier, like ENG-42, or id.',
  keywords: ['restore issue', 'undelete issue', 'unarchive issue', 'bring back ENG-42'],
  input: z.object({ issue: IssueRef }),
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-3' }],
  ui: {
    title: 'Restore issue',
    icon: 'rotate-ccw',
    // A selection too (SPEC-022 §3.2 item 6): the command routes by target, `issue.bulkRestore`.
    contexts: ['issue', 'issues'],
    // `#` (SPEC-015 §6.1), like Delete's key: bound to `issue:restore`, hint from M1.
    shortcut: '#',
    // Only on an archived issue, or a deleted one before its purgeAfter (§7, D6). The replica
    // holds live issues only, so an issue it holds as live has nothing to restore; one it doesn't
    // hold is left to the server.
    available: (target, store) =>
      heldIssues(target, store).every((issue) => !issue || canRestore(issue, new Date())),
  },
  // Nothing to predict (§6.2, D17): the replica holds no archived or deleted issue, so there is
  // no row to patch; the row returns with the server's `V` or `U` when the team is subscribed.
  optimistic: () => undefined,
  // Delete, if the issue was deleted; none if it was archived (E15).
  inverse: (input, read) =>
    calls('issue.delete', 'issue', lifecycleInverse('restore', [input.issue], read)),
});

export const issuePurge = defineOperation({
  name: 'issue.purge',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Permanently delete a deleted issue',
  description:
    'Deletes a recently deleted issue for good, with its description, activity, comments, reactions and attachments. It cannot be undone. Only Admins can do this; the issue must be deleted first. Its number is never reused. Name the issue by identifier, like ENG-42, or id.',
  keywords: ['permanently delete issue', 'purge issue', 'delete forever', 'erase ENG-42'],
  input: z.object({ issue: IssueRef }),
  output: z.object({ purged: z.literal(true) }),
  // SPEC-015 §5.3: Admin only. A private team's issue is NOT_FOUND for an Admin outside it before
  // this runs (step 7), never FORBIDDEN (E12).
  permission: (p) => p.admin(),
  destructive: true,
  // SPEC-060 §5.6: nobody but an Admin may run it.
  keyPermission: 'admin',
  // ENG-4 is the seed's deleted issue.
  examples: [{ issue: 'ENG-4' }],
  ui: {
    // D14: a plain confirm dialog (PLAN-015 S4), no shortcut.
    title: 'Permanently delete…',
    icon: 'trash',
    contexts: ['issue'],
    shortcut: null,
    // Only on a deleted issue (§6.1). The replica holds live issues only, so an issue it holds is
    // never one; the deleted issue's page is fed by the server and S4 refines this from its row.
    available: (target, store) =>
      heldIssues(target, store).every((issue) => !issue || lifecycleOf(issue) === 'deleted'),
  },
  // Nothing to predict (§6.2): the replica holds no deleted issue. Once the server's batch arrives
  // the Issue stays absent, so any content the client held goes too (SPEC-011 §5.3).
  optimistic: () => undefined,
});

/** One issue on the Recently deleted tab (§6.1): a summary plus when it stops being restorable. */
export const DeletedIssueSchema = IssueSummarySchema.extend({
  /** `deletedAt` + 720 hours (§4.2): from then on it can't be restored and leaves this list. */
  purgeAfter: Timestamp,
});

export const issueListDeleted = defineOperation({
  name: 'issue.listDeleted',
  kind: 'query',
  domain: 'issue',
  summary: 'List recently deleted issues',
  description:
    'Lists visible issues in Recently deleted, newest deletion first, with deletedBy and purgeAfter (when it stops being restorable). An issue leaves the list once its purgeAfter has passed. Archived or not, so includeArchived changes nothing. With team, only its issues, and status and label names resolve in it. Takes the filters of issue.list.',
  keywords: ['recently deleted issues', 'deleted issues', 'trash', 'issues to restore'],
  input: z.object({ ...listInput, team: TeamRef.optional(), withTotal: z.boolean().optional() }),
  output: connectionOf(DeletedIssueSchema),
  // §5.3: anyone, on the issues they can see; a key with `read`. Visibility and the key's teams
  // are applied in SQL (`executor/list.ts`).
  permission: (p) => p.any(),
  destructive: false,
  // The seed's deleted ENG-4, before `issue.purge` takes it.
  examples: [{ team: 'ENG' }, { orderBy: { field: 'deletedAt', direction: 'asc' } }],
});

export const issueAutoArchive = defineOperation({
  name: 'issue.autoArchive',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Archive a closed issue (the auto-archive job)',
  description:
    'Archives one live issue that has been closed longer than its team’s auto-archive period. Only the auto-archive job calls it; nobody archives an issue by hand. Skips an issue that is no longer due. Name the issue by identifier, like ENG-42, or id.',
  keywords: ['auto archive issue', 'archive closed issue', 'auto-archive job'],
  input: z.object({ issue: IssueRef }),
  output: IssueOutputSchema,
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-3' }],
});

export const issueAutomate = defineOperation({
  name: 'issue.automate',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Apply the parent and sub-issue automations (the automations job)',
  description:
    'After an issue is closed, completes or cancels its parent, or closes its open sub-issues, when the team has those automations on. Only the automations job calls it. changed counts the issues it closed.',
  keywords: ['parent auto complete', 'auto close sub-issues'],
  input: z.object({ issue: IssueRef }),
  output: z.object({ changed: z.number().int().nonnegative() }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-3' }],
});

export const issueAutoClose = defineOperation({
  name: 'issue.autoClose',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Close a stale issue (the auto-close job)',
  description:
    'Moves one live, stale issue to its team’s auto-close status, with the usual completed or canceled timestamps. Only the auto-close job calls it. Skips an issue that is no longer stale. Name the issue by identifier, like ENG-42, or id.',
  keywords: ['auto close issue', 'close stale issue', 'auto-close job'],
  input: z.object({ issue: IssueRef }),
  output: IssueOutputSchema,
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-3' }],
});
