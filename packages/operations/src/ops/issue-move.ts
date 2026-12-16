/** Moving an issue to another team (SPEC-031 §6). */
import { IssueRef, TeamRef } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';

const MovePreviewSchema = z.object({
  /** Pass back as `expect`: the move is refused if what it would do has changed. */
  digest: z.string(),
  status: z.string(),
  droppedLabels: z.array(z.string()),
  clearsEstimate: z.boolean(),
  clearsCycle: z.boolean(),
  clearsAssignee: z.boolean(),
  clearsProject: z.boolean(),
  clearsParent: z.boolean(),
  detachedSubIssues: z.number().int().nonnegative(),
  removedRelations: z.number().int().nonnegative(),
  /** The source team is private and the target is not: the issue becomes readable by more people. */
  becomesPublic: z.boolean(),
});

export const issueMoveTeamPreview = defineOperation({
  name: 'issue.moveTeamPreview',
  kind: 'query',
  domain: 'issue',
  summary: 'Preview what moving an issue to another team changes',
  description:
    'Returns the status the issue would get in the target team and what the move would drop: labels, estimate, cycle, assignee, project, parent links and relations. Pass the returned digest to issue.moveTeam as expect.',
  keywords: ['move issue preview', 'change team preview'],
  input: z.object({ issue: IssueRef, team: TeamRef }),
  output: MovePreviewSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issue: 'ENG-3', team: 'DES' }],
});

export const issueMoveTeam = defineOperation({
  name: 'issue.moveTeam',
  kind: 'mutation',
  domain: 'issue',
  summary: 'Move an issue to another team',
  description:
    'Gives the issue the next number in the target team and keeps its comments, files and history. Its old identifier keeps opening it. The status maps by category and name; labels, estimate, cycle, assignee, project, parent links and relations that do not fit the target team are dropped. Not undoable: move it back instead.',
  keywords: ['move issue', 'change team', 'transfer issue'],
  input: z.object({ issue: IssueRef, team: TeamRef, expect: z.string().optional() }),
  output: z.object({ id: z.uuid(), identifier: z.string() }),
  permission: (p) => p.any(),
  destructive: false,
  // Nothing to predict: the number, status and dropped properties are the server's to decide.
  optimistic: () => undefined,
  examples: [{ issue: 'ENG-3', team: 'DES' }],
});
