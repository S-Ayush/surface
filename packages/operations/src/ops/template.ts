/**
 * Issue template operations (SPEC-044 §6; PLAN-044 S2). A template is in its team's sync groups.
 * Anyone who can see the team reads it; its members and Admins who can see it change it. The
 * server applies no template by itself: a caller reads one and passes the values (D2).
 */
import {
  ISSUE_LABEL_LIMIT,
  isValidEstimate,
  type EstimateScale,
  plainMentions,
  type DocNodeJSON,
  type MentionRef,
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
import { defineOperation, type InverseRead, type OperationCall, type Refitted } from '../define.js';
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

/** Whether a public or `teamId`'s own private audience may be shown what `homeId` holds. */
function sharedWith(read: InverseRead, teamId: string, homeId: string | undefined): boolean {
  const home = homeId === undefined ? undefined : read.get('Team', homeId);
  if (home === undefined) return false;
  return (
    home['private'] !== true ||
    (homeId === teamId && read.get('Team', teamId)?.['private'] === true)
  );
}

/** As the server's `checkMentions`, on the replica: one that isn't held can't be vouched for. */
function mentionUsable(read: InverseRead, teamId: string, mention: MentionRef): boolean {
  if (mention.kind === 'user') return true;
  if (mention.kind === 'document') return false;
  const row = read.get(mention.kind === 'issue' ? 'Issue' : 'Project', mention.id);
  if (row === undefined || flag(row, 'deletedAt')) return false;
  return sharedWith(read, teamId, text(row, mention.kind === 'issue' ? 'teamId' : 'leadTeamId'));
}

function statusUsable(read: InverseRead, teamId: string, id: unknown): boolean {
  const status = typeof id === 'string' ? read.get('WorkflowStatus', id) : undefined;
  return (
    status !== undefined &&
    !flag(status, '$archived') &&
    !flag(status, 'archivedAt') &&
    status['category'] !== 'triage' &&
    status['category'] !== 'duplicate' &&
    (text(status, 'teamId') ?? teamId) === teamId
  );
}

function assigneeUsable(read: InverseRead, teamId: string, id: unknown): boolean {
  const user = typeof id === 'string' ? read.get('User', id) : undefined;
  return (
    user !== undefined &&
    user['active'] !== false &&
    (read.get('Team', teamId)?.['private'] !== true ||
      read.find('TeamMembership', { teamId, userId: id }).length > 0)
  );
}

function projectUsable(read: InverseRead, teamId: string, id: unknown): boolean {
  const project = typeof id === 'string' ? read.get('Project', id) : undefined;
  if (project === undefined || flag(project, 'deletedAt')) return false;
  const lead = text(project, 'leadTeamId');
  return lead === undefined || sharedWith(read, teamId, lead);
}

function estimateUsable(read: InverseRead, teamId: string, estimate: unknown): boolean {
  const team = read.get('Team', teamId);
  if (typeof estimate !== 'number') return false;
  if (team?.['estimateScale'] === undefined) return true;
  const scale = SCALES.find((s) => s === team['estimateScale']) ?? 'off';
  return isValidEstimate(
    {
      scale,
      extended: team['estimateExtended'] === true,
      allowZero: team['estimateAllowZero'] === true,
    },
    estimate,
  );
}

const SINGLE = [
  ['status', statusUsable, 'its status'],
  ['assignee', assigneeUsable, 'its assignee'],
  ['estimate', estimateUsable, 'its estimate'],
  ['project', projectUsable, 'its project'],
] as const;

/**
 * A `template.create` or `.update` input as the server would still take it (SPEC-044 AC-10): a
 * value that can't be used any more is left out (an update clears it), and a mention becomes
 * plain text. Read when undo runs, not when the entry is made: things change in between.
 */
function refitTemplate(input: unknown, read: InverseRead): Refitted {
  if (typeof input !== 'object' || input === null) return { input, dropped: [] };
  const fields: Record<string, unknown> = { ...input };
  const teamId = text(read.get('Team', String(fields['team'])), 'id');
  if (teamId === undefined) return { input, dropped: [] };
  const clears = 'template' in fields;
  const dropped: string[] = [];

  for (const [key, usable, name] of SINGLE) {
    const value = fields[key];
    if (value === undefined || value === null || usable(read, teamId, value)) continue;
    dropped.push(name);
    if (clears) fields[key] = null;
    else delete fields[key];
  }
  const labels = fields['labels'];
  if (Array.isArray(labels)) {
    const kept = usableLabels(read, teamId, labels.map(String));
    const lost = labels.length - kept.length;
    if (lost > 0) dropped.push(lost === 1 ? 'a label' : `${String(lost)} labels`);
    fields['labels'] = kept;
  }
  const description = fields['description'];
  if (isDoc(description)) {
    const plain = plainMentions(description, (m) => mentionUsable(read, teamId, m));
    if (plain.replaced > 0) {
      dropped.push(plain.replaced === 1 ? 'a mention' : `${String(plain.replaced)} mentions`);
      fields['description'] = plain.doc;
    }
  }
  return { input: fields, dropped };
}

const isDoc = (value: unknown): value is DocNodeJSON =>
  typeof value === 'object' && value !== null && 'type' in value && value.type === 'doc';

/** The stored values as `template.create` or `.update` take them; `refit` drops the stale ones. */
function restoreInput(data: TemplateData) {
  return {
    title: data.title,
    description: data.description,
    status: data.statusId,
    priority: data.priority,
    assignee: data.assigneeId,
    labels: [...data.labelIds],
    estimate: data.estimate,
    project: data.projectId,
  };
}

/** Delete's undo: create it again, with a fresh id (SPEC-044 §6). */
function recreate(read: InverseRead, ref: string): readonly OperationCall[] | null {
  const row = read.get('Template', ref);
  const teamId = text(row, 'teamId');
  const name = text(row, 'name');
  if (teamId === undefined || name === undefined) return null;
  const fields = restoreInput(readTemplateData(row?.['data']));
  const set = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
  return [
    {
      op: 'template.create',
      freshId: 'id',
      input: { team: teamId, name, note: text(row, 'note') ?? '', ...set },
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
    'Returns one issue template by id, or by name with team, with its description as Markdown and as editor JSON. Ids are as saved, so one may be stale; issue.create refuses it and names it. To create an issue from it, pass its values to issue.create.',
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
  refit: refitTemplate,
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
  refit: refitTemplate,
  inverse: (input, read) => {
    const row = read.get('Template', input.template);
    const id = text(row, 'id');
    const teamId = text(row, 'teamId');
    if (id === undefined || teamId === undefined) return null;
    const before = restoreInput(readTemplateData(row?.['data']));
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
