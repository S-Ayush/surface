/**
 * Issue template operations (SPEC-044 §6; PLAN-044 S2). A template is in its team's sync groups.
 * Anyone who can see the team reads it; its members and Admins who can see it change it. The
 * server applies no template by itself: a caller reads one and passes the values (D2).
 */
import {
  ISSUE_LABEL_LIMIT,
  isValidEstimate,
  type EstimateScale,
  LabelRef,
  ProjectRef,
  readTemplateData,
  StatusRef,
  TeamRef,
  TEMPLATE_LIMIT,
  TEMPLATE_MESSAGES,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_NOTE_MAX_LENGTH,
  templateNameTaken,
  TemplateRef,
  UserRef,
  type PermissionPredicates,
  type ResolvedRefs,
  type TemplateData,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation, type InverseRead, type OperationCall } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { IssueEstimate, IssuePriority, IssueTitle } from './issue.js';
import { Timestamp } from './shared.js';

const SCALES: readonly EstimateScale[] = ['off', 'linear', 'exponential', 'fibonacci', 'tshirt'];

const Name = z
  .string()
  .trim()
  .min(1, TEMPLATE_MESSAGES.nameRequired)
  .max(
    TEMPLATE_NAME_MAX_LENGTH,
    `Template name must be at most ${TEMPLATE_NAME_MAX_LENGTH} characters`,
  );

/** Empty means none. */
const Note = z
  .string()
  .trim()
  .max(TEMPLATE_NOTE_MAX_LENGTH, `Note must be at most ${TEMPLATE_NOTE_MAX_LENGTH} characters`);

/** Like an issue's title, but a template may leave it empty. */
const Title = z.union([z.literal(''), IssueTitle]);

/** Editor JSON or Markdown; the server converts, checks and measures it. */
const Description = z
  .union([
    z.string().meta({ description: 'Markdown' }),
    z.looseObject({ type: z.literal('doc') }).meta({ description: 'Editor JSON' }),
  ])
  .meta({ description: 'The description: Markdown, or editor JSON. No files. At most 50 KB.' });

const Labels = z
  .array(LabelRef)
  .max(ISSUE_LABEL_LIMIT, `An issue can have up to ${ISSUE_LABEL_LIMIT} labels.`);

const dataOutput = {
  title: z.string(),
  /** Markdown. */
  description: z.string(),
  statusId: z.uuid().nullable(),
  priority: z.int().min(0).max(4),
  assigneeId: z.uuid().nullable(),
  labelIds: z.array(z.uuid()),
  estimate: z.int().nullable(),
  projectId: z.uuid().nullable(),
};

export const TemplateSchema = z.object({
  id: z.uuid(),
  teamId: z.uuid(),
  name: z.string(),
  note: z.string(),
  data: z.object(dataOutput),
  creatorId: z.uuid(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

/** `template.get` also gives the description as editor JSON. */
export const TemplateDetailSchema = TemplateSchema.extend({
  document: z.looseObject({ type: z.literal('doc') }).nullable(),
});

// ---------------------------------------------------------------------------------------------
// Permissions

/** Members of the template's own team and Admins (permissions §3.2), never the input's `team`. */
function mayChange(p: PermissionPredicates, refs: ResolvedRefs): boolean {
  const template = refs['template'];
  if (template === undefined || !('id' in template)) return false;
  const teamId = template['teamId'];
  if (typeof teamId !== 'string') return false;
  const named = refs['team'];
  const own = named !== undefined && 'id' in named && named.id === teamId ? named : { id: teamId };
  return p.admin() || p.teamMember(own);
}

// ---------------------------------------------------------------------------------------------
// Optimistic updates and inverses

const text = (row: StoreRow | undefined, field: string): string | undefined => {
  const value = row?.[field];
  return typeof value === 'string' ? value : undefined;
};

const idOf = (read: InverseRead, model: string, ref: string | null | undefined): string | null =>
  ref === null || ref === undefined ? null : (text(read.get(model, ref), 'id') ?? null);

interface Fields {
  readonly title?: string | undefined;
  readonly description?: string | object | null | undefined;
  readonly status?: string | null | undefined;
  readonly priority?: number | undefined;
  readonly assignee?: string | null | undefined;
  readonly labels?: readonly string[] | null | undefined;
  readonly estimate?: number | null | undefined;
  readonly project?: string | null | undefined;
}

/** The stored data after `input`. Markdown is the server's to convert, so it isn't predicted. */
function predictedData(read: InverseRead, before: TemplateData, input: Fields): TemplateData {
  const { description } = input;
  return readTemplateData({
    title: input.title ?? before.title,
    description:
      description === undefined || typeof description === 'string'
        ? before.description
        : description,
    statusId:
      input.status === undefined ? before.statusId : idOf(read, 'WorkflowStatus', input.status),
    priority: input.priority ?? before.priority,
    assigneeId:
      input.assignee === undefined ? before.assigneeId : idOf(read, 'User', input.assignee),
    labelIds:
      input.labels === undefined
        ? before.labelIds
        : (input.labels ?? []).flatMap((ref) => idOf(read, 'Label', ref) ?? []),
    estimate: input.estimate === undefined ? before.estimate : input.estimate,
    projectId:
      input.project === undefined ? before.projectId : idOf(read, 'Project', input.project),
  });
}

const teamTemplates = (store: OptimisticStore, teamId: string) =>
  store.find('Template', { teamId }).flatMap((row) => {
    const id = text(row, 'id');
    const name = text(row, 'name');
    return id === undefined || name === undefined ? [] : [{ id, name }];
  });

const flag = (row: StoreRow | undefined, field: string): boolean =>
  row?.[field] !== undefined && row[field] !== null && row[field] !== false;

/** The labels of `ids` the server would still take for `teamId`, one per exclusive group. */
function usableLabels(read: InverseRead, teamId: string, ids: readonly string[]): string[] {
  const groups = new Set<string>();
  return ids.filter((id) => {
    const label = read.get('Label', id);
    if (label === undefined || flag(label, 'archivedAt') || label['isGroup'] === true) return false;
    const own = text(label, 'teamId');
    if (own !== undefined && own !== teamId) return false;
    const parent = text(label, 'parentId');
    if (parent === undefined || read.get('Label', parent)?.['exclusive'] !== true) return true;
    if (groups.has(parent)) return false;
    groups.add(parent);
    return true;
  });
}

/**
 * The `template.create` or `.update` fields that put `data` back, leaving out what the server
 * would refuse today (SPEC-044 AC-10): one stale value must not lose the whole template.
 */
function restoreInput(read: InverseRead, teamId: string, data: TemplateData) {
  const team = read.get('Team', teamId);
  const isPrivate = team?.['private'] === true;

  const status = data.statusId === null ? undefined : read.get('WorkflowStatus', data.statusId);
  const statusOk =
    status !== undefined &&
    !flag(status, '$archived') &&
    !flag(status, 'archivedAt') &&
    status['category'] !== 'triage' &&
    status['category'] !== 'duplicate' &&
    (text(status, 'teamId') ?? teamId) === teamId;

  const user = data.assigneeId === null ? undefined : read.get('User', data.assigneeId);
  const userOk =
    user !== undefined &&
    user['active'] !== false &&
    (!isPrivate || read.find('TeamMembership', { teamId, userId: data.assigneeId }).length > 0);

  const project = data.projectId === null ? undefined : read.get('Project', data.projectId);
  const lead = text(project, 'leadTeamId');
  const projectOk =
    project !== undefined &&
    !flag(project, 'deletedAt') &&
    (lead === undefined ||
      read.get('Team', lead)?.['private'] !== true ||
      (isPrivate && lead === teamId));

  const scale = SCALES.find((s) => s === team?.['estimateScale']) ?? 'off';
  const estimateOk =
    data.estimate !== null &&
    (team?.['estimateScale'] === undefined ||
      isValidEstimate(
        {
          scale,
          extended: team['estimateExtended'] === true,
          allowZero: team['estimateAllowZero'] === true,
        },
        data.estimate,
      ));

  return {
    title: data.title,
    description: data.description,
    status: statusOk ? data.statusId : null,
    priority: data.priority,
    assignee: userOk ? data.assigneeId : null,
    labels: usableLabels(read, teamId, data.labelIds),
    estimate: estimateOk ? data.estimate : null,
    project: projectOk ? data.projectId : null,
  };
}

/** Delete's undo: create it again, with a fresh id (SPEC-044 §6). */
function recreate(read: InverseRead, ref: string): readonly OperationCall[] | null {
  const row = read.get('Template', ref);
  const teamId = text(row, 'teamId');
  const name = text(row, 'name');
  if (teamId === undefined || name === undefined) return null;
  const fields = restoreInput(read, teamId, readTemplateData(row?.['data']));
  return [
    {
      op: 'template.create',
      freshId: 'id',
      input: {
        team: teamId,
        name,
        note: text(row, 'note') ?? '',
        title: fields.title,
        ...(fields.description === null ? {} : { description: fields.description }),
        ...(fields.status === null ? {} : { status: fields.status }),
        priority: fields.priority,
        ...(fields.assignee === null ? {} : { assignee: fields.assignee }),
        labels: fields.labels,
        ...(fields.estimate === null ? {} : { estimate: fields.estimate }),
        ...(fields.project === null ? {} : { project: fields.project }),
      },
    },
  ];
}

// ---------------------------------------------------------------------------------------------

export const templateList = defineOperation({
  name: 'template.list',
  kind: 'query',
  domain: 'template',
  summary: 'List issue templates',
  description:
    'Lists the issue templates the caller can see, by name, with their title, description as Markdown and properties. With team, only that team’s. To create an issue from one, pass its values to issue.create.',
  keywords: ['list templates', 'issue templates', 'what templates exist'],
  input: z.object({ ...listInput, team: TeamRef.optional() }),
  output: connectionOf(TemplateSchema),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}, { team: 'ENG' }],
});

export const templateGet = defineOperation({
  name: 'template.get',
  kind: 'query',
  domain: 'template',
  summary: 'Get one issue template',
  description:
    'Returns one issue template by id, or by name with team, with its description as Markdown and as editor JSON. To create an issue from it, pass its values to issue.create.',
  keywords: ['get template', 'read template', 'template details'],
  input: z.object({ template: TemplateRef, team: TeamRef.optional() }),
  output: TemplateDetailSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ template: 'Bug report', team: 'ENG' }],
});

export const templateCreate = defineOperation({
  name: 'template.create',
  kind: 'mutation',
  domain: 'template',
  summary: 'Create an issue template',
  description:
    'Creates an issue template for a team: a name, an optional note, and the title, description and properties new issues start with. Names are unique per team. A team can have 50. The description can’t hold files.',
  keywords: ['create template', 'new template', 'save as template', 'issue template'],
  input: z.object({
    id: z.uuid({ version: 'v7', error: 'Use a UUIDv7 for id, or leave it out' }).optional(),
    team: TeamRef,
    name: Name,
    note: Note.optional(),
    title: Title.optional(),
    description: Description.nullable().optional(),
    status: StatusRef.nullable().optional(),
    priority: IssuePriority.optional(),
    assignee: UserRef.nullable().optional(),
    labels: Labels.nullable().optional(),
    estimate: IssueEstimate.nullable().optional(),
    project: ProjectRef.nullable().optional(),
  }),
  output: TemplateSchema,
  permission: (p, refs) => p.admin() || p.teamMember(refs['team']),
  destructive: false,
  examples: [{ team: 'ENG', name: 'Release checklist', title: 'Release', priority: 2 }],
  optimistic: (store, input) => {
    if (input.id === undefined) return;
    const teamRow = store.get('Team', input.team);
    const teamId = text(teamRow, 'id');
    const creatorId = text(store.get('User', 'me'), 'id');
    if (teamId === undefined || creatorId === undefined) return;
    const others = teamTemplates(store, teamId);
    if (templateNameTaken(others, input.name)) {
      throw new OptimisticRefusal(
        TEMPLATE_MESSAGES.nameTaken(text(teamRow, 'key') ?? 'The team', input.name),
      );
    }
    if (others.length >= TEMPLATE_LIMIT) throw new OptimisticRefusal(TEMPLATE_MESSAGES.limit);
    const at = store.now.toISOString();
    const groups = teamRow?.['groups'];
    store.insert('Template', {
      id: input.id,
      teamId,
      name: input.name,
      note: input.note ?? '',
      kind: 'issue',
      data: predictedData(store, readTemplateData(null), input),
      creatorId,
      groups: Array.isArray(groups) ? groups : [],
      createdAt: at,
      updatedAt: at,
    });
  },
});

export const templateUpdate = defineOperation({
  name: 'template.update',
  kind: 'mutation',
  domain: 'template',
  summary: 'Change an issue template',
  description:
    'Changes an issue template’s name, note or values. Fields left out stay as they are; null clears a property. Name the template by id, or by name with team. Issues already created from it don’t change.',
  keywords: ['update template', 'edit template', 'rename template'],
  input: z.object({
    template: TemplateRef,
    team: TeamRef.optional(),
    name: Name.optional(),
    note: Note.optional(),
    title: Title.optional(),
    description: Description.nullable().optional(),
    status: StatusRef.nullable().optional(),
    priority: IssuePriority.optional(),
    assignee: UserRef.nullable().optional(),
    labels: Labels.nullable().optional(),
    estimate: IssueEstimate.nullable().optional(),
    project: ProjectRef.nullable().optional(),
  }),
  output: TemplateSchema,
  permission: mayChange,
  destructive: false,
  examples: [{ template: 'Bug report', team: 'ENG', priority: 2 }],
  optimistic: (store, input) => {
    const row = store.get('Template', input.template);
    const id = text(row, 'id');
    const teamId = text(row, 'teamId');
    if (id === undefined || teamId === undefined) return;
    if (
      input.name !== undefined &&
      templateNameTaken(teamTemplates(store, teamId), input.name, id)
    ) {
      const key = text(store.get('Team', teamId), 'key') ?? 'The team';
      throw new OptimisticRefusal(TEMPLATE_MESSAGES.nameTaken(key, input.name));
    }
    store.patch('Template', id, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.note === undefined ? {} : { note: input.note }),
      data: predictedData(store, readTemplateData(row?.['data']), input),
      updatedAt: store.now.toISOString(),
    });
  },
  inverse: (input, read) => {
    const row = read.get('Template', input.template);
    const id = text(row, 'id');
    const teamId = text(row, 'teamId');
    if (id === undefined || teamId === undefined) return null;
    const before = restoreInput(read, teamId, readTemplateData(row?.['data']));
    const changed = Object.fromEntries(
      Object.entries(before).filter(([key]) => input[key as keyof typeof before] !== undefined),
    );
    const patch = {
      ...changed,
      ...(input.name === undefined ? {} : { name: text(row, 'name') }),
      ...(input.note === undefined ? {} : { note: text(row, 'note') }),
    };
    return Object.keys(patch).length === 0
      ? []
      : [{ op: 'template.update', input: { template: id, team: teamId, ...patch } }];
  },
});

export const templateDelete = defineOperation({
  name: 'template.delete',
  kind: 'mutation',
  domain: 'template',
  summary: 'Delete an issue template',
  description:
    'Deletes an issue template for good. Issues created from it keep their values. Name it by id, or by name with team.',
  keywords: ['delete template', 'remove template'],
  input: z.object({ template: TemplateRef, team: TeamRef.optional() }),
  output: z.object({ id: z.uuid() }),
  permission: mayChange,
  destructive: true,
  examples: [{ template: 'Bug report', team: 'ENG' }],
  optimistic: (store, input) => {
    const id = text(store.get('Template', input.template), 'id');
    if (id !== undefined) store.remove('Template', id);
  },
  inverse: (input, read) => recreate(read, input.template),
});
