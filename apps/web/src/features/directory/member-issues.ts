/**
 * The issues of another member's profile tab, from the server (SPEC-023 §3.7 item 4; PLAN-023 S22):
 * the replica doesn't hold them all. Pages of 100, newest updated first, up to 500. Rows the replica
 * holds win over the server's copy, so they stay live. Pure of React.
 */
import { STATUS_CATEGORIES, type Filter } from '@surface/domain';
import type { IssueApi } from '../issues/issue-api.js';
import type { ListIssue } from '../issues/list-model.js';
import type { ProfileTab } from './profile-path.js';

export const MEMBER_PAGE_SIZE = 100;
export const MEMBER_ISSUE_LIMIT = 500;

export function memberFilter(userId: string, tab: ProfileTab): Filter {
  if (tab === 'created') return { field: 'creator', op: 'eq', value: userId };
  return {
    and: [
      { field: 'assignee', op: 'eq', value: userId },
      {
        field: 'status.category',
        op: 'in',
        // Not `triage`: naming it would list those issues (SPEC-042 §4.6).
        value: STATUS_CATEGORIES.filter(
          (c) => c !== 'triage' && c !== 'completed' && c !== 'canceled',
        ),
      },
    ],
  };
}

export type MemberIssues =
  | { readonly status: 'loading' }
  /** The server couldn't be reached or refused: only the replica's rows can be shown. */
  | { readonly status: 'unavailable' }
  | {
      readonly status: 'ready';
      readonly issues: readonly ListIssue[];
      /** More exist than were read. */
      readonly capped: boolean;
    };

export async function readMemberIssues(
  api: Pick<IssueApi, 'list'>,
  userId: string,
  tab: ProfileTab,
): Promise<MemberIssues> {
  if (api.list === undefined) return { status: 'unavailable' };
  const issues: ListIssue[] = [];
  let cursor: string | undefined;
  for (;;) {
    let answer;
    try {
      answer = await api.list({
        filter: memberFilter(userId, tab),
        orderBy: { field: 'updatedAt', direction: 'desc' },
        limit: MEMBER_PAGE_SIZE,
        ...(cursor === undefined ? {} : { cursor }),
      });
    } catch {
      return { status: 'unavailable' };
    }
    if (!answer.ok) return { status: 'unavailable' };
    for (const node of answer.result.nodes) {
      const number = Number(node.identifier.slice(node.identifier.lastIndexOf('-') + 1));
      issues.push({
        id: node.id,
        number,
        teamId: node.teamId,
        title: node.title,
        statusId: node.status.id,
        priority: node.priority,
        assigneeId: node.assignee?.id ?? null,
        creatorId: node.creator.id,
        labelIds: node.labels.map((label) => label.id),
        estimate: node.estimate,
        dueDate: node.dueDate,
        archivedAt: node.archivedAt,
        deletedAt: node.deletedAt,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
      });
    }
    cursor = answer.result.pageInfo.endCursor ?? undefined;
    const more = answer.result.pageInfo.hasNextPage && cursor !== undefined;
    if (!more || issues.length >= MEMBER_ISSUE_LIMIT) {
      return { status: 'ready', issues: issues.slice(0, MEMBER_ISSUE_LIMIT), capped: more };
    }
  }
}

/** The replica's rows, then the server's rows the replica doesn't hold. */
export function mergeMemberIssues(
  held: readonly ListIssue[],
  read: readonly ListIssue[],
): ListIssue[] {
  const ids = new Set(held.map((issue) => issue.id));
  return [...held, ...read.filter((issue) => !ids.has(issue.id))];
}
