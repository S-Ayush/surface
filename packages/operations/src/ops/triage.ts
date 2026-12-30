/**
 * The triage operations (SPEC-042 §6; PLAN-042 S3). Marking as duplicate is `relation.create`.
 * Accept and decline predict like `issue.update`, so a list moves at once; their inverse puts the
 * Triage status back. A decline's comment is written by the server and stays on undo.
 */
import { comparePositions, IssueRef, scopedTo, StatusRef, TeamRef } from '@surface/domain';
import { z } from 'zod';
import { defineOperation, type InverseRead, type OperationCall } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { CommentBody } from './comment.js';
import { IssueOutputSchema, IssueSummarySchema, predictIssueUpdate, reviews } from './issue.js';
import { Timestamp } from './shared.js';

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

/** The issue while the store shows it in Triage and the user may act on it. */
function queued(read: InverseRead, ref: string) {
  const issue = read.get('Issue', ref);
  const id = text(issue, 'id');
  const teamId = text(issue, 'teamId');
  const statusId = text(issue, 'statusId');
  if (issue === undefined || id === undefined || teamId === undefined || statusId === undefined) {
    return undefined;
  }
  const category = text(read.get('WorkflowStatus', statusId), 'category');
  return category === 'triage' ? { issue, id, teamId, statusId } : undefined;
}

function predictLeaving(store: OptimisticStore, ref: string, status: string | undefined): void {
  const found = queued(store, ref);
  if (found === undefined || status === undefined || !reviews(store, found.teamId)) return;
  predictIssueUpdate(store, { issue: found.id, status });
}

/** The first status of the team's Canceled category, by position. */
function firstCanceled(store: OptimisticStore, teamId: string): string | undefined {
  const row = store
    .find('WorkflowStatus', { teamId })
    .filter((status) => status['category'] === 'canceled')
    .sort((a, b) => comparePositions(String(a['position']), String(b['position'])))[0];
  return text(row, 'id');
}

/** Puts the Triage status back (SPEC-042 §6, AC-10). */
function backToTriage(input: { issue: string }, read: InverseRead): OperationCall[] | null {
  const found = queued(read, input.issue);
  return found === undefined
    ? null
    : [{ op: 'issue.update', input: { issue: found.id, status: found.statusId } }];
}

export const triageList = defineOperation({
  name: 'triage.list',
  kind: 'query',
  domain: 'triage',
  summary: 'List a team’s triage queue',
  description:
    'Lists the issues waiting in a team’s Triage, newest first. Snoozed ones are left out until their time unless includeSnoozed is set.',
  keywords: ['triage queue', 'incoming issues', 'issues to review', 'intake'],
  input: z
    .object({
      ...listInput,
      team: TeamRef,
      includeSnoozed: z.boolean().optional(),
    })
    .superRefine((input, ctx) => {
      for (const [field, given] of [
        ['filter', input.filter !== undefined],
        ['orderBy', input.orderBy !== undefined],
        ['includeArchived', input.includeArchived],
      ] as const) {
        if (given) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `The triage queue has a fixed order and no filter. Leave ${field} out.`,
          });
        }
      }
    }),
  output: connectionOf(IssueSummarySchema.extend({ snoozedUntil: Timestamp.nullable() })),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ team: 'ENG' }, { team: 'ENG', includeSnoozed: true }],
});

export const triageAccept = defineOperation({
  name: 'triage.accept',
  kind: 'mutation',
  domain: 'triage',
  summary: 'Accept a triage issue',
  description:
    'Moves a Triage issue to the team’s default status, or to the status given, which must keep it open or done. Only members of the team and Admins can.',
  keywords: ['accept issue', 'approve request', 'triage accept'],
  input: z.object({ issue: IssueRef, status: scopedTo(StatusRef, 'issue').optional() }),
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1' }, { issue: 'ENG-1', status: 'Todo' }],
  optimistic: (store, input) => {
    const teamId = text(store.get('Issue', input.issue), 'teamId');
    const fallback =
      teamId === undefined ? undefined : text(store.get('Team', teamId), 'defaultStatusId');
    predictLeaving(store, input.issue, input.status ?? fallback);
  },
  inverse: (input, read) => backToTriage(input, read),
});

export const triageDecline = defineOperation({
  name: 'triage.decline',
  kind: 'mutation',
  domain: 'triage',
  summary: 'Decline a triage issue',
  description:
    'Moves a Triage issue to the team’s first Canceled status, with a comment (Markdown or editor JSON) if given. Only members of the team and Admins can.',
  keywords: ['decline issue', 'reject request', 'triage decline'],
  input: z.object({ issue: IssueRef, comment: CommentBody.optional() }),
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1' }, { issue: 'ENG-1', comment: 'We already track this.' }],
  optimistic: (store, input) => {
    const teamId = text(store.get('Issue', input.issue), 'teamId');
    if (teamId === undefined) return;
    predictLeaving(store, input.issue, firstCanceled(store, teamId));
  },
  inverse: (input, read) => backToTriage(input, read),
});

export const triageSnooze = defineOperation({
  name: 'triage.snooze',
  kind: 'mutation',
  domain: 'triage',
  summary: 'Snooze a triage issue',
  description:
    'Hides a Triage issue from the queue, for everyone, until a time within a year; a new comment brings it back. until null ends the snooze. Only members of the team and Admins can.',
  keywords: ['snooze issue', 'remind later', 'triage snooze'],
  input: z.object({ issue: IssueRef, until: z.iso.datetime({ offset: true }).nullable() }),
  output: IssueOutputSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1', until: null }],
  optimistic: (store, input) => {
    const found = queued(store, input.issue);
    if (found === undefined || !reviews(store, found.teamId)) return;
    store.patch('Issue', found.id, { snoozedUntil: input.until });
  },
});
