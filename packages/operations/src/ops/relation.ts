/** Issue relation operations (SPEC-030 §6): blocks, blocked by, related, duplicate of. */
import {
  IssueRef,
  isStatusCategory,
  normalizeRelation,
  statusSideEffects,
  type RelationType,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation, type InverseRead } from '../define.js';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { text } from './content-store.js';
import { connectionOf, listInput } from '../list.js';

/** As written by a caller: `blocked_by` is a `blocks` row read from its target. */
export const RELATION_INPUT_TYPES = ['blocks', 'blocked_by', 'related', 'duplicate'] as const;

const ends = {
  issue: IssueRef,
  type: z.enum(RELATION_INPUT_TYPES).meta({
    description:
      'How issue relates to target: blocks, blocked_by, related, or duplicate (issue is a duplicate of target)',
  }),
  target: IssueRef,
};

export const RelationSchema = z.object({
  id: z.uuid(),
  type: z.enum(RELATION_INPUT_TYPES),
  /** The other issue. */
  issue: z.object({ id: z.uuid(), identifier: z.string(), title: z.string() }),
});

export const RelationListSchema = z.object({ relations: z.array(RelationSchema) });

function storedEnds(
  store: Pick<OptimisticStore, 'get'>,
  input: { issue: string; type: (typeof RELATION_INPUT_TYPES)[number]; target: string },
) {
  const issue = store.get('Issue', input.issue);
  const target = store.get('Issue', input.target);
  const issueId = text(issue, 'id');
  const targetId = text(target, 'id');
  if (
    issue === undefined ||
    target === undefined ||
    issueId === undefined ||
    targetId === undefined
  )
    return undefined;
  if (issueId === targetId) return undefined;
  const type: RelationType = input.type === 'blocked_by' ? 'blocks' : input.type;
  const flipped = input.type === 'blocked_by';
  const normal = normalizeRelation(
    type,
    flipped ? targetId : issueId,
    flipped ? issueId : targetId,
  );
  const source = normal.sourceId === issueId ? issue : target;
  return { type, ...normal, source, target: source === issue ? target : issue };
}

/** The duplicate relation that starts at this issue, if the replica holds one. */
const duplicateOf = (read: InverseRead, issueId: string): string | undefined =>
  text(
    read.find('IssueRelation', { sourceId: issueId }).find((row) => row['type'] === 'duplicate'),
    'targetId',
  );

/** A duplicate of a duplicate points at the final canonical issue (SPEC-030 §4.2). */
function canonical(read: InverseRead, issueId: string): string {
  const seen = new Set<string>();
  let at = issueId;
  for (let next = duplicateOf(read, at); next !== undefined; next = duplicateOf(read, at)) {
    if (seen.has(next)) break;
    seen.add(at);
    at = next;
  }
  return at;
}

const categoryOf = (read: InverseRead, statusId: string | undefined): string | undefined =>
  statusId === undefined ? undefined : text(read.get('WorkflowStatus', statusId), 'category');

/**
 * Where removing the duplicate relation leaves an issue (SPEC-030 AC-7): the team's default
 * status while the issue is still in Duplicate. Undefined: its status stays, as on the server.
 */
export function unmarkedStatus(read: InverseRead, issue: StoreRow): string | undefined {
  if (categoryOf(read, text(issue, 'statusId')) !== 'duplicate') return undefined;
  const teamId = text(issue, 'teamId');
  return teamId === undefined ? undefined : text(read.get('Team', teamId), 'defaultStatusId');
}

/** The same patch the server writes when a duplicate is unmarked. */
function predictUnmarked(store: OptimisticStore, issue: StoreRow): void {
  const id = text(issue, 'id');
  const statusId = unmarkedStatus(store, issue);
  const category = categoryOf(store, statusId);
  if (id === undefined || statusId === undefined || !isStatusCategory(category)) return;
  const at = store.now.toISOString();
  const before = {
    startedAt: text(issue, 'startedAt') ?? null,
    completedAt: text(issue, 'completedAt') ?? null,
    canceledAt: text(issue, 'canceledAt') ?? null,
  };
  store.patch('Issue', id, {
    statusId,
    ...statusSideEffects<string | null>('duplicate', category, at, before),
    updatedAt: at,
  });
}

function hasRelation(read: InverseRead, sourceId: string, targetId: string, type: RelationType) {
  return read.find('IssueRelation', { sourceId, targetId }).some((row) => row['type'] === type);
}

export const relationList = defineOperation({
  name: 'relation.list',
  kind: 'query',
  domain: 'relation',
  summary: 'List an issue’s relations',
  description:
    'Lists the issues this issue blocks, is blocked by, is related to or is a duplicate of, as far as you can see them.',
  keywords: ['issue relations', 'blocking issues', 'related issues', 'duplicates'],
  input: z.object({ ...listInput, issue: IssueRef }),
  output: connectionOf(RelationSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1' }],
});

export const relationCreate = defineOperation({
  name: 'relation.create',
  kind: 'mutation',
  domain: 'relation',
  summary: 'Link two issues',
  description:
    'Adds a relation between two issues: blocks, blocked_by, related, or duplicate (which also moves issue to its team’s Duplicate status). Adding one that exists changes nothing. Issues of two different private teams can’t be linked.',
  keywords: ['block issue', 'mark as blocked', 'relate issues', 'mark as duplicate', 'link issues'],
  input: z.object({
    id: z
      .uuid({
        version: 'v7',
        error: 'Use a UUIDv7 for id, or leave it out and the server makes one',
      })
      .optional(),
    ...ends,
  }),
  output: RelationListSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-1', type: 'blocks', target: 'ENG-2' }],
  // SPEC-030 §6: the inverse is `relation.delete`. A duplicate also moved the issue's status and
  // may have replaced an earlier duplicate relation, so both go back.
  inverse: (input, read) => {
    const issue = read.get('Issue', input.issue);
    const found = storedEnds(read, input);
    const issueId = text(issue, 'id');
    if (found === undefined || issueId === undefined) return null;
    const { issue: ref, type } = input;
    if (type !== 'duplicate') {
      return hasRelation(read, found.sourceId, found.targetId, found.type)
        ? []
        : [{ op: 'relation.delete', input: { issue: ref, type, target: input.target } }];
    }
    const targetId = canonical(read, found.targetId);
    if (hasRelation(read, issueId, targetId, 'duplicate')) {
      // Marked again from Triage: the link stays, and the status goes back (SPEC-042 §6).
      const held = text(issue, 'statusId');
      return held !== undefined && categoryOf(read, held) === 'triage'
        ? [{ op: 'issue.update', input: { issue: issueId, status: held } }]
        : [];
    }
    const remove = { op: 'relation.delete', input: { issue: ref, type, target: targetId } };
    const before = duplicateOf(read, issueId);
    if (before !== undefined) {
      return [
        remove,
        { op: 'relation.create', input: { issue: ref, type, target: before }, freshId: 'id' },
      ];
    }
    const status = text(issue, 'statusId');
    return status === undefined
      ? [remove]
      : [remove, { op: 'issue.update', input: { issue: issueId, status } }];
  },
  optimistic: (store, input) => {
    // A duplicate also changes the status and may be rewritten: the server decides.
    if (input.id === undefined || input.type === 'duplicate') return;
    const found = storedEnds(store, input);
    const creatorId = text(store.get('User', 'me'), 'id');
    if (found === undefined || creatorId === undefined) return;
    if (
      store
        .find('IssueRelation', { sourceId: found.sourceId, targetId: found.targetId })
        .some((row) => row['type'] === found.type)
    )
      return;
    const groups = found.source['groups'];
    store.insert('IssueRelation', {
      id: input.id,
      type: found.type,
      sourceId: found.sourceId,
      targetId: found.targetId,
      sourceTeamId: text(found.source, 'teamId'),
      targetTeamId: text(found.target, 'teamId'),
      sourceOpen: true,
      creatorId,
      groups: Array.isArray(groups) ? groups : [],
      createdAt: store.now.toISOString(),
    });
  },
});

export const relationDelete = defineOperation({
  name: 'relation.delete',
  kind: 'mutation',
  domain: 'relation',
  summary: 'Unlink two issues',
  description:
    'Removes the relation of this type between two issues. Removing one that doesn’t exist changes nothing.',
  keywords: ['remove relation', 'unblock issue', 'unlink issues'],
  input: z.object(ends),
  output: RelationListSchema,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ issue: 'ENG-1', type: 'blocks', target: 'ENG-2' }],
  // Removing one that isn't there changes nothing, so it adds no entry.
  inverse: (input, read) => {
    const found = storedEnds(read, input);
    if (found === undefined) return null;
    if (!hasRelation(read, found.sourceId, found.targetId, found.type)) return [];
    const { issue, type, target } = input;
    const create = { op: 'relation.create', input: { issue, type, target }, freshId: 'id' };
    if (type !== 'duplicate') return [create];
    // Linking again sets Duplicate, so a status the unlink left alone is put back after it.
    const row = read.get('Issue', issue);
    const id = text(row, 'id');
    const status = text(row, 'statusId');
    const category = categoryOf(read, status);
    return id === undefined || category === undefined || category === 'duplicate'
      ? [create]
      : [create, { op: 'issue.update', input: { issue: id, status } }];
  },
  optimistic: (store, input) => {
    const found = storedEnds(store, input);
    if (found === undefined) return;
    const rows = store
      .find('IssueRelation', { sourceId: found.sourceId, targetId: found.targetId })
      .filter((row) => row['type'] === found.type);
    for (const row of rows) {
      const id = text(row, 'id');
      if (id !== undefined) store.remove('IssueRelation', id);
    }
    if (rows.length > 0 && found.type === 'duplicate') predictUnmarked(store, found.source);
  },
});
