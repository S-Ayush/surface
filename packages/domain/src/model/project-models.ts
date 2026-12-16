/**
 * The project models (SPEC-033 §4, §5.1; ADR-0038). `Project`, `ProjectMember` and
 * `ProjectMilestone` are eager, in the groups of the project's lead team; a `ProjectTeam` row is
 * in the groups of its own team; `ProjectContent` is a content model whose parent is the Project.
 */
import { PROJECT_STATUSES } from '../project.js';
import { COLOR_HUES } from '../workspace.js';
import { backRef, defineModel, ref } from './define-model.js';
import { array, day, enumOf, int, json, str, timestamp, uuid } from './fields.js';

const audit = { createdAt: timestamp(), updatedAt: timestamp() };

export const Project = defineModel('Project', {
  load: 'eager',
  fields: {
    name: str(),
    icon: str().nullable(),
    color: enumOf(COLOR_HUES),
    /** Empty when there is none. */
    summary: str(),
    status: enumOf(PROJECT_STATUSES),
    /** 0 none, 1 urgent … 4 low (`PRIORITIES`). */
    priority: int(),
    leadId: uuid().nullable(),
    /** Public in a public project; the one team of a private project (INV-16). */
    leadTeamId: uuid(),
    startDate: day().nullable(),
    targetDate: day().nullable(),
    completedAt: timestamp().nullable(),
    canceledAt: timestamp().nullable(),
    archivedAt: timestamp().nullable(),
    deletedAt: timestamp().nullable(),
    deletedById: uuid().nullable(),
    creatorId: uuid(),
    groups: array(str()),
    ...audit,
  },
  refs: {
    lead: ref('User', 'leadId'),
    leadTeam: ref('Team', 'leadTeamId'),
    creator: ref('User', 'creatorId'),
    deletedBy: ref('User', 'deletedById'),
    teams: backRef('ProjectTeam', 'projectId'),
    members: backRef('ProjectMember', 'projectId'),
    milestones: backRef('ProjectMilestone', 'projectId'),
  },
  indexes: ['leadTeamId', 'leadId'],
});

/** A team taking part in a project. The id is derived: `projectTeamId(projectId, teamId)`. */
export const ProjectTeam = defineModel('ProjectTeam', {
  load: 'eager',
  fields: {
    projectId: uuid(),
    teamId: uuid(),
    groups: array(str()),
    ...audit,
  },
  refs: { project: ref('Project', 'projectId'), team: ref('Team', 'teamId') },
  indexes: ['projectId', 'teamId'],
});

/** A member of a project. The id is derived: `projectMemberId(projectId, userId)`. */
export const ProjectMember = defineModel('ProjectMember', {
  load: 'eager',
  fields: {
    projectId: uuid(),
    userId: uuid(),
    groups: array(str()),
    ...audit,
  },
  refs: { project: ref('Project', 'projectId'), user: ref('User', 'userId') },
  indexes: ['projectId', 'userId'],
});

export const ProjectMilestone = defineModel('ProjectMilestone', {
  load: 'eager',
  fields: {
    projectId: uuid(),
    name: str(),
    /** Plain text, empty when there is none. */
    description: str(),
    targetDate: day().nullable(),
    /** Order within the project: a fractional-index key, compared in byte order. */
    sortOrder: str(),
    groups: array(str()),
    ...audit,
  },
  refs: { project: ref('Project', 'projectId') },
  indexes: ['projectId'],
});

/** A project's overview (SPEC-033 §4): one row per project, `id` = the project's id. */
export const ProjectContent = defineModel('ProjectContent', {
  load: 'content',
  parent: { model: 'Project', field: 'projectId' },
  fields: {
    projectId: uuid(),
    /** Editor JSON (SPEC-013); `EMPTY_DOC` when empty, never null. */
    overview: json(),
    /** 1 at creation, +1 per save: `project.updateOverview`'s `baseVersion`. */
    version: int(),
    ...audit,
  },
  refs: { project: ref('Project', 'projectId') },
  indexes: ['projectId'],
});
