/**
 * The `IssueRelation` model (SPEC-030 §4.2, §5.1; ADR-0035): eager, one row per link between two
 * issues. It is not an issue child: it has two issues, and its groups come from both teams
 * (`relationSyncGroups`). `sourceOpen` is server-maintained.
 */
import { RELATION_TYPES } from '../issue-relation.js';
import { defineModel, ref } from './define-model.js';
import { array, bool, enumOf, str, timestamp, uuid } from './fields.js';

export const IssueRelation = defineModel('IssueRelation', {
  load: 'eager',
  fields: {
    type: enumOf(RELATION_TYPES),
    sourceId: uuid(),
    targetId: uuid(),
    sourceTeamId: uuid(),
    targetTeamId: uuid(),
    /** False while the source is closed, archived or deleted (`isSourceOpen`). */
    sourceOpen: bool(),
    creatorId: uuid(),
    groups: array(str()),
    createdAt: timestamp(),
  },
  refs: {
    source: ref('Issue', 'sourceId'),
    target: ref('Issue', 'targetId'),
    sourceTeam: ref('Team', 'sourceTeamId'),
    targetTeam: ref('Team', 'targetTeamId'),
    creator: ref('User', 'creatorId'),
  },
  indexes: ['sourceId', 'targetId'],
});
