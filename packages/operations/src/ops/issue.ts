/**
 * Issue operations (SPEC-011 §6.1; PLAN-011 S4): create, update, get, list, count, groupBy.
 * Anyone who can see a team can create and edit its issues (§5.6, Q3), so the permission is
 * `p.any()`: visibility is the executor's check on every reference, and a private team's issue is
 * `NOT_FOUND` before any permission check. Statuses and labels of `issue.update` resolve within
 * the issue's own team (`scopedTo(…, 'issue')`), never a team named elsewhere.
 *
 * `IssueOutput` carries the description (Markdown and editor JSON, Q12) and its `version` since S6,
 * `attachments` since PLAN-014 S4a (SPEC-014 §6.2, additive). `reactions` came with PLAN-013
 * S4. `issue.create` and `issue.updateDescription` take the description as editor JSON or as a
 * Markdown string of at most 200 KB: this package can't import the editor, so the server converts
 * and validates it (`validateDoc`), and optimistic code predicts nothing for Markdown (§6.2).
 *
 * Optimistic updates call the same domain rules as the handlers (`@surface/domain` `issue.ts`),
 * so the client predicts what the server commits, apart from the number and `sortOrder` (§6.2).
 */
import {
  cyclePromotesStatus,
  DESCRIPTION_MESSAGES,
  descriptionInputBytes,
  DOC_MAX_BYTES,
  FilterSchema,
  CycleRef,
  IssueRef,
  MilestoneRef,
  ProjectRef,
  issueEstimateProblem,
  issueLabelProblem,
  issueStatusProblem,
  issueTitleProblem,
  ISSUE_LABEL_LIMIT,
  isStatusCategory,
  jitterFromId,
  keyBefore,
  keyBetween,
  LabelRef,
  lifecycleOf,
  mergeLabels,
  normalizeTitle,
  orAbsent,
  parseLabelRef,
  sameDocJson,
  scopedTo,
  STATUS_CATEGORIES,
  StatusRef,
  statusSideEffects,
  canTriage,
  TRIAGE_MESSAGES,
  triageEntry,
  triageSideEffects,
  TeamRef,
  UserRef,
  type CategoryTimestamps,
  type EstimateConfig,
  type EstimateScale,
  type IssueLabelFacts,
  type StatusCategory,
} from '@surface/domain';
import type { MovePosition } from '@surface/domain';
import { z } from 'zod';
import { defineOperation, type InverseRead, type OperationCall } from '../define.js';
import { idList, orderInverse, scratchStore } from './inverse-support.js';
import { connectionOf, countInput, CountOutput, listInput } from '../list.js';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { AttachmentSummarySchema } from './attachment.js';
import { ReactionSummariesSchema } from './reaction.js';
import { Timestamp } from './shared.js';

// ---------------------------------------------------------------------------------------------
// Shapes

/** 1–255 characters after trimming; line breaks become spaces (§4.1, Q5). */
const IssueTitle = z
  .string()
  .max(10_000, 'Title must be 255 characters or fewer.')
  .superRefine((title, ctx) => {
    const problem = issueTitleProblem(title);
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem });
  });

const Priority = z
  .int('Priority must be a whole number from 0 (none) to 4 (low)')
  .min(0, 'Priority must be from 0 (none) to 4 (low)')
  .max(4, 'Priority must be from 0 (none) to 4 (low)');

const Estimate = z.int('Estimate must be a whole number, like 3');

const DueDate = z.iso.date('Due date must be a calendar date, like 2026-11-30');

// The same field schemas for `issue.bulkUpdate`'s patches (issue-bulk.ts), so the messages match.
export { Priority as IssuePriority, Estimate as IssueEstimate, DueDate as IssueDueDate };
export { IssueTitle };

const NewId = z
  .uuid({
    version: 'v7',
    error: 'Use a UUIDv7 for id, or leave it out and the server makes one',
  })
  .optional();

const Named = z.object({ id: z.uuid(), name: z.string() });

/**
 * A description: editor JSON (an object) or Markdown (a string), at most 200 KB (SPEC-011 Q9,
 * Q12). The length check runs here, before the server parses Markdown; the shape of the document is
 * the server's to check (`validateDoc`), with a path for each problem.
 */
export const DescriptionInput = z
  .union([
    z.string().meta({ description: 'Markdown' }),
    z.record(z.string(), z.unknown()).meta({
      description: 'Editor JSON: {"type": "doc", "content": [...]}',
    }),
  ])
  .superRefine((description, ctx) => {
    if (descriptionInputBytes(description) > DOC_MAX_BYTES.description) {
      ctx.addIssue({ code: 'custom', message: DESCRIPTION_MESSAGES.tooLong });
    }
  })
  .meta({ description: 'The description: Markdown, or editor JSON. At most 200 KB.' });

/** A description in an output: Markdown and editor JSON (Q12). */
const DescriptionOutput = z.object({
  markdown: z.string(),
  json: z.record(z.string(), z.unknown()),
});

/** One issue in a list (§6.1). `url` is absolute, on your Surface address: `https://surface.example.com/issue/ENG-42/<slug>` (D11). */
export const IssueSummarySchema = z.object({
  id: z.uuid(),
  identifier: z.string(),
  teamKey: z.string(),
  title: z.string(),
  status: z.object({ id: z.uuid(), name: z.string(), category: z.enum(STATUS_CATEGORIES) }),
  priority: z.int().min(0).max(4),
  assignee: Named.nullable(),
  labels: z.array(z.object({ id: z.uuid(), name: z.string(), color: z.string() })),
  estimate: z.int().nullable(),
  dueDate: z.iso.date().nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  completedAt: Timestamp.nullable(),
  archivedAt: Timestamp.nullable(),
  deletedAt: Timestamp.nullable(),
  deletedBy: Named.nullable(),
  url: z.string(),
  // SPEC-021 §6 (PLAN-021 S3), additive: what a view's server rows need to filter, group and order
  // like replica rows. `IssueOutput` already had `creator`, `startedAt` and `canceledAt`.
  sortOrder: z.string(),
  teamId: z.uuid(),
  creator: Named,
  startedAt: Timestamp.nullable(),
  canceledAt: Timestamp.nullable(),
});

export type IssueSummary = z.output<typeof IssueSummarySchema>;

/** One issue with every M1 field (§6.1). */
export const IssueOutputSchema = IssueSummarySchema.extend({
  /** As Markdown and as editor JSON (Q12); the empty description is `EMPTY_DOC`. */
  description: DescriptionOutput,
  /** The description's version: `issue.updateDescription`'s `baseVersion`. */
  version: z.int().min(1),
  /** The reactions on the issue itself, not its comments' (SPEC-013 §4.2; PLAN-013 S4). */
  reactions: ReactionSummariesSchema,
  /** Its attachments, oldest first (SPEC-014 §6.2; PLAN-014 S4a). */
  attachments: z.array(AttachmentSummarySchema),
});

export const ISSUE_GROUPINGS = ['status', 'assignee', 'priority', 'label', 'team'] as const;

/** At most this many groups (§6.1); the largest come first. */
export const ISSUE_GROUP_LIMIT = 500;

// ---------------------------------------------------------------------------------------------
// Optimistic helpers: the store's rows as the shared rules read them

function text(row: StoreRow | undefined, field: string): string | undefined {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
}

function nullableText(row: StoreRow, field: string): string | null {
  return text(row, field) ?? null;
}

function idsOf(row: StoreRow, field: string): string[] {
  const value = row[field];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function labelFacts(row: StoreRow): IssueLabelFacts | undefined {
  const id = text(row, 'id');
  const name = text(row, 'name');
  if (id === undefined || name === undefined) return undefined;
  return {
    id,
    name,
    teamId: nullableText(row, 'teamId'),
    parentId: nullableText(row, 'parentId'),
    isGroup: row['isGroup'] === true,
    exclusive: row['exclusive'] !== false,
    archivedAt: row['archivedAt'] ?? null,
  };
}

/** The labels an issue of `teamId` may carry or name: the team's and the workspace's. */
function usableLabels(store: OptimisticStore, teamId: string): Map<string, IssueLabelFacts> {
  const rows = [...store.find('Label', { teamId }), ...store.find('Label', { teamId: null })];
  const map = new Map<string, IssueLabelFacts>();
  for (const row of rows) {
    const facts = labelFacts(row);
    if (facts) map.set(facts.id, facts);
  }
  return map;
}

/**
 * The label `ref` names, like the server's `LabelRef` lookup scoped to the issue's team: an id
 * (any label the store holds), or a name or `Group/Label` among the team's labels first and then
 * the workspace's. Undefined when none or several match: the server answers those.
 */
function findLabel(
  store: OptimisticStore,
  usable: ReadonlyMap<string, IssueLabelFacts>,
  ref: string,
): IssueLabelFacts | undefined {
  const parsed = parseLabelRef(ref);
  if (parsed?.by === 'id') {
    const row = store.get('Label', parsed.id);
    return row && labelFacts(row);
  }
  if (parsed?.by !== 'name' && parsed?.by !== 'groupLabel') return undefined;
  const wanted = parsed.name.toLowerCase();
  const all = [...usable.values()];
  const matching = all.filter((l) => {
    if (l.name.toLowerCase() !== wanted) return false;
    if (parsed.by !== 'groupLabel') return true;
    const group = l.parentId === null ? undefined : usable.get(l.parentId);
    return group?.name.toLowerCase() === parsed.group.toLowerCase();
  });
  const inTeam = matching.filter((l) => l.teamId !== null);
  const pool = inTeam.length > 0 ? inTeam : matching;
  if (pool.length <= 1) return pool[0];
  const exact = pool.filter((l) => l.name === parsed.name);
  return exact.length === 1 ? exact[0] : undefined;
}

interface StoreStatus {
  readonly id: string;
  readonly category: StatusCategory;
}

/** A status of the team by id or name (any case; an exact-case match settles several). */
function findStatus(store: OptimisticStore, teamId: string, ref: string): StoreStatus | undefined {
  const rows = store.find('WorkflowStatus', { teamId });
  const lower = ref.trim().toLowerCase();
  const byId = rows.find((r) => text(r, 'id') === lower);
  let row = byId;
  if (row === undefined) {
    const named = rows.filter((r) => text(r, 'name')?.toLowerCase() === lower);
    const exact = named.filter((r) => text(r, 'name') === ref.trim());
    row = named.length === 1 ? named[0] : exact.length === 1 ? exact[0] : undefined;
  }
  const id = text(row, 'id');
  const category = text(row, 'category');
  return id !== undefined && isStatusCategory(category) ? { id, category } : undefined;
}

function firstUnstarted(store: OptimisticStore, teamId: string): StoreStatus | undefined {
  const position = (row: StoreRow) => text(row, 'position') ?? '';
  const row = store
    .find('WorkflowStatus', { teamId })
    .filter((r) => r['category'] === 'unstarted')
    .sort((a, b) => (position(a) < position(b) ? -1 : position(a) > position(b) ? 1 : 0))[0];
  const id = text(row, 'id');
  return id === undefined ? undefined : { id, category: 'unstarted' };
}

function categoryOf(store: OptimisticStore, statusId: string): StatusCategory | undefined {
  const category = text(store.get('WorkflowStatus', statusId), 'category');
  return isStatusCategory(category) ? category : undefined;
}

const SCALES: readonly EstimateScale[] = ['off', 'linear', 'exponential', 'fibonacci', 'tshirt'];

function estimateConfigOf(team: StoreRow): EstimateConfig {
  const scale = SCALES.find((s) => s === team['estimateScale']) ?? 'off';
  return {
    scale,
    extended: team['estimateExtended'] === true,
    allowZero: team['estimateAllowZero'] === true,
  };
}

function timestamps(row: StoreRow): CategoryTimestamps<string> {
  return {
    startedAt: nullableText(row, 'startedAt'),
    completedAt: nullableText(row, 'completedAt'),
    canceledAt: nullableText(row, 'canceledAt'),
  };
}

/** The lowest `sortOrder` among the team's issues the store holds, in byte order. */
function lowestSortOrder(store: OptimisticStore, teamId: string): string | null {
  let lowest: string | null = null;
  for (const row of store.find('Issue', { teamId })) {
    const key = text(row, 'sortOrder');
    if (key !== undefined && (lowest === null || key < lowest)) lowest = key;
  }
  return lowest;
}

/**
 * The key a move predicts (SPEC-020 §4.3 items 2-4), over the neighbours the store holds: a
 * neighbour it lacks is absent, as on the server (E21), and both absent means no key. The same
 * bounds as the server's `bounds`: after A goes between A and the key above A (or `before`, when
 * that is above A); before B goes between the key below B and B. The jitter comes from the id, so
 * every replay gives the same key. No re-space is predicted: the server's key replaces this one.
 */
function predictedKey(
  store: OptimisticStore,
  movedId: string,
  position: { readonly after?: string | null; readonly before?: string | null },
): string | undefined {
  const keyOf = (ref: string | null | undefined): string | undefined => {
    if (ref === null || ref === undefined) return undefined;
    const row = store.get('Issue', ref);
    // An issue can't be placed next to itself: the server refuses, the client predicts nothing.
    if (text(row, 'id') === movedId) return undefined;
    return text(row, 'sortOrder');
  };
  const afterKey = keyOf(position.after);
  const beforeKey = keyOf(position.before);
  const skip = new Set([movedId]);
  let lo: string | null;
  let hi: string | null;
  if (afterKey !== undefined && position.after !== null && position.after !== undefined) {
    lo = afterKey;
    hi =
      beforeKey !== undefined && beforeKey > afterKey
        ? beforeKey
        : (text(store.neighbour('Issue', position.after, 'next', skip), 'sortOrder') ?? null);
  } else if (beforeKey !== undefined && position.before !== null && position.before !== undefined) {
    lo = text(store.neighbour('Issue', position.before, 'prev', skip), 'sortOrder') ?? null;
    hi = beforeKey;
  } else {
    return undefined;
  }
  // Equal keys (a tie broken by id) can't take a key between them: predict nothing.
  if (lo !== null && hi !== null && lo >= hi) return undefined;
  return keyBetween(lo, hi, jitterFromId(movedId));
}

/** The ids `refs` name among `usable`, or undefined when one can't be found. */
function labelIdsOf(
  store: OptimisticStore,
  usable: ReadonlyMap<string, IssueLabelFacts>,
  refs: readonly string[],
): IssueLabelFacts[] | undefined {
  const out: IssueLabelFacts[] = [];
  for (const ref of refs) {
    const label = findLabel(store, usable, ref);
    if (label === undefined) return undefined;
    out.push(label);
  }
  return out;
}

/** Adds every label's group to `labels`, so the rules can read groups outside the scope too. */
function withGroups(
  store: OptimisticStore,
  usable: Map<string, IssueLabelFacts>,
  labels: readonly IssueLabelFacts[],
): Map<string, IssueLabelFacts> {
  for (const label of labels) {
    usable.set(label.id, label);
    if (label.parentId !== null && !usable.has(label.parentId)) {
      const group = store.get('Label', label.parentId);
      const facts = group && labelFacts(group);
      if (facts) usable.set(facts.id, facts);
    }
  }
  return usable;
}

// ---------------------------------------------------------------------------------------------
// Mutations

export const issueBulkCreate = defineOperation({
  name: 'issue.bulkCreate',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Create several issues at once',
  description:
    'Creates up to 50 issues in one team, in the order given and with consecutive numbers. parent makes them all sub-issues of one issue. All are created or none: an invalid title is refused with its line number.',
  keywords: ['create issues', 'bulk create', 'create sub-issues', 'paste a list'],
  input: z.object({
    team: TeamRef,
    parent: IssueRef.optional(),
    /** Applied to every issue. cycle and project: null means none, even under a parent. */
    status: StatusRef.optional(),
    priority: Priority.optional(),
    assignee: UserRef.optional(),
    cycle: scopedTo(CycleRef, 'team').nullable().optional(),
    project: ProjectRef.nullable().optional(),
    titles: z
      .array(z.string().max(10_000, 'Title must be 255 characters or fewer.'))
      .min(1, 'Give at least one title.')
      .max(50, 'Create up to 50 issues at a time.')
      .superRefine((titles, ctx) => {
        titles.forEach((title, index) => {
          const problem = issueTitleProblem(title);
          if (problem !== undefined) {
            ctx.addIssue({
              code: 'custom',
              path: [index],
              message: `Line ${index + 1}: ${problem}`,
            });
          }
        });
      }),
    /** Client-generated UUIDv7s, one per title in order, so the whole batch can be undone. */
    ids: z.array(NewId.unwrap()).max(50, 'Create up to 50 issues at a time.').optional(),
  }),
  output: z.object({ issues: z.array(z.object({ id: z.uuid(), identifier: z.string() })) }),
  permission: (p) => p.any(),
  destructive: false,
  // SPEC-030 §6: the inverse deletes them all. Without ids the client can't name them: no undo.
  inverse: (input) =>
    input.ids === undefined || input.ids.length !== input.titles.length
      ? null
      : [{ op: 'issue.bulkDelete', input: { issues: input.ids } }],
  // The numbers and ids are the server's: the rows arrive with its answer.
  optimistic: () => undefined,
  examples: [{ team: 'ENG', titles: ['Write the changelog', 'Tag the release'] }],
});

export const issueCreate = defineOperation({
  name: 'issue.create',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Create an issue',
  description:
    "Creates an issue in a team and returns it, with its identifier. description is Markdown or editor JSON, at most 200 KB. status is a team status name (default: the team's), never Triage or Duplicate. labels are names of the team's or workspace labels (Group/Label for one in a group), at most 20. assignee takes an email, a name or me. Write @ana to mention someone and ENG-42 to reference an issue.",
  keywords: ['create issue', 'new issue', 'file a bug', 'add a task', 'report a problem'],
  input: z.object({
    /** Client-generated UUIDv7 (SPEC-003 §8); generated by the server when absent. */
    id: NewId,
    team: TeamRef,
    title: IssueTitle,
    description: DescriptionInput.optional(),
    status: StatusRef.optional(),
    priority: Priority.optional(),
    assignee: UserRef.optional(),
    labels: z
      .array(LabelRef)
      .max(ISSUE_LABEL_LIMIT, `An issue can have up to ${ISSUE_LABEL_LIMIT} labels.`)
      .optional(),
    estimate: Estimate.nullable().optional(),
    dueDate: DueDate.nullable().optional(),
    /** A cycle of the team (SPEC-032 §6). null: none, not even the parent's (SPEC-030 AC-1). */
    cycle: scopedTo(CycleRef, 'team').nullable().optional(),
    /** null: none, not even the parent's. */
    project: ProjectRef.nullable().optional(),
    milestone: MilestoneRef.optional(),
    /** Makes it a sub-issue (SPEC-030 §6). */
    parent: IssueRef.optional(),
  }),
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  createKeyPermission: 'create_issues',
  // SPEC-060 §5.6: all a key that can't read is told about the issue it made.
  createOnlyFields: ['id', 'identifier', 'url'],
  examples: [
    { team: 'ENG', title: 'Fix the login redirect loop' },
    { team: 'ENG', title: 'Write the release notes', status: 'Todo', priority: 3, assignee: 'me' },
    {
      team: 'ENG',
      title: 'Crash when saving an empty profile',
      description: 'Steps:\n\n1. Open **Settings**\n2. Clear every field\n3. Save',
    },
  ],
  ui: { title: 'Create issue…', icon: 'plus', contexts: ['team', 'global'], shortcut: null },
  optimistic: (store, input) => {
    // Without an id the server decides; nothing to predict.
    if (input.id === undefined) return;
    const team = store.get('Team', input.team);
    const teamId = text(team, 'id');
    const teamKey = text(team, 'key');
    const creatorId = text(store.get('User', 'me'), 'id');
    if (!team || teamId === undefined || teamKey === undefined || creatorId === undefined) return;

    const triage = { key: teamKey, triageEnabled: team['triageEnabled'] === true };
    const member = store.find('TeamMembership', { teamId, userId: creatorId }).length > 0;
    // SPEC-042 §4.2: a non-member's issue goes to Triage, and can't name anything else.
    const filed = triageEntry({ triageEnabled: triage.triageEnabled, member }) === 'triage';
    const queue = filed
      ? store.find('WorkflowStatus', { teamId }).find((row) => row['category'] === 'triage')
      : undefined;
    const wanted = input.status ?? (filed ? text(queue, 'id') : undefined);
    const status =
      wanted === undefined
        ? (() => {
            const id = text(team, 'defaultStatusId');
            const category = id === undefined ? undefined : categoryOf(store, id);
            return id !== undefined && category !== undefined ? { id, category } : undefined;
          })()
        : findStatus(store, teamId, wanted);
    if (filed && status !== undefined && status.category !== 'triage') {
      throw new OptimisticRefusal(TRIAGE_MESSAGES.statusGiven(teamKey));
    }
    if (filed && typeof input.cycle === 'string') {
      throw new OptimisticRefusal(TRIAGE_MESSAGES.cycleGiven(teamKey));
    }
    if (status === undefined || issueStatusProblem(status.category, triage) !== undefined) return;

    const usable = usableLabels(store, teamId);
    const added = labelIdsOf(store, usable, input.labels ?? []);
    if (added === undefined) return;
    const facts = withGroups(store, usable, added);
    if (added.some((l) => issueLabelProblem(l, teamId, teamKey, facts) !== undefined)) return;
    const merged = mergeLabels(
      [],
      added.map((l) => l.id),
      [],
      facts,
    );
    if (!merged.ok) return;

    const estimate = input.estimate ?? null;
    if (issueEstimateProblem(estimateConfigOf(team), teamKey, estimate) !== undefined) return;

    let assigneeId: string | null = null;
    if (input.assignee !== undefined) {
      const assignee = text(store.get('User', input.assignee), 'id');
      if (assignee === undefined) return;
      assigneeId = assignee;
    }

    const at = store.now.toISOString();
    const stamps = statusSideEffects<string>(null, status.category, at, {
      startedAt: null,
      completedAt: null,
      canceledAt: null,
    });
    const groups = team['groups'];
    store.insert('Issue', {
      id: input.id,
      teamId,
      number: null,
      title: normalizeTitle(input.title),
      statusId: status.id,
      // A sub-issue takes its parent's priority when none is given (SPEC-030 AC-1).
      priority:
        input.priority ??
        (input.parent === undefined ? 0 : (store.get('Issue', input.parent)?.['priority'] ?? 0)),
      assigneeId,
      labelIds: merged.labelIds,
      estimate,
      dueDate: input.dueDate ?? null,
      // A prediction like the number: the server's key is computed under the counter lock (§4.5).
      sortOrder: keyBefore(lowestSortOrder(store, teamId), jitterFromId(input.id)),
      creatorId,
      ...stamps,
      triagedAt: null,
      snoozedUntil: null,
      archivedAt: null,
      deletedAt: null,
      deletedById: null,
      parentId: null,
      subIssueSortOrder: null,
      deletedWithId: null,
      cycleId: null,
      projectId: null,
      projectMilestoneId: null,
      groups: Array.isArray(groups) ? groups : [],
      createdAt: at,
      updatedAt: at,
    });
    // §6.2: the IssueContent too when a description was given as JSON (Markdown is the server's
    // to convert). The server also writes one for no description (`EMPTY_DOC`); its `I` brings it.
    if (input.description !== undefined && typeof input.description !== 'string') {
      store.insert('IssueContent', {
        id: input.id,
        issueId: input.id,
        teamId,
        description: input.description,
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
    }
  },
});

const IssueUpdateInput = z.object({
  issue: IssueRef,
  title: IssueTitle.optional(),
  status: scopedTo(StatusRef, 'issue').optional(),
  priority: Priority.optional(),
  assignee: UserRef.nullable().optional(),
  estimate: Estimate.nullable().optional(),
  dueDate: DueDate.nullable().optional(),
  cycle: scopedTo(CycleRef, 'issue').nullable().optional(),
  project: ProjectRef.nullable().optional(),
  milestone: MilestoneRef.nullable().optional(),
  parent: IssueRef.nullable().optional(),
  addLabels: z
    .array(scopedTo(LabelRef, 'issue'))
    .max(ISSUE_LABEL_LIMIT, `An issue can have up to ${ISSUE_LABEL_LIMIT} labels.`)
    .optional(),
  removeLabels: z
    .array(scopedTo(LabelRef, 'issue'))
    .max(ISSUE_LABEL_LIMIT, `An issue can have up to ${ISSUE_LABEL_LIMIT} labels.`)
    .optional(),
  // SPEC-020 §4.3 item 2: neighbours that don't resolve are absent, never an error.
  position: z
    .object({
      after: orAbsent(IssueRef).nullable().optional(),
      before: orAbsent(IssueRef).nullable().optional(),
    })
    .refine(
      (p) => (p.after ?? null) !== null || (p.before ?? null) !== null,
      'Give an issue for after or before.',
    )
    .optional(),
});

/** What `issue.update` (and one patch of `issue.bulkUpdate`) predicts from: the parsed input. */
export type IssueUpdatePatch = z.output<typeof IssueUpdateInput>;

export const issueUpdate = defineOperation({
  name: 'issue.update',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Change an issue’s title, status, priority, assignee, labels or dates',
  description:
    'Changes title, status, priority, assignee, estimate, dueDate (null clears the last three) and labels. Status and label names are the issue’s team’s; a label of a single-choice group replaces the other one. position moves the issue in the manual order, after and/or before another issue; a neighbour that doesn’t exist or that you can’t see is ignored. Archived and deleted issues can’t be edited.',
  keywords: [
    'update issue',
    'change status',
    'assign issue',
    'set priority',
    'add label',
    'move to done',
    'reorder issue',
    'move issue to top',
  ],
  input: IssueUpdateInput,
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    { issue: 'ENG-1', status: 'In Progress', assignee: 'me' },
    { issue: 'ENG-1', priority: 2, dueDate: '2026-12-01' },
    { issue: 'ENG-2', position: { after: 'ENG-1' } },
  ],
  optimistic: (store, input) => {
    const problem = cycleOnTriage(store, input);
    if (problem !== undefined) throw new OptimisticRefusal(problem);
    predictIssueUpdate(store, input);
  },
  inverse: (input, read) => issueUpdateInverse(input, read),
});

/** INV-14: the refusal of a cycle given to an issue that would be in Triage. */
function cycleOnTriage(store: OptimisticStore, input: IssueUpdatePatch): string | undefined {
  if (typeof input.cycle !== 'string') return undefined;
  const issue = store.get('Issue', input.issue);
  const teamId = text(issue, 'teamId');
  if (teamId === undefined) return undefined;
  const statusId =
    input.status === undefined
      ? text(issue, 'statusId')
      : findStatus(store, teamId, input.status)?.id;
  return statusId !== undefined && categoryOf(store, statusId) === 'triage'
    ? TRIAGE_MESSAGES.cycleOnTriage
    : undefined;
}

/** Whether the signed-in user may triage for the team, as far as the replica shows. */
export function reviews(store: OptimisticStore, teamId: string): boolean {
  const me = store.get('User', 'me');
  const userId = text(me, 'id');
  if (userId === undefined) return false;
  const member = store.find('TeamMembership', { teamId, userId }).length > 0;
  return canTriage({ role: text(me, 'role'), memberOf: member ? [teamId] : [] }, teamId);
}

/**
 * The prediction of one issue edit, shared by `issue.update` and every patch of
 * `issue.bulkUpdate` (SPEC-022 §4.2, AC-7), so a bulk change and N single changes predict the
 * same rows. A patch whose issue the store does not hold predicts nothing.
 */
export function predictIssueUpdate(store: OptimisticStore, input: IssueUpdatePatch): void {
  void predictIssueUpdateOutcome(store, input);
}

/**
 * What a prediction did: `applied` (it patched the issue), `noop` (every requested value is
 * already the issue's: the server writes nothing, E12) or `refused` (the prediction could not be
 * made: an issue or reference the store lacks, an archived issue, a rule the client can see
 * fails). `inverse()` needs the difference.
 */
export type PredictOutcome = 'applied' | 'noop' | 'refused';

export function predictIssueUpdateOutcome(
  store: OptimisticStore,
  input: IssueUpdatePatch,
): PredictOutcome {
  const issue = store.get('Issue', input.issue);
  const id = text(issue, 'id');
  const teamId = text(issue, 'teamId');
  if (!issue || id === undefined || teamId === undefined) return 'refused';
  // The server refuses edits of archived and deleted issues (§6.1); the client predicts nothing.
  if (lifecycleOf({ archivedAt: issue['archivedAt'], deletedAt: issue['deletedAt'] }) !== 'live') {
    return 'refused';
  }
  const team = store.get('Team', teamId);
  const teamKey = text(team, 'key');
  if (!team || teamKey === undefined) return 'refused';
  if (cycleOnTriage(store, input) !== undefined) return 'refused';

  const currentStatusId = text(issue, 'statusId');
  const fromCategory =
    currentStatusId === undefined ? undefined : categoryOf(store, currentStatusId);
  let status: StoreStatus | undefined;
  if (input.status !== undefined) {
    status = findStatus(store, teamId, input.status);
    const triage = { key: teamKey, triageEnabled: team['triageEnabled'] === true };
    if (status === undefined || issueStatusProblem(status.category, triage) !== undefined) {
      return 'refused';
    }
    // SPEC-042 §5: only reviewers move an issue into or out of Triage.
    const crossing = fromCategory === 'triage' || status.category === 'triage';
    if (crossing && status.id !== currentStatusId && triage.triageEnabled) {
      if (!reviews(store, teamId)) return 'refused';
    }
  }

  const usable = usableLabels(store, teamId);
  const added = labelIdsOf(store, usable, input.addLabels ?? []);
  const removed = (input.removeLabels ?? []).map((ref) => findLabel(store, usable, ref));
  if (added === undefined || removed.some((l) => l === undefined)) return 'refused';
  const removedIds = removed.flatMap((l) => (l ? [l.id] : []));
  if (added.some((l) => removedIds.includes(l.id))) return 'refused';
  const current = idsOf(issue, 'labelIds');
  const facts = withGroups(store, usable, added);
  const fresh = added.filter((l) => !current.includes(l.id));
  if (fresh.some((l) => issueLabelProblem(l, teamId, teamKey, facts) !== undefined))
    return 'refused';
  const merged = mergeLabels(
    current,
    added.map((l) => l.id),
    removedIds,
    facts,
  );
  if (!merged.ok) return 'refused';

  const changes: Record<string, unknown> = {};
  const set = (field: string, value: unknown) => {
    const old = issue[field];
    const same =
      Array.isArray(old) && Array.isArray(value)
        ? old.length === value.length && old.every((v, i) => v === value[i])
        : old === value;
    if (!same) changes[field] = value;
  };
  if (input.title !== undefined) set('title', normalizeTitle(input.title));
  if (status !== undefined) set('statusId', status.id);
  if (input.priority !== undefined) set('priority', input.priority);
  if (input.assignee !== undefined) {
    const assigneeId =
      input.assignee === null ? null : text(store.get('User', input.assignee), 'id');
    if (assigneeId === undefined) return 'refused';
    set('assigneeId', assigneeId);
  }
  if (input.estimate !== undefined && input.estimate !== issue['estimate']) {
    if (issueEstimateProblem(estimateConfigOf(team), teamKey, input.estimate) !== undefined) {
      return 'refused';
    }
    set('estimate', input.estimate);
  }
  if (input.dueDate !== undefined) set('dueDate', input.dueDate);
  set('labelIds', merged.labelIds);
  // M3 properties: predicted when named by id, which is what the pickers send.
  const planned = [
    ['cycleId', input.cycle, 'Cycle'],
    ['projectId', input.project, 'Project'],
    ['projectMilestoneId', input.milestone, 'ProjectMilestone'],
    ['parentId', input.parent, 'Issue'],
  ] as const;
  for (const [field, value, model] of planned) {
    if (value === undefined) continue;
    if (value === null) set(field, null);
    else if (typeof value === 'string') {
      const target = text(store.get(model, value), 'id');
      if (target !== undefined) set(field, target);
    }
  }
  if ('projectId' in changes && input.milestone === undefined) set('projectMilestoneId', null);
  // SPEC-032 §4.2: a Backlog issue put in a cycle moves to the team's first unstarted status.
  if (typeof input.cycle === 'string' && store.get('Cycle', input.cycle) !== undefined) {
    const category = status?.category ?? fromCategory;
    if (category !== undefined && cyclePromotesStatus(category)) {
      const first = firstUnstarted(store, teamId);
      if (first !== undefined) {
        status = first;
        set('statusId', first.id);
      }
    }
  }
  const sortOrder =
    input.position === undefined ? undefined : predictedKey(store, id, input.position);
  // A no-op writes nothing and moves no updatedAt (E12).
  if (Object.keys(changes).length === 0) {
    // A position-only change patches `sortOrder` alone: no `updatedAt` (SPEC-020 §4.3 item 5).
    if (sortOrder !== undefined && sortOrder !== issue['sortOrder']) {
      store.patch('Issue', id, { sortOrder });
      return 'applied';
    }
    return 'noop';
  }

  const at = store.now.toISOString();
  if (status !== undefined && fromCategory !== undefined && 'statusId' in changes) {
    const before = timestamps(issue);
    const after = statusSideEffects(fromCategory, status.category, at, before);
    for (const field of ['startedAt', 'completedAt', 'canceledAt'] as const) {
      if (after[field] !== before[field]) changes[field] = after[field];
    }
    const held = {
      triagedAt: nullableText(issue, 'triagedAt'),
      snoozedUntil: nullableText(issue, 'snoozedUntil'),
    };
    const triaged = triageSideEffects<string>(fromCategory, status.category, at, held);
    for (const field of ['triagedAt', 'snoozedUntil'] as const) {
      if (triaged[field] !== held[field]) changes[field] = triaged[field];
    }
    // INV-14: entering Triage leaves the cycle.
    if (status.category === 'triage' && typeof issue['cycleId'] === 'string') {
      changes['cycleId'] = null;
    }
  }
  store.patch('Issue', id, {
    ...changes,
    ...(sortOrder !== undefined && { sortOrder }),
    updatedAt: at,
  });
  return 'applied';
}

/** An action sends at most this many labels per list in one patch (SPEC-022 D33). */
const INVERSE_LABEL_LIMIT = ISSUE_LABEL_LIMIT;
/** An inverse action is sent in chunks of this many patches (SPEC-022 §4.3). */
const INVERSE_CHUNK = 250;

/**
 * The patch that puts an issue's fields back, from its pre-state and what the prediction changed
 * (SPEC-022 §4.3). `fields` is undefined when no field changed. `orderLost` says the action moved
 * the issue, which a field inverse cannot undo (S21 adds `position`). `lost` says a changed field
 * cannot be restored (more labels to put back than a patch may hold).
 */
export function issueInversePatch(
  pre: StoreRow,
  changes: StoreRow | undefined,
): { fields: Record<string, unknown> | undefined; orderLost: boolean; lost: boolean } {
  const fields: Record<string, unknown> = {};
  const c = changes ?? {};
  const back = (field: string, as: string) => {
    if (field in c) fields[as] = pre[field] ?? null;
  };
  back('title', 'title');
  back('statusId', 'status');
  back('priority', 'priority');
  back('assigneeId', 'assignee');
  back('estimate', 'estimate');
  back('dueDate', 'dueDate');
  back('cycleId', 'cycle');
  back('projectId', 'project');
  back('projectMilestoneId', 'milestone');
  back('parentId', 'parent');
  let lost = false;
  if ('labelIds' in c) {
    const before = idList(pre, 'labelIds');
    const after = idList(c, 'labelIds');
    const addLabels = before.filter((id) => !after.includes(id));
    const removeLabels = after.filter((id) => !before.includes(id));
    if (addLabels.length > INVERSE_LABEL_LIMIT || removeLabels.length > INVERSE_LABEL_LIMIT) {
      lost = true;
    } else {
      if (addLabels.length > 0) fields['addLabels'] = addLabels;
      if (removeLabels.length > 0) fields['removeLabels'] = removeLabels;
    }
  }
  return {
    fields: Object.keys(fields).length === 0 ? undefined : fields,
    orderLost: 'sortOrder' in c,
    lost,
  };
}

/** `issue.update`'s inverse (SPEC-022 §4.3, S20): one call, `[]` for a no-op, `null` for a barrier. */
export function issueUpdateInverse(
  input: IssueUpdatePatch,
  read: InverseRead,
): readonly OperationCall[] | null {
  const pre = read.get('Issue', input.issue);
  const id = text(pre, 'id');
  if (pre === undefined || id === undefined) return null;
  const scratch = scratchStore(read);
  const outcome = predictIssueUpdateOutcome(scratch, input);
  if (outcome === 'refused') return null;
  if (outcome === 'noop') return [];
  const back = issueInversePatch(pre, scratch.patchesOf(id));
  if (back.lost) return null;
  // The order part (S21): where the issue goes back to among the held issues. An issue the action
  // moved is read before the dispatch, so its neighbours are the ones it had.
  let position: MovePosition | null = null;
  if (back.orderLost) {
    const sortOrder = text(pre, 'sortOrder');
    if (sortOrder === undefined) return null;
    position = orderInverse([{ id, sortOrder }], read, INVERSE_CHUNK)[0]?.position ?? null;
  }
  if (back.fields === undefined && position === null) return [];
  return [
    {
      op: 'issue.update',
      input: { issue: id, ...back.fields, ...(position === null ? {} : { position }) },
    },
  ];
}

export const issueUpdateDescription = defineOperation({
  name: 'issue.updateDescription',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Replace an issue’s description',
  description:
    'Replaces an issue’s whole description (Markdown or editor JSON, at most 200 KB). baseVersion is the version issue.get gave: if someone saved since, the answer is CONFLICT and nothing is saved, so read it again and redo the edit. Each save raises the version. Archived and deleted issues can’t be edited. Write @ana to mention someone and ENG-42 to reference an issue.',
  keywords: ['edit description', 'update description', 'change issue text', 'rewrite the issue'],
  input: z.object({
    issue: IssueRef,
    baseVersion: z.int('baseVersion must be a whole number, like 1').min(1),
    description: DescriptionInput,
  }),
  output: z.object({
    issue: z.object({ id: z.uuid(), identifier: z.string() }),
    /** The new version. */
    version: z.int().min(1),
  }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    {
      issue: 'ENG-2',
      baseVersion: 1,
      description: 'Shortcuts for **every** list action:\n\n- [ ] Move up and down\n- [ ] Open',
    },
  ],
  contentParent: (input) => ({ model: 'Issue', id: input.issue }),
  optimistic: (store, input) => {
    // Markdown is converted by the server: the new text appears when it confirms (§6.2).
    if (typeof input.description === 'string') return;
    const issue = store.get('Issue', input.issue);
    const id = text(issue, 'id');
    if (!issue || id === undefined) return;
    // The server refuses edits of archived and deleted issues (§6.1); the client predicts nothing.
    if (
      lifecycleOf({ archivedAt: issue['archivedAt'], deletedAt: issue['deletedAt'] }) !== 'live'
    ) {
      return;
    }
    const content = store.get('IssueContent', id);
    const version = content?.['version'];
    // A stale base is the server's CONFLICT: predict nothing, so the overlay equals what it keeps.
    if (typeof version !== 'number' || version !== input.baseVersion) return;
    const at = store.now.toISOString();
    // Every save raises the version, as the server's does (SPEC-011 D17). The editor still keeps
    // one save in flight and never chains on this predicted version (PLAN-012 S4b).
    store.patch('IssueContent', id, {
      description: input.description,
      version: version + 1,
      updatedAt: at,
    });
    // The issue's `updatedAt` moves only when the text changes (§4.1), as on the server.
    if (!sameDocJson(content?.['description'], input.description)) {
      store.patch('Issue', id, { updatedAt: at });
    }
  },
});

// ---------------------------------------------------------------------------------------------
// Queries

export const issueGet = defineOperation({
  name: 'issue.get',
  kind: 'query',
  domain: 'issue',
  summary: 'Get an issue',
  description:
    'Returns one issue by identifier (ENG-42) or id, with its description (Markdown and editor JSON) and its version, status, assignee, labels, estimate, due date, dates and creator. Archived and deleted issues are returned too, with archivedAt or deletedAt set. Use fields to pick parts, like status.name or description.markdown.',
  keywords: ['get issue', 'show issue', 'issue details', 'look up ENG-42'],
  input: z.object({ issue: IssueRef }),
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1' }],
});

/**
 * `scope` (SPEC-021 §5.4 item 7): a second filter, validated on its own with the same limits, that
 * the server ANDs after `filter`. It only adds conditions; visibility and a key's teams stay.
 */
const scopeInput = {
  scope: FilterSchema.meta({
    description:
      'An extra filter ANDed with filter, with the same limits. It can only narrow the result.',
  }).optional(),
};

/** SPEC-042 §4.6: Triage issues are left out unless asked for, here or by the filter. */
const triageInput = {
  includeTriage: z
    .boolean()
    .meta({
      description:
        'Also read Triage issues. Without it they are left out unless the filter names Triage.',
    })
    .optional(),
};

const issueListFilters =
  'Filters: team, number, title, status, status.category, priority, assignee (me works), creator, labels, estimate, dueDate, createdAt, updatedAt, startedAt, completedAt, canceledAt, archivedAt.';

export const issueList = defineOperation({
  name: 'issue.list',
  kind: 'query',
  domain: 'issue',
  summary: 'List issues',
  description: `Lists visible issues in manual order unless orderBy says otherwise. Deleted issues never appear; archived ones only with includeArchived. With team, only its issues, and status and label names resolve in it. ${issueListFilters}`,
  keywords: ['list issues', 'find issues', 'my issues', 'open bugs', 'search issues'],
  input: z.object({
    ...listInput,
    ...scopeInput,
    ...triageInput,
    team: TeamRef.optional(),
    withTotal: z.boolean().optional(),
  }),
  output: connectionOf(IssueSummarySchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    { team: 'ENG' },
    {
      team: 'ENG',
      filter: { field: 'assignee', op: 'eq', value: 'me' },
      orderBy: { field: 'priority', direction: 'asc' },
    },
    { team: 'ENG', orderBy: { field: 'estimate', direction: 'desc' } },
    {
      filter: { field: 'priority', op: 'lte', value: 2 },
      scope: { field: 'team', op: 'eq', value: 'ENG' },
    },
  ],
});

export const issueCount = defineOperation({
  name: 'issue.count',
  kind: 'query',
  domain: 'issue',
  summary: 'Count issues',
  description: `Counts the issues issue.list would return for the same filter, without listing them. Deleted issues are never counted; archived ones only with includeArchived. ${issueListFilters}`,
  keywords: ['count issues', 'how many issues', 'number of open bugs'],
  input: z.object({ ...countInput, ...scopeInput, ...triageInput, team: TeamRef.optional() }),
  output: CountOutput,
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    { team: 'ENG' },
    { filter: { field: 'status.category', op: 'in', value: ['unstarted', 'started'] } },
    { scope: { field: 'team', op: 'eq', value: 'ENG' } },
  ],
});

export const issueGroupBy = defineOperation({
  name: 'issue.groupBy',
  kind: 'query',
  domain: 'issue',
  summary: 'Count issues per status, assignee, priority, label or team',
  description:
    'Counts the issues issue.list would return, grouped by status, assignee, priority, label or team, largest group first, at most 500 groups. key is the id (the number for priority), or null for No assignee and No label. By label, an issue counts in each of its labels. By team, name is the team name and only teams you can see are listed.',
  keywords: ['group issues', 'issues per status', 'workload by assignee', 'breakdown by label'],
  input: z.object({
    ...countInput,
    ...triageInput,
    team: TeamRef.optional(),
    by: z.enum(ISSUE_GROUPINGS, 'Group by status, assignee, priority, label or team'),
  }),
  output: z.object({
    groups: z.array(z.object({ key: z.string().nullable(), name: z.string(), count: z.int() })),
  }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    { team: 'ENG', by: 'status' },
    { by: 'team' },
    { by: 'assignee', filter: { field: 'status.category', op: 'eq', value: 'started' } },
  ],
});
