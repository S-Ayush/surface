/**
 * `issue.bulkUpdate` (PLAN-022 S9b, SPEC-022 §4.2, §5): a patch per issue, in the four phases of
 * one transaction. It writes no rule of its own: it calls S9a's steps (`lockUpdateKeys`,
 * `lockIssues`, `checkUpdate`, `writeUpdate`), so an element is judged exactly as `issue.update`
 * would judge it.
 *
 * 1. Locks (§5): team reads (plain), the status and label keys of every patch (union, ascending),
 *    then the chunk's issues `FOR UPDATE`, one statement, ascending id.
 * 2. Checks, in input order, **no write**: an element that fails goes to the skip list.
 * 3. Keys: the placements of the elements that passed, in memory; a re-space also renumbers its
 *    stretches (PLAN-022 S10).
 * 4. Writes, in input order, only for elements that passed.
 *
 * Which errors can become a skip, and why: the three codes a single `issue.update` gives for one
 * issue's own fault, `NOT_FOUND` (an unresolved or hidden reference), `INVALID_INPUT` (a rule of
 * the issue's data) and `CONFLICT` (a state it is in). Anything else (`RATE_LIMITED`, `INTERNAL`,
 * a database error, `RespaceNeeded`, a bug) is not about one element and fails the whole call.
 * Skips are added to `ctx.skips` last, after every write, so a failure leaves none behind.
 */
import { issueIdentifier, lifecycleRefusal, type ResolvedRef } from '@surface/domain';
import { issueBulkUpdate } from '@surface/operations';
import type { z } from 'zod';
import { handler } from '../../executor/context.js';
import type { ElementResult } from '../../executor/refs/resolve.js';
import { ERROR_CODES, SurfaceError, type ErrorCode } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/resolve.js';
import { refusalOf } from '../../issues/lifecycle.js';
import type { LockedIssue } from '../../issues/lifecycle.js';
import { resolvedIds } from './shared.js';
import {
  addLabelGroups,
  checkUpdate,
  lockUpdateKeys,
  requireLabels,
  STATUS_GONE,
  writeUpdate,
  type IssueTeam,
  type IssueWriteContext,
  type StatusFacts,
  type UpdateCheck,
  type UpdateIssueInput,
} from './core.js';
import { issueWriteContext } from './access.js';
import {
  effectivePlacements,
  lockPlan,
  placeInRespace,
  placeKeys,
  planRespace,
  type Placement,
} from './order.js';

/** The codes an element's own fault can take as a skip (see the header). */
const SKIPPABLE: ReadonlySet<ErrorCode> = new Set(['NOT_FOUND', 'INVALID_INPUT', 'CONFLICT']);

export const errorCodeOf = (code: string): ErrorCode => {
  const known = ERROR_CODES.find((c) => c === code);
  // The resolver only marks the three skippable codes; anything else is a fault, never a skip.
  if (known === undefined || !SKIPPABLE.has(known)) {
    throw new Error(`An element reference failed with ${code}, which can not be a skip`);
  }
  return known;
};

export interface PendingSkip {
  readonly index: number;
  readonly error: SurfaceError;
  readonly path: readonly (string | number)[] | undefined;
}

/** An element whose references resolved, with what the checks need. */
export interface BulkItem {
  readonly index: number;
  readonly sent: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly statusId: string | undefined;
  readonly input: UpdateIssueInput;
}

const idOf = (ref: ResolvedRef | null | undefined): string | undefined =>
  ref === undefined || ref === null || !('id' in ref) ? undefined : ref.id;

type Patch = z.output<typeof issueBulkUpdate.input>['updates'][number];

/**
 * The elements whose references all resolved, as the shared steps take them, and the ones that
 * did not, as skips (the resolver's own code, message and path, relative to the element). Nothing
 * is locked yet: an element that failed here never reaches the database.
 */
export function bulkItems(
  updates: readonly Patch[],
  results: readonly ElementResult[],
): { readonly items: BulkItem[]; readonly skipped: PendingSkip[] } {
  const items: BulkItem[] = [];
  const skipped: PendingSkip[] = [];
  updates.forEach((patch, index) => {
    const result = results[index];
    if (result === undefined) throw new Error(`issue.bulkUpdate: element ${index} has no result`);
    if (!result.ok) {
      const { code, message, path } = result.error;
      skipped.push({ index, error: new SurfaceError(errorCodeOf(code), message), path });
      return;
    }
    const issue = result.refs['issue'];
    const issueId = idOf(issue);
    const teamId =
      issue !== undefined && issue !== null && 'id' in issue ? issue['teamId'] : undefined;
    if (issueId === undefined || typeof teamId !== 'string') {
      throw new Error(`issue.bulkUpdate: element ${index} has no resolved issue`);
    }
    const statusId = idOf(result.refs['status']);
    items.push({
      index,
      sent: patch.issue,
      issueId,
      teamId,
      statusId,
      input: {
        issueId,
        teamId,
        statusId,
        statusRef: patch.status,
        priority: patch.priority,
        // `null` clears the assignee; the resolver gave a row only for a present one.
        assigneeId: patch.assignee === null ? null : idOf(result.refs['assignee']),
        estimate: patch.estimate,
        dueDate: patch.dueDate,
        addLabelIds: resolvedIds(result.refs['addLabels'] ?? undefined),
        removeLabelIds: resolvedIds(result.refs['removeLabels'] ?? undefined),
        // A neighbour that did not resolve is absent (`orAbsent`), whatever the cause.
        position:
          patch.position === undefined
            ? undefined
            : {
                afterId: idOf(result.refs['position.after']),
                beforeId: idOf(result.refs['position.before']),
              },
      },
    });
  });
  return { items, skipped };
}

export default handler(issueBulkUpdate, async (ctx, input) => {
  const { items, skipped } = bulkItems(input.updates, ctx.elementRefs('updates'));
  const done = await applyBulkUpdate(issueWriteContext(ctx), items);
  skipped.push(...done.skipped);
  // The skips go in last, in input order, after every write has been made.
  for (const { index, error, path } of [...skipped].sort((a, b) => a.index - b.index)) {
    ctx.skips.add(index, error, path);
  }
  // Counts only, never ids (SPEC-022 §10).
  ctx.log.info({ updated: done.updated.length, skipped: skipped.length }, 'issue.bulkUpdate');
  return { updated: done.updated };
});

/**
 * The placement of each element, in input order: its issue and the neighbours it named, as
 * resolved ids (absent when a neighbour did not resolve). An element with no `position` is a
 * placement with no neighbour, so a block move can still follow through it when it is skipped.
 */
function placementsOf(items: readonly BulkItem[]): Placement[] {
  return items.map((item) => ({
    id: item.issueId,
    after: item.input.position?.afterId,
    before: item.input.position?.beforeId,
  }));
}

/**
 * Phases 1 to 4 over the elements whose references resolved. It returns
 * what was updated and what was skipped; it adds nothing to `ctx.skips` itself, so a test runs it
 * over the in-memory access.
 */
export async function applyBulkUpdate(
  wctx: IssueWriteContext,
  items: readonly BulkItem[],
): Promise<{
  readonly updated: { id: string; identifier: string }[];
  readonly skipped: PendingSkip[];
}> {
  const { access } = wctx;
  const skipped: PendingSkip[] = [];
  const skip = (index: number, error: SurfaceError) =>
    void skipped.push({ index, error, path: error.details.issues?.[0]?.path });

  // Phase 1: locks. The order lock first, shared, when any patch moves an issue; exclusive in the
  // re-space rerun (SPEC-011 §4.8, SPEC-020 §4.3 item 6).
  const moves = items.some((i) => i.input.position !== undefined);
  const respace = moves && wctx.order.respace;
  if (moves) await access.lockOrder(respace);
  // Plain team reads next (a plain read takes no lock, §4.8), then the key locks of every patch,
  // then the chunk's issues in one ascending-id statement.
  const teams = new Map<string, IssueTeam>();
  for (const teamId of new Set(items.map((i) => i.teamId))) {
    const team = await access.readTeam(teamId);
    if (team !== undefined) teams.set(teamId, team);
  }
  const keys = await lockUpdateKeys(
    access,
    items.flatMap((i) => (i.statusId === undefined ? [] : [i.statusId])),
    items.flatMap((i) => i.input.addLabelIds),
  );
  await addLabelGroups(access, keys.labels);
  // Re-space rerun: the runs are planned with plain reads and locked together with the chunk's own
  // issues in ONE ascending-id statement, so the plan's rows come before any issue lock. The
  // chunk's issues are then read in the same statement as everywhere else; they are already held.
  const plan = respace ? await planRespace(wctx, placementsOf(items)) : undefined;
  if (plan !== undefined) {
    await lockPlan(
      wctx,
      plan,
      items.map((i) => i.issueId),
    );
  }
  const locked = new Map<string, LockedIssue>(
    (await access.lockIssues(items.map((i) => i.issueId))).map((row) => [row.id, row]),
  );

  // Two elements naming one visible issue (by identifier and by UUID) fail the whole call and
  // write nothing. An issue the actor can no longer see is not counted (it is skipped below).
  const named = new Set<string>();
  for (const item of items) {
    if (!locked.has(item.issueId)) continue;
    if (named.has(item.issueId)) {
      throw new SurfaceError('INVALID_INPUT', 'Each issue can be named once.', {
        issues: [
          { path: ['updates', item.index, 'issue'], message: 'Each issue can be named once.' },
        ],
      });
    }
    named.add(item.issueId);
  }

  // Phase 2: every check, in input order, with no write.
  const refused = items.flatMap((item) => {
    const row = locked.get(item.issueId);
    return row !== undefined && refusalOf('edit', row) !== undefined ? [row] : [];
  });
  const identifiers =
    refused.length === 0 ? new Map<string, string>() : await access.identifiersOf(refused);
  interface Planned {
    readonly item: BulkItem;
    readonly row: LockedIssue;
    readonly team: IssueTeam;
    readonly status: StatusFacts | undefined;
    readonly check: UpdateCheck;
  }
  const planned: Planned[] = [];
  for (const item of items) {
    const row = locked.get(item.issueId);
    const team = teams.get(item.teamId);
    // Visibility and the key's teams are re-read under the lock: an issue that is gone or that the
    // caller can no longer see is skipped like an unknown one, in the caller's own words.
    if (row === undefined || team === undefined) {
      skip(item.index, refNotFound('IssueRef', item.sent, ['issue']));
      continue;
    }
    const refusal = refusalOf('edit', row);
    if (refusal !== undefined) {
      const identifier = identifiers.get(row.id) ?? 'This issue';
      skip(item.index, new SurfaceError('CONFLICT', lifecycleRefusal(identifier, refusal)));
      continue;
    }
    try {
      // A status or label found for the issue's old team is never used: if the issue moved,
      // `checkUpdate` refuses first, so nothing of the old team is read.
      const moved = row.teamId !== team.id;
      const status =
        moved || item.statusId === undefined ? undefined : keys.statuses.get(item.statusId);
      if (!moved) {
        if (item.statusId !== undefined && status === undefined) {
          throw new SurfaceError('CONFLICT', STATUS_GONE, {
            issues: [{ path: ['status'], message: STATUS_GONE }],
          });
        }
        requireLabels(keys.labels, item.input.addLabelIds, 'addLabels');
      }
      const check = await checkUpdate(
        access,
        team,
        row,
        { status, labels: keys.labels },
        item.input,
      );
      planned.push({ item, row, team, status, check });
    } catch (error) {
      if (error instanceof SurfaceError && SKIPPABLE.has(error.code)) skip(item.index, error);
      else throw error;
    }
  }

  // Phase 3: keys. Every placement of an element that passed, with the neighbours the skips leave
  // it (a skipped element is never an anchor, SPEC-020 §4.3 item 2), computed in memory before any
  // write: normal mode throws `RespaceNeeded` here, which nothing catches (the executor reruns the
  // call once in re-space mode); the re-space rerun lays out the gaps and returns the keys.
  const passed = new Set(planned.map((p) => p.item.index));
  const chain = items.filter((i) => locked.has(i.issueId));
  const applied = effectivePlacements(
    placementsOf(chain),
    new Set(chain.flatMap((item, at) => (passed.has(item.index) ? [] : [at]))),
  );
  // A re-space renumbers every planned stretch even when nothing is placed (SPEC-020 §4.3 item 6),
  // and returns the new key of each edited issue that lies in one and stays put (part E).
  const edited = new Set(planned.map((p) => p.item.issueId));
  const keysByIssue: ReadonlyMap<string, string> =
    plan !== undefined
      ? await placeInRespace(wctx, plan, applied, edited)
      : applied.length === 0
        ? new Map()
        : await placeKeys(wctx, applied);

  // Phase 4: writes, in input order, only for elements that passed. A no-op writes nothing; a
  // position-only change writes the key alone, without `updatedAt`, history or event (§4.3 item 5).
  const updated: { id: string; identifier: string }[] = [];
  for (const { row, team, status, check } of planned) {
    const sortOrder = keysByIssue.get(row.id);
    if (Object.keys(check.changes).length > 0) {
      await writeUpdate(wctx, team, row, status, check, sortOrder);
    } else if (sortOrder !== undefined) {
      await wctx.repo.updateWhere('Issue', [row.id], { sortOrder }, { touchUpdatedAt: false });
    }
    updated.push({
      id: row.id,
      identifier: row.number === null ? team.key : issueIdentifier(team.key, row.number),
    });
  }

  return { updated, skipped };
}
