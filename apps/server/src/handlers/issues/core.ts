/**
 * The rules of `issue.create` and `issue.update` (SPEC-011 §4.1–§4.8, §6.1), written against
 * `IssueAccess` (reads and locks) and the repo (writes), so the unit tests run them in memory
 * while the handlers run them on Postgres (`access.ts`). The pure checks live in the domain
 * package (`issue.ts`), which the client's `optimistic` calls too.
 *
 * Lock order (SPEC-011 §4.8): create takes the team row `FOR SHARE`, then `FOR KEY SHARE` on the
 * status and the labels it writes (status first, labels in ascending id), then the team's counter
 * (`newIssuePosition`), then inserts. Update takes `FOR KEY SHARE` on the status and labels it
 * sets, then the issue row (`lockIssueForWrite`, mode `edit`). References were resolved before
 * these locks, so every status and label is **re-read** under its lock: one gone meanwhile is
 * `CONFLICT` (E19, E22), and INV-06, INV-07 and INV-20 are checked on the re-read rows.
 *
 * PLAN-011 S6: `issue.create` also writes the issue's IssueContent (`EMPTY_DOC` when no description,
 * version 1), its search text and its `created` history entry, Issue first (§5.1). `issue.update`
 * writes one `updated` entry (or a fold) after the issue lock. `issue.updateDescription` locks the
 * issue in `edit` mode, re-reads the content's version under it (stale `baseVersion` is
 * `CONFLICT`, D3), claims the document's inline files and bumps the version.
 */
import {
  DESCRIPTION_MESSAGES,
  DOC_MAX_BYTES,
  docJsonBytes,
  EMPTY_DOC,
  inv20Problem,
  issueChangeSet,
  issueEstimateProblem,
  issueLabelProblem,
  issueLockModeOf,
  issueStatusProblem,
  mergeLabels,
  normalizeTitle,
  sameDocJson,
  statusSideEffects,
  type Actor,
  type DocNodeJSON,
  type EstimateScale,
  type IssueChangeSet,
  type IssueLabelFacts,
  type IssueLockMode,
  type StatusCategory,
} from '@surface/domain';
import { docFileIds, docToText, markdownToDoc, validateDoc } from '@surface/editor/schema';
import type { DomainEvent, OrderContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { refNotFound } from '../../executor/refs/sources.js';
import {
  writeCreatedHistory,
  writeUpdatedHistory,
  type HistoryAccess,
  type HistoryWriteContext,
} from '../../issues/history.js';
import type { LockedIssue } from '../../issues/lifecycle.js';
import { lockPlan, placeInRespace, placeKeys, planRespace, type Placement } from './order.js';
import type { ModelPatch, ModelRow } from '../../sync/models.js';
import type { Repo } from '../../sync/repo.js';

export type IssueRow = ModelRow<'Issue'>;
export type LabelRow = ModelRow<'Label'>;

/** What the issue rules read about a team. */
export interface IssueTeam {
  readonly id: string;
  readonly key: string;
  readonly defaultStatusId: string;
  readonly estimateScale: EstimateScale;
  readonly estimateExtended: boolean;
  readonly estimateAllowZero: boolean;
}

export interface StatusFacts {
  readonly id: string;
  readonly teamId: string;
  readonly category: StatusCategory;
}

/** An issue's IssueContent, as stored. */
export interface StoredContent {
  readonly description: unknown;
  readonly version: number;
}

/** Reads and locks, in the order of §4.8. Every method runs in the operation's transaction. */
export interface IssueAccess extends HistoryAccess {
  /**
   * The order lock (SPEC-020 §4.3 item 3): first in the order, before every row lock. Shared for a
   * move or a create, **exclusive** for a re-space (item 6).
   */
  lockOrder(exclusive?: boolean): Promise<void>;
  /** The team row `FOR SHARE` (create); undefined when it is gone. */
  shareTeam(teamId: string): Promise<IssueTeam | undefined>;
  /** The team row without a lock (update, before the issue lock); undefined when it is gone. */
  readTeam(teamId: string): Promise<IssueTeam | undefined>;
  /** The status `FOR KEY SHARE`; undefined when it is gone. */
  shareStatus(statusId: string): Promise<StatusFacts | undefined>;
  /** The labels `FOR KEY SHARE`, locked in ascending id; labels that are gone are left out. */
  shareLabels(labelIds: readonly string[]): Promise<LabelRow[]>;
  /** Labels without a lock (the groups of labels being added). */
  readLabels(labelIds: readonly string[]): Promise<LabelRow[]>;
  /** A status's category without a lock (the issue's current status, for §4.6). */
  statusCategory(statusId: string): Promise<StatusCategory | undefined>;
  /** The team's next number and the new issue's sort key, under the counter lock (§4.5). */
  position(teamId: string): Promise<{ readonly number: number; readonly sortOrder: string }>;
  /**
   * `lockIssueForWrite` in `mode`, the mode the lifecycle rule table gives the operation
   * (SPEC-015 §4.3): in `edit`, archived and deleted issues are `CONFLICT` (§6.1).
   */
  lockIssue(issueId: string, mode: IssueLockMode): Promise<LockedIssue>;
  /**
   * `lockIssuesForWrite` (PLAN-022 S9a): a chunk's issues in **one statement, ascending id**,
   * filtered by the actor's groups and an API key's teams. A missing issue and an invisible one
   * are both absent; it never throws and applies no mode (a bulk call skips a refused element).
   */
  lockIssues(issueIds: readonly string[]): Promise<LockedIssue[]>;
  /** `ENG-42` for each row, in one plain read after the locks: the words of a refusal. */
  identifiersOf(
    rows: readonly {
      readonly id: string;
      readonly teamId: string;
      readonly number: number | null;
    }[],
  ): Promise<Map<string, string>>;
  /** The issue's IssueContent without a lock (the issue lock covers it); undefined when absent. */
  readContent(issueId: string): Promise<StoredContent | undefined>;
  /**
   * `claimInlineFiles(…, doc, issue, actor, 'description')` (SPEC-014 §4.3): the document to
   * store, or `INVALID_INPUT` on `description`.
   */
  claimFiles(
    doc: DocNodeJSON,
    issue: { readonly id: string; readonly teamId: string },
  ): Promise<DocNodeJSON>;
  /** Writes the server-only `issue_search_text` row (§4.3), in the content's transaction. */
  setSearchText(issueId: string, text: string): Promise<void>;
  /**
   * The order key of a move's neighbour, or undefined when it is gone or the actor can't see it
   * (their sync groups, then an API key's teams). Archived and deleted issues still answer (SPEC-020
   * §4.3 item 2). A plain read: neighbours are never locked.
   */
  neighbourKey(issueId: string): Promise<string | undefined>;
  /**
   * The smallest key above `key` (byte order) among the live issues the actor can see, the issues
   * in `excluding` (the call's moved issues) left out; undefined when none (SPEC-020 §4.3 item 3).
   * The same visibility as `neighbourKey`, so a private issue never moves the answer.
   */
  visibleKeyAbove(key: string, excluding: readonly string[]): Promise<string | undefined>;
  /** The largest key below `key`, the same way. */
  visibleKeyBelow(key: string, excluding: readonly string[]): Promise<string | undefined>;
  /**
   * The issues next to `key` in the whole order, **every** issue whatever its state and whoever
   * can see it (a re-space rewrites hidden rows too, SPEC-020 §4.3 item 6): up to `width + 1` with
   * a key below `key`, nearest first, and up to `width + 1` at or above it, nearest first;
   * `excluding` left out. A plain read, no lock. Only the order planner uses it; its answer never
   * leaves the server.
   */
  keysAround(
    key: string,
    width: number,
    excluding: readonly string[],
  ): Promise<{ readonly below: OrderRow[]; readonly above: OrderRow[] }>;
  /**
   * `SELECT … FOR UPDATE` of these issues in **one statement, ascending id**, with no visibility
   * filter (a re-space locks hidden rows too); returns the rows that exist, with their keys, which
   * is the plan's re-read under the locks.
   */
  lockOrderRows(ids: readonly string[]): Promise<OrderRow[]>;
}

/** An issue's place in the order: what a re-space reads and rewrites. */
export interface OrderRow {
  readonly id: string;
  readonly sortOrder: string;
}

/** What the rules need from the operation besides reads and writes. */
export interface IssueWriteContext {
  readonly access: IssueAccess;
  readonly repo: Repo;
  readonly emit: (event: DomainEvent) => void;
  readonly now: Date;
  /** The operation's actor: who history entries name (§4.4). */
  readonly actor: Actor;
  /**
   * `ctx.order` of the executor (SPEC-020 §4.3 item 6): the mode, the jitter and random sources
   * and the key limit.
   */
  readonly order: OrderContext;
  /** One `warn` line, with no issue ids or titles. */
  readonly warn: (fields: Record<string, unknown>, message: string) => void;
}

function historyContext(ctx: IssueWriteContext): HistoryWriteContext {
  return { access: ctx.access, repo: ctx.repo, actor: ctx.actor, now: ctx.now };
}

export const STATUS_GONE = 'That status was deleted. Choose another status.';
export const LABEL_GONE = 'That label was deleted. Choose another label.';

function invalid(path: readonly (string | number)[], message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path, message }] });
}

function conflict(path: readonly (string | number)[], message: string): SurfaceError {
  return new SurfaceError('CONFLICT', message, { issues: [{ path, message }] });
}

function labelFacts(row: LabelRow): IssueLabelFacts {
  return {
    id: row.id,
    name: row.name,
    teamId: row.teamId,
    parentId: row.parentId,
    isGroup: row.isGroup,
    exclusive: row.exclusive,
    archivedAt: row.archivedAt,
  };
}

/** Unique ids in ascending order: the order key locks are taken in (§4.8). */
function ascending(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort();
}

/** Re-reads the status under its key lock; one deleted since resolution is `CONFLICT` (E19). */
async function lockedStatus(access: IssueAccess, statusId: string): Promise<StatusFacts> {
  const status = await access.shareStatus(statusId);
  if (status === undefined) throw conflict(['status'], STATUS_GONE);
  return status;
}

/**
 * Checks a locked status for an issue of `team` (INV-06, §4.6). A status resolves within the
 * issue's team (§6.4), so one of another team reads exactly like an unknown status.
 */
function checkStatus(status: StatusFacts, team: IssueTeam, statusRef: string | undefined): void {
  if (status.teamId !== team.id) {
    throw refNotFound('StatusRef', statusRef ?? status.id, ['status'], {
      id: team.id,
      key: team.key,
    });
  }
  const problem = issueStatusProblem(status.category);
  if (problem !== undefined) throw invalid(['status'], problem);
}

/**
 * Re-reads the labels being added under their key locks (ascending id), and reads their groups.
 * A label gone meanwhile is `CONFLICT` (E22). Returns every label the rules need, by id.
 */
async function lockedLabels(
  access: IssueAccess,
  labelIds: readonly string[],
  field: string,
): Promise<Map<string, IssueLabelFacts>> {
  const facts = await lockLabelFacts(access, labelIds);
  requireLabels(facts, labelIds, field);
  await addLabelGroups(access, facts);
  return facts;
}

/** Locks the labels `FOR KEY SHARE` in ascending id; a label that is gone is left out. */
async function lockLabelFacts(
  access: IssueAccess,
  labelIds: readonly string[],
): Promise<Map<string, IssueLabelFacts>> {
  const facts = new Map<string, IssueLabelFacts>();
  if (labelIds.length === 0) return facts;
  for (const row of await access.shareLabels(ascending(labelIds)))
    facts.set(row.id, labelFacts(row));
  return facts;
}

/** A label gone since resolution is `CONFLICT` (E22). */
export function requireLabels(
  facts: ReadonlyMap<string, IssueLabelFacts>,
  labelIds: readonly string[],
  field: string,
): void {
  const gone = labelIds.findIndex((id) => !facts.has(id));
  if (gone >= 0) throw conflict([field, gone], LABEL_GONE);
}

/** Reads the groups of the locked labels (a plain read), so INV-07 can see them. */
export async function addLabelGroups(
  access: IssueAccess,
  facts: Map<string, IssueLabelFacts>,
): Promise<void> {
  const groupIds = [...facts.values()].flatMap((l) =>
    l.parentId !== null && !facts.has(l.parentId) ? [l.parentId] : [],
  );
  if (groupIds.length > 0) {
    for (const row of await access.readLabels(ascending(groupIds))) {
      facts.set(row.id, labelFacts(row));
    }
  }
}

/** Refuses a newly added label that breaks §4.2 (INV-06, a group, archived: SPEC-010 E12, E13). */
function checkNewLabels(
  labelIds: readonly string[],
  isNew: (id: string) => boolean,
  facts: ReadonlyMap<string, IssueLabelFacts>,
  team: { readonly id: string; readonly key: string },
  field: string,
): void {
  labelIds.forEach((id, index) => {
    const label = facts.get(id);
    if (label === undefined || !isNew(id)) return;
    const problem = issueLabelProblem(label, team.id, team.key, facts);
    if (problem !== undefined) throw invalid([field, index], problem);
  });
}

function checkEstimate(team: IssueTeam, estimate: number | null): void {
  const config = {
    scale: team.estimateScale,
    extended: team.estimateExtended,
    allowZero: team.estimateAllowZero,
  };
  const problem = issueEstimateProblem(config, team.key, estimate);
  if (problem !== undefined) throw invalid(['estimate'], problem);
}

function checkInv20(
  stamps: { startedAt: Date | null; completedAt: Date | null; canceledAt: Date | null },
  category: StatusCategory,
): void {
  // A bug, never bad input: the side effects always satisfy INV-20 (domain property test).
  const problem = inv20Problem(stamps, category);
  if (problem !== undefined) throw new Error(`INV-20 broken: ${problem}`);
}

/**
 * The input description as a valid document (§4.3, Q12): Markdown is converted first (the
 * operation input already capped its length at 200 KB, so parsing is bounded), then the document is
 * validated and measured against `DOC_MAX_BYTES.description` (Q9). An empty description is valid.
 */
export function descriptionDoc(input: string | object): DocNodeJSON {
  const result = validateDoc(typeof input === 'string' ? markdownToDoc(input) : input);
  if (!result.ok) {
    const [first] = result.problems;
    throw new SurfaceError('INVALID_INPUT', first?.message ?? 'Description is not a document.', {
      issues: result.problems.map((p) => ({
        path: ['description', ...p.path],
        message: p.message,
      })),
    });
  }
  if (docJsonBytes(result.doc) > DOC_MAX_BYTES.description) {
    throw invalid(['description'], DESCRIPTION_MESSAGES.tooLong);
  }
  return result.doc;
}

/** True for a description with no text and no file: the creator fold's default (§4.4). */
export function isEmptyDescription(doc: DocNodeJSON): boolean {
  return docToText(doc).trim() === '' && docFileIds(doc).length === 0;
}

// ---------------------------------------------------------------------------------------------

export interface CreateIssueInput {
  readonly id: string;
  /** The team the executor resolved, and the input's spelling of it for messages. */
  readonly team: { readonly id: string };
  readonly teamRef: string;
  readonly title: string;
  /** Resolved within the team; the team's default status when absent (AC-1). */
  readonly statusId?: string | undefined;
  /** The input's spelling of the status, for messages. */
  readonly statusRef?: string | undefined;
  readonly priority?: number | undefined;
  readonly assigneeId: string | null;
  /** Resolved label ids, in input order. */
  readonly labelIds: readonly string[];
  readonly estimate: number | null;
  readonly dueDate: string | null;
  /** The actor (for `api`/`mcp`, the key's owner). Never null (§4.1). */
  readonly creatorId: string;
  /** Validated (`descriptionDoc`); `EMPTY_DOC` when absent (§4.3). */
  readonly description?: DocNodeJSON | undefined;
}

/** `issue.create` (AC-1, AC-2, AC-4, §4.6): returns the inserted row. */
export async function createIssue(
  ctx: IssueWriteContext,
  input: CreateIssueInput,
): Promise<IssueRow> {
  const { access, repo, now } = ctx;
  // SPEC-011 §4.8: the order lock comes before the team row, so a re-space never waits on a create.
  await access.lockOrder();
  const team = await access.shareTeam(input.team.id);
  // Resolved and visible at step 7; gone only if deleted since, so it reads like an unknown team.
  if (team === undefined) throw refNotFound('TeamRef', input.teamRef, ['team']);

  const status = await lockedStatus(access, input.statusId ?? team.defaultStatusId);
  checkStatus(status, team, input.statusRef);
  const facts = await lockedLabels(access, input.labelIds, 'labels');
  checkNewLabels(input.labelIds, () => true, facts, team, 'labels');
  const merged = mergeLabels([], input.labelIds, [], facts);
  if (!merged.ok) throw invalid(['labels'], merged.problem);
  checkEstimate(team, input.estimate);

  // The counter lock comes after the key locks (§4.8), and the sort key is read under it (§4.5).
  const { number, sortOrder } = await access.position(team.id);
  const stamps = statusSideEffects<Date>(null, status.category, now, {
    startedAt: null,
    completedAt: null,
    canceledAt: null,
  });
  checkInv20(stamps, status.category);
  const row = await repo.insert('Issue', {
    id: input.id,
    teamId: team.id,
    number,
    title: normalizeTitle(input.title),
    statusId: status.id,
    priority: input.priority ?? 0,
    assigneeId: input.assigneeId,
    labelIds: merged.labelIds,
    estimate: input.estimate,
    dueDate: input.dueDate,
    sortOrder,
    creatorId: input.creatorId,
    ...stamps,
  });
  // Content and history after the Issue, so the repo logs the Issue's `I` first (§5.1, §5.3 step
  // 5). The new row is this transaction's: no other writer can see it, so it is the issue lock.
  const description = await access.claimFiles(input.description ?? EMPTY_DOC, row);
  await repo.insert('IssueContent', {
    id: row.id,
    issueId: row.id,
    teamId: row.teamId,
    description,
    version: 1,
  });
  await access.setSearchText(row.id, docToText(description));
  await writeCreatedHistory(historyContext(ctx), row, {
    defaultStatusId: team.defaultStatusId,
    descriptionEmpty: isEmptyDescription(description),
  });
  ctx.emit({
    type: 'issue.created',
    subject: { type: 'issue', id: row.id },
    data: { teamId: row.teamId, number: row.number, assigneeId: row.assigneeId },
  });
  return row;
}

export interface UpdateIssueInput {
  readonly issueId: string;
  /** The issue's team as the executor resolved it; the team never changes in M1. */
  readonly teamId: string;
  readonly title?: string | undefined;
  readonly statusId?: string | undefined;
  /** The input's spelling of the status, for messages. */
  readonly statusRef?: string | undefined;
  readonly priority?: number | undefined;
  /** `null` clears; `undefined` leaves it. */
  readonly assigneeId?: string | null | undefined;
  readonly estimate?: number | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly addLabelIds: readonly string[];
  readonly removeLabelIds: readonly string[];
  /**
   * The resolved neighbours of `position` (SPEC-020 §4.3). Undefined when the input had no
   * `position`; an id is undefined when that neighbour didn't resolve (absent).
   */
  readonly position?:
    { readonly afterId?: string | undefined; readonly beforeId?: string | undefined } | undefined;
}

/**
 * The order key of a move, or undefined when there is no position or both neighbours are absent
 * (SPEC-020 §4.3 items 2-4). Normal mode throws `RespaceNeeded` for a key over the limit, before
 * any write; the re-space rerun writes the runs (`order.ts`) and returns this issue's key.
 */
async function placedKey(
  ctx: IssueWriteContext,
  placement: Placement | undefined,
  plan: Awaited<ReturnType<typeof planRespace>> | undefined,
): Promise<string | undefined> {
  if (placement === undefined) return undefined;
  const keys =
    plan === undefined
      ? await placeKeys(ctx, [placement])
      : await placeInRespace(ctx, plan, [placement]);
  return keys.get(placement.id);
}

/**
 * The four steps of an edit (PLAN-022 S9a), shared by `issue.update` and, later, the bulk handler,
 * so the rules exist once: (1) `lockUpdateKeys`, (2) the issue lock (`access.lockIssue`),
 * (3) `checkUpdate`, which writes nothing, (4) `writeUpdate`. `updateIssue` runs them in this
 * order, so a single call keeps its lock order, its error order, its no-op and its history.
 */

/** What step 1 locked: the statuses and labels an edit sets that are still there (§4.8). */
export interface UpdateKeys {
  /** The locked statuses, by id; one deleted since resolution is absent. */
  readonly statuses: ReadonlyMap<string, StatusFacts>;
  /** The locked labels, by id; one deleted since resolution is absent. */
  readonly labels: Map<string, IssueLabelFacts>;
}

/**
 * Step 1, the key locks (SPEC-011 §4.8, AC-20): statuses in ascending id, then labels in ascending
 * id, each `FOR KEY SHARE`, for one call or a whole chunk (one list in). It throws nothing: what is
 * gone is absent from the answer, and the caller decides (a single call is `CONFLICT`, E19, E22).
 * Statuses are locked one statement each; S9b batches them for a chunk.
 */
export async function lockUpdateKeys(
  access: IssueAccess,
  statusIds: readonly string[],
  labelIds: readonly string[],
): Promise<UpdateKeys> {
  const statuses = new Map<string, StatusFacts>();
  for (const id of ascending(statusIds)) {
    const status = await access.shareStatus(id);
    if (status !== undefined) statuses.set(id, status);
  }
  return { statuses, labels: await lockLabelFacts(access, labelIds) };
}

/** The fields an edit leaves the issue with (only what step 3 computed). */
export interface UpdatedFields {
  readonly title: string;
  readonly statusId: string;
  readonly priority: number;
  readonly assigneeId: string | null;
  readonly labelIds: readonly string[];
  readonly estimate: number | null;
  readonly dueDate: string | null;
}

/** Step 3's answer: the issue after the edit and what changed. */
export interface UpdateCheck {
  readonly after: UpdatedFields;
  readonly changes: IssueChangeSet;
}

/**
 * Step 3, `checkUpdate`: every rule of an edit, over the locked issue and the locked keys, with
 * **no write**. Order of refusals: the issue moved to another team, the issue named as its own
 * neighbour, the status, both label lists, the new labels, the label merge (INV-07), then the
 * estimate when it changes (E8). The issue's own archived or deleted `CONFLICT` came first, at the
 * lock (AC-23). Only a plain read of the groups of current labels happens here (§4.8).
 */
export async function checkUpdate(
  access: IssueAccess,
  team: IssueTeam,
  issue: LockedIssue,
  keys: { readonly status: StatusFacts | undefined; readonly labels: Map<string, IssueLabelFacts> },
  input: UpdateIssueInput,
): Promise<UpdateCheck> {
  const { status, labels: facts } = keys;
  if (issue.teamId !== team.id) {
    throw new SurfaceError('CONFLICT', 'This issue moved to another team. Reload and try again.');
  }
  const { afterId, beforeId } = input.position ?? {};
  // Compared after resolution, so `ENG-42` and its UUID are the same issue (SPEC-020 §4.3 item 1).
  if (afterId === issue.id || beforeId === issue.id) {
    throw invalid(
      ['position', afterId === issue.id ? 'after' : 'before'],
      "An issue can't be placed next to itself.",
    );
  }
  if (status !== undefined) checkStatus(status, team, input.statusRef);
  const both = input.addLabelIds.findIndex((id) => input.removeLabelIds.includes(id));
  if (both >= 0) {
    throw invalid(['addLabels', both], "A label can't be in both addLabels and removeLabels.");
  }

  checkNewLabels(input.addLabelIds, (id) => !issue.labelIds.includes(id), facts, team, 'addLabels');
  // An add replaces a current label of the same exclusive group (D20), so the rules need the
  // current labels' groups too. A plain read: no key lock is taken after the issue lock (§4.8).
  const unread =
    input.addLabelIds.length === 0 ? [] : issue.labelIds.filter((id) => !facts.has(id));
  if (unread.length > 0) {
    for (const row of await access.readLabels(ascending(unread)))
      facts.set(row.id, labelFacts(row));
  }
  const merged = mergeLabels(issue.labelIds, input.addLabelIds, input.removeLabelIds, facts);
  if (!merged.ok) throw invalid(['addLabels'], merged.problem);

  const after: UpdatedFields = {
    title: input.title === undefined ? issue.title : normalizeTitle(input.title),
    statusId: status?.id ?? issue.statusId,
    priority: input.priority ?? issue.priority,
    assigneeId: input.assigneeId === undefined ? issue.assigneeId : input.assigneeId,
    labelIds: merged.labelIds,
    estimate: input.estimate === undefined ? issue.estimate : input.estimate,
    dueDate: input.dueDate === undefined ? issue.dueDate : input.dueDate,
  };
  const changes = issueChangeSet(issue, after);
  // E8: only an estimate this edit changes is checked against the scale.
  if (changes.estimate !== undefined) checkEstimate(team, after.estimate);
  return { after, changes };
}

/**
 * Step 4, `writeUpdate`: the patch (only the fields that change, so a concurrent edit of another
 * field keeps its value, NFR-07) with the §4.6 status side effects, `repo.update`, one history
 * entry or a fold (§4.4), and the `issue.updated` event. Call it only for a change that is not
 * empty, under the issue lock. `sortOrder`, when a move placed the issue, goes in the same patch.
 */
export async function writeUpdate(
  ctx: IssueWriteContext,
  team: IssueTeam,
  issue: LockedIssue,
  status: StatusFacts | undefined,
  check: UpdateCheck,
  sortOrder: string | undefined,
): Promise<IssueRow> {
  const { access, repo, now } = ctx;
  const { after, changes } = check;
  const patch: ModelPatch<'Issue'> = {
    ...(changes.title && { title: after.title }),
    ...(changes.statusId && { statusId: after.statusId }),
    ...(changes.priority && { priority: after.priority }),
    ...(changes.assigneeId && { assigneeId: after.assigneeId }),
    ...(changes.labelIds && { labelIds: [...after.labelIds] }),
    ...(changes.estimate && { estimate: after.estimate }),
    ...(changes.dueDate && { dueDate: after.dueDate }),
    ...(sortOrder !== undefined && { sortOrder }),
  };
  if (status !== undefined && changes.statusId !== undefined) {
    const from = await access.statusCategory(issue.statusId);
    const stamps = statusSideEffects<Date>(from ?? null, status.category, now, issue);
    checkInv20(stamps, status.category);
    if (stamps.startedAt !== issue.startedAt) patch.startedAt = stamps.startedAt;
    if (stamps.completedAt !== issue.completedAt) patch.completedAt = stamps.completedAt;
    if (stamps.canceledAt !== issue.canceledAt) patch.canceledAt = stamps.canceledAt;
  }
  const row = await repo.update('Issue', issue.id, patch);
  // One entry with every changed field, or a fold (§4.4), under the issue lock taken above.
  await writeUpdatedHistory(historyContext(ctx), issue, changes, {
    defaultStatusId: team.defaultStatusId,
  });
  ctx.emit({ type: 'issue.updated', subject: { type: 'issue', id: issue.id }, changes });
  return row;
}

/**
 * `issue.update` (AC-1, AC-3, AC-4, AC-23, E8, E12, E19, E22): writes only the fields that change,
 * with the §4.6 side effects; a no-op writes nothing and emits nothing. Returns the issue as
 * stored afterwards, and what changed.
 */
export async function updateIssue(
  ctx: IssueWriteContext,
  input: UpdateIssueInput,
): Promise<{ readonly row: IssueRow; readonly changes: IssueChangeSet }> {
  const { access, repo } = ctx;
  // SPEC-011 §4.8: the order lock comes before every row lock, and only a move takes it: shared,
  // or exclusive in the re-space rerun (SPEC-020 §4.3 item 6).
  const respace = input.position !== undefined && ctx.order.respace;
  if (input.position !== undefined) await access.lockOrder(respace);
  // Read before any lock: the team's key and estimate settings. A plain read takes no lock, so
  // nothing about the team is read under the issue lock (§4.8).
  const team = await access.readTeam(input.teamId);
  if (team === undefined) throw refNotFound('IssueRef', input.issueId, ['issue']);

  // (1) Key locks on what the edit sets, before the issue lock (§4.8, AC-20). A status or label
  // deleted since resolution is CONFLICT before the issue is looked at (E19, E22).
  const keys = await lockUpdateKeys(
    access,
    input.statusId === undefined ? [] : [input.statusId],
    input.addLabelIds,
  );
  const status = input.statusId === undefined ? undefined : keys.statuses.get(input.statusId);
  if (input.statusId !== undefined && status === undefined) {
    throw conflict(['status'], STATUS_GONE);
  }
  requireLabels(keys.labels, input.addLabelIds, 'addLabels');
  await addLabelGroups(access, keys.labels);
  // Re-space rerun: the runs are planned with plain reads and locked, with this issue, in ONE
  // ascending-id statement, so this issue's own lock must not come before them (item 6).
  const placement: Placement | undefined =
    input.position === undefined
      ? undefined
      : { id: input.issueId, after: input.position.afterId, before: input.position.beforeId };
  const plan = respace && placement !== undefined ? await planRespace(ctx, [placement]) : undefined;
  if (plan !== undefined) await lockPlan(ctx, plan, [input.issueId]);
  // (2) The issue's own state is checked first (AC-23): an archived or deleted issue is CONFLICT
  // whatever else the edit gets wrong, so the input checks run after the issue lock.
  const issue = await access.lockIssue(input.issueId, issueLockModeOf('issue.update'));
  // (3) Every rule, no write.
  const check = await checkUpdate(access, team, issue, { status, labels: keys.labels }, input);
  // After the property checks (a refusal there writes nothing); undefined when both neighbours are
  // absent, which ignores `position` and applies the rest (SPEC-020 §4.3 item 2).
  const sortOrder = await placedKey(ctx, placement, plan);
  if (Object.keys(check.changes).length === 0) {
    // E12: nothing changes, so nothing is written, logged or emitted.
    if (sortOrder === undefined) return { row: issue, changes: check.changes };
    // A position-only change: no history, no event, no `updatedAt` (§4.3 item 5, D10).
    await repo.updateWhere('Issue', [issue.id], { sortOrder }, { touchUpdatedAt: false });
    return { row: { ...issue, sortOrder }, changes: check.changes };
  }
  // (4) The write.
  const row = await writeUpdate(ctx, team, issue, status, check, sortOrder);
  return { row, changes: check.changes };
}

export interface UpdateDescriptionInput {
  readonly issueId: string;
  readonly baseVersion: number;
  /** Validated (`descriptionDoc`). */
  readonly description: DocNodeJSON;
}

/**
 * `issue.updateDescription` (§3.3, §6.1; AC-6, AC-23, E10): locks the issue in `edit` mode
 * (archived and deleted are `CONFLICT`), re-reads the content's version under the lock, refuses a
 * stale `baseVersion` with `CONFLICT` and no extra fields (D3), claims the inline files, then bumps
 * the version and writes the search text. A save that changes the document also moves the
 * issue's `updatedAt` (§4.1) and writes `description: true` history, folded (§4.4, E21); a save
 * of the same document only bumps the version, like `comment.update` (SPEC-013 E22).
 */
export async function updateDescription(
  ctx: IssueWriteContext,
  input: UpdateDescriptionInput,
): Promise<{ readonly row: IssueRow; readonly version: number }> {
  const { access, repo } = ctx;
  const issue = await access.lockIssue(input.issueId, issueLockModeOf('issue.updateDescription'));
  const content = await access.readContent(issue.id);
  if (content === undefined) {
    // Issues created before PLAN-011 S6 have no content row; nothing is released (plan §3).
    throw new Error(
      `Issue ${issue.id} has no IssueContent row (created before PLAN-011 S6). Recreate the development database.`,
    );
  }
  if (content.version !== input.baseVersion) {
    throw new SurfaceError('CONFLICT', DESCRIPTION_MESSAGES.stale);
  }
  const description = await access.claimFiles(input.description, issue);
  const changed = !sameDocJson(description, content.description);
  const version = content.version + 1;
  let row: IssueRow = issue;
  if (changed) row = await repo.update('Issue', issue.id, {});
  await repo.update('IssueContent', issue.id, { description, version });
  await access.setSearchText(issue.id, docToText(description));
  if (changed) {
    await writeUpdatedHistory(
      historyContext(ctx),
      issue,
      {},
      { description: { empty: isEmptyDescription(description) } },
    );
    ctx.emit({
      type: 'issue.updated',
      subject: { type: 'issue', id: issue.id },
      data: { description: true, version },
    });
  }
  return { row, version };
}
