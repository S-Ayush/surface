/**
 * `issue.bulkDelete` and `issue.bulkRestore` (SPEC-022 §4.2, §5, §6.1; PLAN-022 S11): the single
 * operations' plan and apply steps (`lifecycle-core.ts`) run over a chunk of up to 250 issues, in
 * the four phases of one transaction:
 *
 * 1. locks: the chunk's issues `FOR UPDATE` in ONE ascending-id statement (`lifecycle` mode, which
 *    only returns the state). The issue row is the only lock: restore's relog writes attachment
 *    rows, which are only ever written under their issue's lock.
 * 2. checks: for every element in input order, with no write at all. An issue that is gone or that
 *    the caller can no longer see (re-read under the lock, after an API key's teams) is skipped
 *    like an unknown one. A restore past `purgeAfter` is skipped `CONFLICT` with the single form's
 *    words. Two elements naming one visible issue fail the whole call.
 * 3. (no keys: neither operation places anything)
 * 4. writes, in input order, only for elements that moved. A no-op writes nothing and is listed
 *    in the result, as the single operation answers it.
 *
 * A database error or a bug fails the whole call and writes nothing. `ctx.skips.add` runs last.
 */
import { lifecycleRefusal, purgeAfter, type ResolvedRef } from '@surface/domain';
import type { HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound, type ElementResult } from '../../executor/refs/resolve.js';
import type { LockedIssue } from '../../issues/lifecycle.js';
import { errorCodeOf, type PendingSkip } from './bulk-update.js';
import type { IssueRow } from './core.js';
import {
  applyDelete,
  applyRestore,
  planDelete,
  planRestore,
  type DeletePlan,
  type LifecycleContext,
  type RestorePlan,
} from './lifecycle-core.js';

/** An element whose issue resolved. */
export interface LifecycleItem {
  readonly index: number;
  /** The reference as the caller sent it, for the words of a skip. */
  readonly sent: string;
  readonly issueId: string;
}

/**
 * The elements whose reference resolved, and the ones that did not as skips (the resolver's own
 * code, message and path). Nothing is locked yet.
 */
export function lifecycleItems(
  sent: readonly string[],
  results: readonly ElementResult[],
): { readonly items: LifecycleItem[]; readonly skipped: PendingSkip[] } {
  const items: LifecycleItem[] = [];
  const skipped: PendingSkip[] = [];
  sent.forEach((text, index) => {
    const result = results[index];
    if (result === undefined) throw new Error(`bulk lifecycle: element ${index} has no result`);
    if (!result.ok) {
      const { code, message, path } = result.error;
      skipped.push({ index, error: new SurfaceError(errorCodeOf(code), message), path });
      return;
    }
    const issue: ResolvedRef | null | undefined = result.refs[''];
    const id = issue === undefined || issue === null || !('id' in issue) ? undefined : issue.id;
    if (id === undefined) throw new Error(`bulk lifecycle: element ${index} has no resolved issue`);
    items.push({ index, sent: text, issueId: id });
  });
  return { items, skipped };
}

/** Phase 1 and the duplicate check: the chunk's locked rows by id. */
async function lockChunk(
  ctx: LifecycleContext,
  items: readonly LifecycleItem[],
): Promise<Map<string, LockedIssue>> {
  const locked = new Map<string, LockedIssue>(
    (await ctx.access.lockIssues(items.map((i) => i.issueId))).map((row) => [row.id, row]),
  );
  // Two elements naming one visible issue (by identifier and by UUID) fail the call and write
  // nothing; one the actor can't see is not counted, it is skipped below like an unknown ref.
  const named = new Set<string>();
  for (const item of items) {
    if (!locked.has(item.issueId)) continue;
    if (named.has(item.issueId)) {
      throw new SurfaceError('INVALID_INPUT', 'Each issue can be named once.', {
        issues: [{ path: ['issues', item.index], message: 'Each issue can be named once.' }],
      });
    }
    named.add(item.issueId);
  }
  return locked;
}

const gone = (item: LifecycleItem): PendingSkip => {
  const error = refNotFound('IssueRef', item.sent, []);
  return { index: item.index, error, path: [] };
};

export interface BulkDeleted {
  readonly id: string;
  readonly identifier: string;
  readonly purgeAfter: string;
}

export async function applyBulkDelete(
  ctx: LifecycleContext,
  items: readonly LifecycleItem[],
): Promise<{ readonly deleted: BulkDeleted[]; readonly skipped: PendingSkip[] }> {
  const skipped: PendingSkip[] = [];
  const locked = await lockChunk(ctx, items);

  // Phase 2: every plan, in input order, no write.
  const plans: DeletePlan[] = [];
  for (const item of items) {
    const row = locked.get(item.issueId);
    if (row === undefined) skipped.push(gone(item));
    else plans.push(planDelete(row, ctx.now));
  }

  // Phase 4: writes in input order, only for the issues that move.
  const rows: IssueRow[] = [];
  for (const plan of plans) {
    rows.push(plan.kind === 'noop' ? plan.row : await applyDelete(ctx, plan));
  }
  const identifiers = await ctx.access.identifiersOf(rows);
  const deleted = rows.map((row) => {
    if (row.deletedAt === null) throw new Error(`Issue ${row.id} is not deleted after delete`);
    return {
      id: row.id,
      identifier: identifiers.get(row.id) ?? row.id,
      purgeAfter: purgeAfter(row.deletedAt).toISOString(),
    };
  });
  return { deleted, skipped };
}

export async function applyBulkRestore(
  ctx: LifecycleContext,
  items: readonly LifecycleItem[],
): Promise<{
  readonly restored: { id: string; identifier: string }[];
  readonly skipped: PendingSkip[];
}> {
  const skipped: PendingSkip[] = [];
  const locked = await lockChunk(ctx, items);

  // Phase 2: every plan, in input order, no write. The words of a conflict need the identifier:
  // one plain read of the team keys for all of them, after the locks (§4.8).
  const planned: { item: LifecycleItem; plan: RestorePlan }[] = [];
  for (const item of items) {
    const row = locked.get(item.issueId);
    if (row === undefined) skipped.push(gone(item));
    else planned.push({ item, plan: planRestore(row, ctx.now) });
  }
  const refused = planned.flatMap(({ plan }) => (plan.kind === 'conflict' ? [plan.issue] : []));
  const words =
    refused.length === 0 ? new Map<string, string>() : await ctx.access.identifiersOf(refused);
  const todo: Exclude<RestorePlan, { kind: 'conflict' }>[] = [];
  for (const { item, plan } of planned) {
    if (plan.kind !== 'conflict') {
      todo.push(plan);
      continue;
    }
    const identifier = words.get(plan.issue.id) ?? 'This issue';
    const error = new SurfaceError('CONFLICT', lifecycleRefusal(identifier, plan.conflict));
    skipped.push({ index: item.index, error, path: [] });
  }

  // Phase 4: writes in input order, only for the issues that move; a no-op is answered as is.
  const rows: IssueRow[] = [];
  for (const plan of todo)
    rows.push(plan.kind === 'noop' ? plan.row : await applyRestore(ctx, plan));
  const identifiers = await ctx.access.identifiersOf(rows);
  return {
    restored: rows.map((row) => ({ id: row.id, identifier: identifiers.get(row.id) ?? row.id })),
    skipped,
  };
}

/** The skips go in last, in input order, after every write has been made (SPEC-022 §6.2 item 4). */
export function addSkips(ctx: Pick<HandlerContext, 'skips'>, skipped: readonly PendingSkip[]) {
  for (const { index, error, path } of [...skipped].sort((a, b) => a.index - b.index)) {
    ctx.skips.add(index, error, path);
  }
}
