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
import {
  issueIdentifier,
  lifecycleRefusal,
  parseIssueRef,
  type ResolvedRef,
} from '@surface/domain';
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
  type IssueRow,
  type IssueTeam,
  type IssueWriteContext,
  type StatusFacts,
  type UpdateCheck,
  type UpdateIssueInput,
} from './core.js';
import { issueWriteContext } from './access.js';
import { refreshSourceOpen } from '../../issues/relations.js';
import {
  applyIssuePlan,
  planIssueWrite,
  planParent,
  type IssuePlan,
  type PlanningInput,
} from './planning.js';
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
  /** The neighbours as the caller wrote them: the key of one that did not resolve (part C). */
  readonly positionText?: SentPosition | undefined;
  /** Cycle, project, milestone and parent (SPEC-030 §4.1, SPEC-032 §4.2, SPEC-033 §4). */
  readonly planning?: PlanningInput | undefined;
}

/** What the handler adds around each write; the in-memory tests run without. */
export interface BulkHooks {
  /** Just before an element's write. A refusal here skips the element, before any of its writes. */
  before(item: BulkItem): Promise<void>;
  /** After its write, with the row as stored. */
  after(item: BulkItem, row: IssueRow, check: UpdateCheck): Promise<void>;
}

/** The neighbours of a `position`, as the caller wrote them (absent: not given). */
export interface SentPosition {
  readonly after?: string | null | undefined;
  readonly before?: string | null | undefined;
}

/**
 * An element whose references did not all resolve (part C, SPEC-020 §4.3 item 2, decision 36). It is
 * skipped, but a neighbour that names it follows its own neighbours, and it counts for the order
 * lock and the check. It never reaches `PendingSkip`, `ctx.skips`, the answer or a log.
 */
export interface BulkFailed {
  readonly index: number;
  readonly sent: string;
  /** Its issue, when the lookup found it (the failure was another reference). */
  readonly issueId: string | undefined;
  /** From the parsed input, whatever the lookup found: the order lock follows it. */
  readonly hasPosition: boolean;
  /** Its own neighbours as the lookup left them. */
  readonly afterId: string | undefined;
  readonly beforeId: string | undefined;
  readonly positionText: SentPosition | undefined;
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
): {
  readonly items: BulkItem[];
  readonly skipped: PendingSkip[];
  readonly failed: BulkFailed[];
} {
  const items: BulkItem[] = [];
  const skipped: PendingSkip[] = [];
  const failed: BulkFailed[] = [];
  updates.forEach((patch, index) => {
    const result = results[index];
    if (result === undefined) throw new Error(`issue.bulkUpdate: element ${index} has no result`);
    if (!result.ok) {
      const { code, message, path } = result.error;
      skipped.push({ index, error: new SurfaceError(errorCodeOf(code), message), path });
      const known = result.known ?? {};
      failed.push({
        index,
        sent: patch.issue,
        issueId: idOf(known['issue']),
        hasPosition: patch.position !== undefined,
        afterId: patch.position === undefined ? undefined : idOf(known['position.after']),
        beforeId: patch.position === undefined ? undefined : idOf(known['position.before']),
        positionText: patch.position,
      });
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
    // `null` clears a property; a reference is resolved only when one was given.
    const planned = (value: unknown, name: string) =>
      value === null ? null : idOf(result.refs[name]);
    items.push({
      index,
      sent: patch.issue,
      positionText: patch.position,
      issueId,
      teamId,
      statusId,
      planning: {
        cycleId: planned(patch.cycle, 'cycle'),
        projectId: planned(patch.project, 'project'),
        milestoneId: planned(patch.milestone, 'milestone'),
        parentId: planned(patch.parent, 'parent'),
      },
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
  return { items, skipped, failed };
}

export default handler(issueBulkUpdate, async (ctx, input) => {
  const { items, skipped, failed } = bulkItems(input.updates, ctx.elementRefs('updates'));
  const wctx = issueWriteContext(ctx);
  // The order lock is first in the lock order, and planning below takes it shared.
  const moves =
    items.some((i) => i.input.position !== undefined) || failed.some((f) => f.hasPosition);
  if (moves && ctx.order.respace) await wctx.access.lockOrder(true);

  // As `issue.update`: everything planning locks (issue tree, projects, cycles) comes before any
  // issue row lock. A refusal skips its own element; nothing is written here.
  const plans = new Map<number, IssuePlan>();
  const planned: BulkItem[] = [];
  for (const item of items) {
    try {
      const plan = await planIssueWrite(ctx, {
        teamId: item.teamId,
        issueId: item.issueId,
        statusId: item.statusId,
        input: item.planning ?? {},
      });
      plans.set(item.index, plan);
      // A Backlog issue put in a cycle takes the team's first unstarted status.
      planned.push(
        plan.statusId === undefined
          ? item
          : {
              ...item,
              statusId: plan.statusId,
              input: { ...item.input, statusId: plan.statusId },
            },
      );
    } catch (error) {
      if (!(error instanceof SurfaceError) || !SKIPPABLE.has(error.code)) throw error;
      skipped.push({ index: item.index, error, path: error.details.issues?.[0]?.path });
    }
  }
  // An element refused by planning is left out of the placement chain, like a failed lookup.
  const passed = new Set(planned.map((i) => i.index));
  const refused: BulkFailed[] = items
    .filter((i) => !passed.has(i.index))
    .map((i) => ({
      index: i.index,
      sent: i.sent,
      issueId: i.issueId,
      hasPosition: i.input.position !== undefined,
      afterId: i.input.position?.afterId,
      beforeId: i.input.position?.beforeId,
      positionText: i.positionText,
    }));

  const done = await applyBulkUpdate(wctx, planned, [...failed, ...refused], {
    async before(item) {
      const plan = plans.get(item.index);
      const parentId = item.planning?.parentId;
      if (plan === undefined || typeof parentId !== 'string') return;
      // Again, now that earlier elements are written: no loop, and each child its own place.
      const { subIssueSortOrder } = await planParent(
        ctx,
        item.teamId,
        item.issueId,
        parentId,
        item.issueId,
      );
      plans.set(item.index, { ...plan, subIssueSortOrder });
    },
    async after(item, row, check) {
      if (check.changes.statusId !== undefined) {
        await refreshSourceOpen(ctx, item.issueId);
        await ctx.enqueueIssueAutomation(item.issueId);
      }
      const plan = plans.get(item.index);
      if (plan !== undefined) await applyIssuePlan(ctx, plan, row, { created: false });
    },
  });
  skipped.push(...done.skipped);
  // The skips go in last, in input order, after every write has been made.
  for (const { index, error, path } of [...skipped].sort((a, b) => a.index - b.index)) {
    ctx.skips.add(index, error, path);
  }
  // Counts only, never ids (SPEC-022 §10).
  ctx.log.info({ updated: done.updated.length, skipped: skipped.length }, 'issue.bulkUpdate');
  return { updated: done.updated };
});

/** A reference text as `parseIssueRef` reads it, so `ENG-42` and `eng-42` are one key. */
function normalised(text: string): string {
  const parsed = parseIssueRef(text);
  if (parsed?.by === 'id') return parsed.id;
  if (parsed?.by === 'identifier') return `${parsed.key}-${parsed.number}`;
  return text.trim();
}

/** One element of the call, an item or a failed one, as the chains read it. */
interface ChainElement {
  readonly index: number;
  readonly sent: string;
  readonly issueId: string | undefined;
  readonly afterId: string | undefined;
  readonly beforeId: string | undefined;
  readonly text: SentPosition | undefined;
  readonly hasPosition: boolean;
}

const chainElements = (items: readonly BulkItem[], failed: readonly BulkFailed[]): ChainElement[] =>
  [
    ...items.map((i) => ({
      index: i.index,
      sent: i.sent,
      issueId: i.issueId,
      afterId: i.input.position?.afterId,
      beforeId: i.input.position?.beforeId,
      text: i.positionText,
      hasPosition: i.input.position !== undefined,
    })),
    ...failed.map((f) => ({
      index: f.index,
      sent: f.sent,
      issueId: f.issueId,
      afterId: f.afterId,
      beforeId: f.beforeId,
      text: f.positionText,
      hasPosition: f.hasPosition,
    })),
  ].sort((a, b) => a.index - b.index);

const REF = 'ref:';

/**
 * The placements that apply once `skipped` (indexes of the call) are left out, with the neighbours
 * the skips leave them (SPEC-020 §4.3 item 2), also through failed elements (decision 36). Every
 * reference gets one key: the issue's id when `usable` says it counts, otherwise `ref:` and the
 * text as the caller wrote it, so two forms of one issue that does not count are two unrelated
 * keys, exactly like an unknown issue. A key of the second kind is never an anchor in the answer.
 * Planning uses the rule "counts when the lookup resolved it" (`usable` is always true, nothing is
 * known yet); the final chain "counts when it is a locked item, or the check and K allow it".
 */
function chainPlacements(
  elements: readonly ChainElement[],
  usable: (id: string) => boolean,
  skipped: ReadonlySet<number>,
): Placement[] {
  const keyOf = (id: string | undefined, text: string | null | undefined, unique: string) => {
    if (id !== undefined && usable(id)) return id;
    if (typeof text === 'string') return `${REF}${normalised(text)}`;
    return id === undefined ? undefined : `${REF}${unique}`;
  };
  const placements: Placement[] = elements.map((e) => ({
    id: keyOf(e.issueId, e.sent, `${e.index}`) ?? `${REF}${e.index}`,
    after: keyOf(e.afterId, e.text?.after, `${e.index}:after`),
    before: keyOf(e.beforeId, e.text?.before, `${e.index}:before`),
  }));
  const skippedAt = new Set(elements.flatMap((e, at) => (skipped.has(e.index) ? [at] : [])));
  return effectivePlacements(placements, skippedAt).flatMap((p) => {
    // A key of the second kind is no anchor, and no issue to place.
    const after = p.after?.startsWith(REF) === true ? null : (p.after ?? null);
    const before = p.before?.startsWith(REF) === true ? null : (p.before ?? null);
    if (p.id.startsWith(REF) || (after === null && before === null)) return [];
    return [{ id: p.id, after, before }];
  });
}

/**
 * Phases 1 to 4 over the elements whose references resolved. It returns
 * what was updated and what was skipped; it adds nothing to `ctx.skips` itself, so a test runs it
 * over the in-memory access.
 */
export async function applyBulkUpdate(
  wctx: IssueWriteContext,
  items: readonly BulkItem[],
  failed: readonly BulkFailed[] = [],
  hooks?: BulkHooks,
): Promise<{
  readonly updated: { id: string; identifier: string }[];
  readonly skipped: PendingSkip[];
}> {
  const { access } = wctx;
  const skipped: PendingSkip[] = [];
  const skip = (index: number, error: SurfaceError) =>
    void skipped.push({ index, error, path: error.details.issues?.[0]?.path });

  // Phase 1: locks. The order lock first, shared, when any patch of the parsed input has a
  // `position` (an element whose lookup failed too: hidden, unknown and outside-key look alike);
  // exclusive in the re-space rerun (SPEC-011 §4.8, SPEC-022 §5, SPEC-020 §4.3 item 6).
  const moves =
    items.some((i) => i.input.position !== undefined) || failed.some((f) => f.hasPosition);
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
  // The planning chain: a neighbour that names an element whose lookup failed is replaced by that
  // element's own neighbour, on what the lookup knows (nothing of the check exists yet).
  const elements = chainElements(items, failed);
  const failedIndexes = new Set(failed.map((f) => f.index));
  const ownIds = items.map((i) => i.issueId);
  const plan = respace
    ? await planRespace(
        wctx,
        chainPlacements(elements, () => true, failedIndexes),
        ownIds,
      )
    : undefined;
  if (plan !== undefined) await lockPlan(wctx, plan, ownIds);
  const locked = new Map<string, LockedIssue>(
    (await access.lockIssues(items.map((i) => i.issueId))).map((row) => [row.id, row]),
  );

  // The check (part C): one plain query in every call, after all the locks, which of the issues the
  // call names (its elements' and the neighbours of those with a `position`) the caller can still
  // use. A failed element's issue and a neighbour are never locked, so this is the only look.
  const lockedItems = new Set(items.filter((i) => locked.has(i.issueId)).map((i) => i.issueId));
  const named = new Set<string>();
  for (const e of elements) {
    if (e.issueId !== undefined) named.add(e.issueId);
    if (e.hasPosition) {
      if (e.afterId !== undefined) named.add(e.afterId);
      if (e.beforeId !== undefined) named.add(e.beforeId);
    }
  }
  const allowed = await access.visibleIds([...named]);

  // Two elements naming one visible issue (by identifier and by UUID) fail the whole call and
  // write nothing, failed elements included (E55). Only what the check allowed is compared (an item
  // must also be locked): a hidden, unknown or lost issue is compared as given and skipped.
  const seen = new Set<string>();
  for (const e of elements) {
    const id = e.issueId;
    if (id === undefined) continue;
    const counts = failedIndexes.has(e.index) ? allowed.has(id) : lockedItems.has(id);
    if (!counts) continue;
    if (seen.has(id)) {
      throw new SurfaceError('INVALID_INPUT', 'Each issue can be named once.', {
        issues: [{ path: ['updates', e.index, 'issue'], message: 'Each issue can be named once.' }],
      });
    }
    seen.add(id);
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
  // K (K0, design v8 2.1): after the checks, one plain read of which of the issues the check allowed
  // are still there; an anchor or a skipped element that is not a locked item counts only if both
  // say so. It runs whenever the parsed input has a `position`, with no ids if need be.
  const kAllowed = moves
    ? await access.visibleIds([...allowed].filter((id) => !lockedItems.has(id)))
    : new Set<string>();
  const usable = (id: string) => lockedItems.has(id) || (allowed.has(id) && kAllowed.has(id));
  // The final chain: every element that did not pass (failed lookups, lost issues, skips) is
  // skipped, and a neighbour naming one follows its own, computed in memory before any write:
  // normal mode throws `RespaceNeeded` here, which nothing catches (the executor reruns the call
  // once in re-space mode); the re-space rerun lays out the gaps and returns the keys.
  const applied = chainPlacements(
    elements,
    usable,
    new Set(elements.filter((e) => !passed.has(e.index)).map((e) => e.index)),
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
  for (const { item, row, team, status, check } of planned) {
    try {
      await hooks?.before(item);
    } catch (error) {
      if (!(error instanceof SurfaceError) || !SKIPPABLE.has(error.code)) throw error;
      skip(item.index, error);
      continue;
    }
    const sortOrder = keysByIssue.get(row.id);
    let written: IssueRow = row;
    if (Object.keys(check.changes).length > 0) {
      written = await writeUpdate(wctx, team, row, status, check, sortOrder);
    } else if (sortOrder !== undefined) {
      await wctx.repo.updateWhere('Issue', [row.id], { sortOrder }, { touchUpdatedAt: false });
      written = { ...row, sortOrder };
    }
    await hooks?.after(item, written, check);
    updated.push({
      id: row.id,
      identifier: row.number === null ? team.key : issueIdentifier(team.key, row.number),
    });
  }

  return { updated, skipped };
}
