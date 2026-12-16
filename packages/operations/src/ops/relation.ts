/** Issue relation operations (SPEC-030 §6): blocks, blocked by, related, duplicate of. */
import { IssueRef, normalizeRelation, type RelationType } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import type { OptimisticStore } from '../optimistic.js';
import { text } from './content-store.js';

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
  store: OptimisticStore,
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

export const relationList = defineOperation({
  name: 'relation.list',
  kind: 'query',
  domain: 'relation',
  summary: 'List an issue’s relations',
  description:
    'Lists the issues this issue blocks, is blocked by, is related to or is a duplicate of, as far as you can see them.',
  keywords: ['issue relations', 'blocking issues', 'related issues', 'duplicates'],
  input: z.object({ issue: IssueRef }),
  output: RelationListSchema,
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
  optimistic: (store, input) => {
    const found = storedEnds(store, input);
    if (found === undefined) return;
    for (const row of store.find('IssueRelation', {
      sourceId: found.sourceId,
      targetId: found.targetId,
    })) {
      const id = text(row, 'id');
      if (id !== undefined && row['type'] === found.type) store.remove('IssueRelation', id);
    }
  },
});
