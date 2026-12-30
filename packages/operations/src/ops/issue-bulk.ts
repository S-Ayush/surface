/**
 * `issue.bulkUpdate` (SPEC-022 §4.2, §6.1; PLAN-022 S9b): one patch per issue, up to 250 in a
 * call. Each patch has the fields of `issue.update`, and an element that cannot be applied is
 * left out into `skipped` (the executor fills it) instead of failing the call.
 *
 * The references of an element are lenient in one place each (`LENIENT_REF_OPERATIONS`): the
 * `issue` is `eachOrSkip`, and the status, the assignee and the labels are `elementFail`, so a
 * name that does not resolve skips its own element and no other (SPEC-003 §4, §6.2 items 1, 2).
 * A status and its labels resolve in the team of their element's issue (`scopedTo(…, 'issue')`).
 */
import {
  CycleRef,
  eachOrSkip,
  elementFail,
  IssueRef,
  ISSUE_LABEL_LIMIT,
  LabelRef,
  MilestoneRef,
  orAbsent,
  ProjectRef,
  scopedTo,
  StatusRef,
  UserRef,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { skippedSchema } from '../skipped.js';
import { chunked, orderInverse, scratchStore } from './inverse-support.js';
import {
  IssueDueDate,
  IssueEstimate,
  IssuePriority,
  issueInversePatch,
  predictIssueUpdate,
  predictIssueUpdateOutcome,
} from './issue.js';

/** At most this many patches in one call (SPEC-022 §4.2); the skip channel is bounded the same. */
export const BULK_UPDATE_MAX = 250;

const LABEL_LIMIT_MESSAGE = `An issue can have up to ${ISSUE_LABEL_LIMIT} labels.`;

/** Fields of a patch that change something; an element with none is `INVALID_INPUT` (§6.3). */
const CHANGE_FIELDS = [
  'status',
  'priority',
  'assignee',
  'estimate',
  'dueDate',
  'addLabels',
  'removeLabels',
  'position',
  'cycle',
  'project',
  'milestone',
  'parent',
] as const;

const BulkPatch = z
  .object({
    issue: eachOrSkip(IssueRef),
    status: elementFail(scopedTo(StatusRef, 'issue')).optional(),
    priority: IssuePriority.optional(),
    assignee: elementFail(UserRef).nullable().optional(),
    estimate: IssueEstimate.nullable().optional(),
    dueDate: IssueDueDate.nullable().optional(),
    // SPEC-030, SPEC-032 §6, SPEC-033 §6: as `issue.update`'s, per element; `null` clears.
    cycle: elementFail(scopedTo(CycleRef, 'issue')).nullable().optional(),
    project: elementFail(ProjectRef).nullable().optional(),
    milestone: elementFail(MilestoneRef).nullable().optional(),
    parent: elementFail(IssueRef).nullable().optional(),
    // The limit is per issue and per list, with `issue.update`'s message (the user's decision of
    // 2026-12-01, SPEC-022 §12): it applies at the schema, before any reference is looked up.
    addLabels: z
      .array(elementFail(scopedTo(LabelRef, 'issue')))
      .max(ISSUE_LABEL_LIMIT, LABEL_LIMIT_MESSAGE)
      .optional(),
    removeLabels: z
      .array(elementFail(scopedTo(LabelRef, 'issue')))
      .max(ISSUE_LABEL_LIMIT, LABEL_LIMIT_MESSAGE)
      .optional(),
    // PLAN-022 S10, SPEC-020 §4.3 item 2: as `issue.update`'s, per element. A neighbour that does
    // not resolve or that the caller can't see is absent, never an error or a skip.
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
  })
  .refine((patch) => CHANGE_FIELDS.some((field) => patch[field] !== undefined), {
    message: 'Give each issue at least one change.',
  });

const NAME_ONCE = 'Each issue can be named once.';

const BulkUpdateInput = z.object({
  updates: z
    .array(BulkPatch)
    .min(1, `Name 1 to ${BULK_UPDATE_MAX} issues.`)
    .max(BULK_UPDATE_MAX, `Name 1 to ${BULK_UPDATE_MAX} issues.`)
    // Textual duplicates only (trimmed, case-folded): `ENG-42` and its UUID are told apart by the
    // handler, once both resolve (SPEC-022 §4.2).
    .superRefine((updates, ctx) => {
      const seen = new Set<string>();
      updates.forEach((patch, index) => {
        const key = patch.issue.trim().toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', message: NAME_ONCE, path: [index, 'issue'] });
        }
        seen.add(key);
      });
    }),
});

export const issueBulkUpdate = defineOperation({
  name: 'issue.bulkUpdate',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Change many issues at once, a patch for each',
  description:
    'Takes one patch per issue (1 to 250) with the fields of issue.update: status, priority, assignee, estimate, dueDate, cycle, project, milestone, parent, addLabels and removeLabels. Each issue can be named once. A patch that cannot be applied (unknown, hidden, archived or deleted issue, or a value its issue can’t take) is left out and listed in skipped with the reason; the others apply.',
  keywords: [
    'bulk update issues',
    'change many issues',
    'set status of selected issues',
    'label several issues',
    'assign many issues',
  ],
  input: BulkUpdateInput,
  output: z.object({
    updated: z.array(z.object({ id: z.string(), identifier: z.string() })),
    skipped: skippedSchema,
  }),
  permission: (p) => p.any(),
  destructive: false,
  skips: { inputKey: 'updates' },
  examples: [
    {
      updates: [
        { issue: 'ENG-2', priority: 3 },
        { issue: 'ENG-1', dueDate: '2026-12-02' },
      ],
    },
  ],
  // The same prediction as `issue.update`, once per patch whose issue the store holds, in input
  // order (SPEC-022 §4.2, AC-7).
  optimistic: (store, input) => {
    for (const patch of input.updates) predictIssueUpdate(store, patch);
  },
  // One patch per issue with its own pre-values, split in chunks of 250 (SPEC-022 §4.3, S20). An
  // issue the action did not change is left out; one with no pre-state at all makes the whole
  // inverse `null` (§4.4); one that cannot be restored is left out. The issues the action moved in
  // the manual order come first, in ascending pre-dispatch order, each with its `position`
  // (SPEC-020 §4.3 item 11, S21); the rest follow.
  inverse: (input, read) => {
    const scratch = scratchStore(read);
    const moved: { id: string; sortOrder: string }[] = [];
    const fieldsOf = new Map<string, Record<string, unknown>>();
    const others: Record<string, unknown>[] = [];
    let unrestorable = 0;
    for (const patch of input.updates) {
      const pre = read.get('Issue', patch.issue);
      const id = pre?.['id'];
      if (pre === undefined || typeof id !== 'string') return null;
      const outcome = predictIssueUpdateOutcome(scratch, patch);
      if (outcome === 'noop') continue;
      if (outcome === 'refused') {
        unrestorable += 1;
        continue;
      }
      const back = issueInversePatch(pre, scratch.patchesOf(id));
      if (back.lost) {
        unrestorable += 1;
        continue;
      }
      const sortOrder = pre['sortOrder'];
      if (back.orderLost && typeof sortOrder === 'string') {
        moved.push({ id, sortOrder });
        if (back.fields !== undefined) fieldsOf.set(id, back.fields);
      } else if (back.orderLost) {
        unrestorable += 1;
      } else if (back.fields !== undefined) {
        others.push({ issue: id, ...back.fields });
      }
    }
    const patches: Record<string, unknown>[] = orderInverse(moved, read, BULK_UPDATE_MAX).flatMap(
      ({ id, position }) => {
        const fields = fieldsOf.get(id);
        if (fields === undefined && position === null) return [];
        return [{ issue: id, ...fields, ...(position === null ? {} : { position }) }];
      },
    );
    patches.push(...others);
    if (patches.length === 0) return unrestorable > 0 ? null : [];
    return chunked(patches, BULK_UPDATE_MAX).map((updates) => ({
      op: 'issue.bulkUpdate',
      input: { updates },
    }));
  },
});
