/**
 * Project and milestone operations (SPEC-033 §6). Who may see a project decides who may edit it
 * (permissions §3.4), so the permission is `any` and visibility is the reference's check.
 */
import {
  COLOR_HUES,
  MilestoneRef,
  milestoneDescriptionSchema,
  milestoneNameSchema,
  projectNameSchema,
  projectPrioritySchema,
  ProjectRef,
  projectStatusSchema,
  projectSummarySchema,
  TeamRef,
  UserRef,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import type { OptimisticStore } from '../optimistic.js';
import { text } from './content-store.js';
import { DocumentSchema } from './document.js';
import { ResourceLinkSchema } from './resource-link.js';
import { Timestamp } from './shared.js';
import { connectionOf, listInput } from '../list.js';

const NewId = z
  .uuid({ version: 'v7', error: 'Use a UUIDv7 for id, or leave it out and the server makes one' })
  .optional();
const Day = z.iso.date('Use a calendar date, like 2026-12-21');
const Icon = z.string().trim().min(1).max(64);
const Color = z.enum(COLOR_HUES);

export const MilestoneSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  targetDate: z.string().nullable(),
  sortOrder: z.string(),
});

export const ProjectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  icon: z.string().nullable(),
  color: Color,
  summary: z.string(),
  status: projectStatusSchema,
  priority: z.int(),
  leadId: z.uuid().nullable(),
  leadTeamId: z.uuid(),
  startDate: z.string().nullable(),
  targetDate: z.string().nullable(),
  completedAt: Timestamp.nullable(),
  canceledAt: Timestamp.nullable(),
  archivedAt: Timestamp.nullable(),
  deletedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

export const ProjectDetailSchema = ProjectSchema.extend({
  /** The participating teams the caller can see. */
  teams: z.array(z.object({ id: z.uuid(), key: z.string(), name: z.string() })),
  members: z.array(z.object({ id: z.uuid(), name: z.string() })),
  milestones: z.array(MilestoneSchema),
  overview: z.object({ markdown: z.string(), json: z.record(z.string(), z.unknown()) }),
  /** The overview's version: `project.updateOverview`'s `baseVersion`. */
  version: z.int().min(1),
  /** The project's live documents and its links, oldest first (SPEC-043 §6). */
  documents: z.array(DocumentSchema),
  links: z.array(ResourceLinkSchema),
});

const Amount = z.object({ count: z.int(), points: z.int() });
const Totals = z.object({ scope: Amount, started: Amount, completed: Amount });

export const ProjectProgressSchema = z.object({
  overall: Totals,
  milestones: z.array(z.object({ id: z.uuid(), totals: Totals })),
  series: z.array(z.object({ at: Timestamp, totals: Totals })),
});

const fields = {
  icon: Icon.nullable().optional(),
  color: Color.optional(),
  summary: projectSummarySchema.optional(),
  status: projectStatusSchema.optional(),
  priority: projectPrioritySchema.optional(),
  lead: UserRef.nullable().optional(),
  startDate: Day.nullable().optional(),
  targetDate: Day.nullable().optional(),
};

/** Predicts the plain fields of a project patch; references other than by id wait for the server. */
function projectPatch(store: OptimisticStore, input: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  for (const key of [
    'name',
    'icon',
    'color',
    'summary',
    'status',
    'priority',
    'startDate',
    'targetDate',
  ]) {
    if (input[key] !== undefined) patch[key] = input[key];
  }
  const lead = input['lead'];
  if (lead === null) patch['leadId'] = null;
  else if (typeof lead === 'string') {
    const id = text(store.get('User', lead), 'id');
    if (id !== undefined) patch['leadId'] = id;
  }
  return patch;
}

export const projectList = defineOperation({
  name: 'project.list',
  kind: 'query',
  domain: 'project',
  summary: 'List projects',
  description:
    'Lists the projects you can see, by name. With team, only those the team takes part in. Filter by name, status, priority, lead, member, team, creator, startDate or targetDate.',
  keywords: ['list projects', 'team projects', 'roadmap'],
  input: z.object({ ...listInput, team: TeamRef.optional() }),
  output: connectionOf(ProjectSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}, { team: 'ENG' }],
});

export const projectCreate = defineOperation({
  name: 'project.create',
  kind: 'mutation',
  domain: 'project',
  summary: 'Create a project',
  description:
    'Creates a project led by a team. A project of a private team is private to that team. startDate and targetDate are calendar dates.',
  keywords: ['create project', 'new project', 'start a project'],
  input: z.object({ id: NewId, name: projectNameSchema, team: TeamRef, ...fields }),
  output: ProjectSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ team: 'ENG', name: 'Launch', id: '01930000-0000-7000-8000-000000003301' }],
  ui: { title: 'Create project…', icon: 'plus', contexts: ['team', 'global'], shortcut: null },
  optimistic: (store, input) => {
    if (input.id === undefined) return;
    const team = store.get('Team', input.team);
    const teamId = text(team, 'id');
    const creatorId = text(store.get('User', 'me'), 'id');
    if (team === undefined || teamId === undefined || creatorId === undefined) return;
    const at = store.now.toISOString();
    const groups = team['groups'];
    store.insert('Project', {
      id: input.id,
      icon: null,
      color: 'gray',
      summary: '',
      status: 'backlog',
      priority: 0,
      leadId: null,
      startDate: null,
      targetDate: null,
      ...projectPatch(store, input),
      leadTeamId: teamId,
      completedAt: null,
      canceledAt: null,
      archivedAt: null,
      deletedAt: null,
      deletedById: null,
      creatorId,
      groups: Array.isArray(groups) ? groups : [],
      createdAt: at,
      updatedAt: at,
    });
  },
});

export const projectGet = defineOperation({
  name: 'project.get',
  kind: 'query',
  domain: 'project',
  summary: 'Get a project with its teams, members, milestones and overview',
  description:
    'Returns one project by name or id, with the teams you can see, members, milestones and the overview.',
  keywords: ['get project', 'project details', 'project milestones'],
  input: z.object({ project: ProjectRef }),
  output: ProjectDetailSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch' }],
});

export const projectProgress = defineOperation({
  name: 'project.progress',
  kind: 'query',
  domain: 'project',
  summary: 'Scope, started and completed work of a project',
  description:
    'Returns a project’s scope, started and completed totals by issue count and points, overall and per milestone, with a weekly series. Counts only the issues you can see; canceled and duplicate issues are left out.',
  keywords: ['project progress', 'project graph', 'milestone progress'],
  input: z.object({ project: ProjectRef }),
  output: ProjectProgressSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch' }],
});

export const projectUpdate = defineOperation({
  name: 'project.update',
  kind: 'mutation',
  domain: 'project',
  summary: 'Change a project’s name, status, lead or dates',
  description:
    'Changes any of name, icon, color, summary, status, priority, lead, startDate and targetDate (null clears icon, lead and the dates).',
  keywords: ['update project', 'rename project', 'project status', 'project lead'],
  input: z.object({ project: ProjectRef, name: projectNameSchema.optional(), ...fields }),
  output: ProjectSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch', status: 'in_progress', lead: 'me' }],
  optimistic: (store, input) => {
    const id = text(store.get('Project', input.project), 'id');
    if (id === undefined) return;
    const patch = projectPatch(store, input);
    if (Object.keys(patch).length > 0)
      store.patch('Project', id, { ...patch, updatedAt: store.now.toISOString() });
  },
});

export const projectUpdateOverview = defineOperation({
  name: 'project.updateOverview',
  kind: 'mutation',
  domain: 'project',
  summary: 'Save a project’s overview',
  description:
    'Replaces the overview with Markdown or editor JSON, at most 200 KB. baseVersion is the version you edited; a newer one on the server is a CONFLICT.',
  keywords: ['project overview', 'project description', 'edit project brief'],
  input: z.object({
    project: ProjectRef,
    overview: z.union([z.string(), z.record(z.string(), z.unknown())]),
    baseVersion: z.int().min(1),
  }),
  output: ProjectDetailSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch', overview: 'Ship the public beta.', baseVersion: 1 }],
});

export const projectAddTeam = defineOperation({
  name: 'project.addTeam',
  kind: 'mutation',
  domain: 'project',
  summary: 'Add a team to a project',
  description:
    'Adds a team to a project. Adding a public team to a private project makes the project visible to everyone, and needs confirmPublic: true.',
  keywords: ['add team to project', 'share project'],
  input: z.object({ project: ProjectRef, team: TeamRef, confirmPublic: z.boolean().optional() }),
  output: ProjectDetailSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch', team: 'MP' }],
});

export const projectRemoveTeam = defineOperation({
  name: 'project.removeTeam',
  kind: 'mutation',
  domain: 'project',
  summary: 'Remove a team from a project',
  description:
    'Removes a team that has no issues in the project. A public project keeps at least one public team.',
  keywords: ['remove team from project', 'leave project'],
  input: z.object({ project: ProjectRef, team: TeamRef }),
  output: ProjectDetailSchema,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ project: 'Launch', team: 'MP' }],
});

export const projectAddMember = defineOperation({
  name: 'project.addMember',
  kind: 'mutation',
  domain: 'project',
  summary: 'Add a member to a project',
  description:
    'Adds a person to a project’s members. In a private project they must be a member of its team.',
  keywords: ['add project member', 'assign to project'],
  input: z.object({ project: ProjectRef, user: UserRef }),
  output: ProjectDetailSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch', user: 'me' }],
});

export const projectRemoveMember = defineOperation({
  name: 'project.removeMember',
  kind: 'mutation',
  domain: 'project',
  summary: 'Remove a member from a project',
  description: 'Removes a person from a project’s members.',
  keywords: ['remove project member', 'unassign from project'],
  input: z.object({ project: ProjectRef, user: UserRef }),
  output: ProjectDetailSchema,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ project: 'Launch', user: 'me' }],
});

export const milestoneCreate = defineOperation({
  name: 'milestone.create',
  kind: 'mutation',
  domain: 'milestone',
  summary: 'Add a milestone to a project',
  description: 'Adds a milestone after the project’s last one.',
  keywords: ['create milestone', 'new milestone', 'project phase'],
  input: z.object({
    id: NewId,
    project: ProjectRef,
    name: milestoneNameSchema,
    description: milestoneDescriptionSchema.optional(),
    targetDate: Day.nullable().optional(),
  }),
  output: MilestoneSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: 'Launch', name: 'Beta', id: '01930000-0000-7000-8000-000000003302' }],
  optimistic: (store, input) => {
    if (input.id === undefined) return;
    const project = store.get('Project', input.project);
    const projectId = text(project, 'id');
    if (project === undefined || projectId === undefined) return;
    const at = store.now.toISOString();
    const groups = project['groups'];
    store.insert('ProjectMilestone', {
      id: input.id,
      projectId,
      name: input.name,
      description: input.description ?? '',
      targetDate: input.targetDate ?? null,
      // A prediction: the server computes the key under the project lock.
      sortOrder: 'z',
      groups: Array.isArray(groups) ? groups : [],
      createdAt: at,
      updatedAt: at,
    });
  },
});

export const milestoneUpdate = defineOperation({
  name: 'milestone.update',
  kind: 'mutation',
  domain: 'milestone',
  summary: 'Change or reorder a milestone',
  description:
    'Changes a milestone’s name, description or targetDate. after moves it behind another milestone of the project, or first with null.',
  keywords: ['update milestone', 'rename milestone', 'reorder milestones'],
  input: z.object({
    milestone: MilestoneRef,
    name: milestoneNameSchema.optional(),
    description: milestoneDescriptionSchema.optional(),
    targetDate: Day.nullable().optional(),
    after: MilestoneRef.nullable().optional(),
  }),
  output: MilestoneSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ milestone: '01930000-0000-7000-8000-000000003302', name: 'Public beta' }],
  optimistic: (store, input) => {
    const id = text(store.get('ProjectMilestone', input.milestone), 'id');
    if (id === undefined) return;
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch['name'] = input.name;
    if (input.description !== undefined) patch['description'] = input.description;
    if (input.targetDate !== undefined) patch['targetDate'] = input.targetDate;
    if (Object.keys(patch).length > 0)
      store.patch('ProjectMilestone', id, { ...patch, updatedAt: store.now.toISOString() });
  },
});

export const milestoneDelete = defineOperation({
  name: 'milestone.delete',
  kind: 'mutation',
  domain: 'milestone',
  summary: 'Delete a milestone',
  description: 'Deletes a milestone. Its issues stay in the project, without a milestone.',
  keywords: ['delete milestone', 'remove milestone'],
  input: z.object({ milestone: MilestoneRef }),
  output: z.object({ id: z.uuid() }),
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ milestone: '01930000-0000-7000-8000-000000003302' }],
  optimistic: (store, input) => {
    const id = text(store.get('ProjectMilestone', input.milestone), 'id');
    if (id !== undefined) store.remove('ProjectMilestone', id);
  },
});

export const projectDelete = defineOperation({
  name: 'project.delete',
  kind: 'mutation',
  domain: 'project',
  summary: 'Delete a project',
  description:
    'Moves a project to Recently deleted. Its issues are kept, and project.restore brings it back within 30 days.',
  keywords: ['delete project', 'remove project'],
  input: z.object({ project: ProjectRef }),
  output: ProjectSchema,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ project: '01930000-0000-7000-8000-000000003301' }],
  optimistic: (store, input) => {
    const id = text(store.get('Project', input.project), 'id');
    if (id !== undefined) store.patch('Project', id, { deletedAt: store.now.toISOString() });
  },
});

export const projectRestore = defineOperation({
  name: 'project.restore',
  kind: 'mutation',
  domain: 'project',
  summary: 'Restore a deleted project',
  description:
    'Restores a project from Recently deleted, with its issues and milestones. Name it by id.',
  keywords: ['restore project', 'undelete project'],
  input: z.object({ project: ProjectRef }),
  output: ProjectSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ project: '01930000-0000-7000-8000-000000003301' }],
  optimistic: (store, input) => {
    const id = text(store.get('Project', input.project), 'id');
    if (id !== undefined) store.patch('Project', id, { deletedAt: null, deletedById: null });
  },
});

export const projectExpire = defineOperation({
  name: 'project.expire',
  kind: 'mutation',
  domain: 'project',
  summary: 'Purge or archive a project that is due (the trash-purge job)',
  description:
    'Deletes a project for good 30 days after it was deleted, clearing it from its issues, or archives a completed or canceled project after its lead team’s auto-archive period. Only the trash-purge job calls it. outcome is none when the project is not due.',
  keywords: ['purge project', 'auto archive project'],
  input: z.object({ project: ProjectRef }),
  output: z.object({ outcome: z.enum(['purged', 'archived', 'none']) }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ project: '01930000-0000-7000-8000-000000003301' }],
});
