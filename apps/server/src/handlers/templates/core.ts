/**
 * The rules of the template operations (SPEC-044 §4 to §6; PLAN-044 S2), written against
 * `TemplateAccess` (reads and locks) and the repo (writes), so unit tests run them on an
 * in-memory scope. Lock order: the team row `FOR NO KEY UPDATE` first, which serialises the name
 * and limit checks, then the template row.
 */
import {
  docJsonBytes,
  EMPTY_TEMPLATE_DATA,
  isValidEstimate,
  issueStatusProblem,
  type MentionLabel,
  readTemplateData,
  TEMPLATE_LIMIT,
  TEMPLATE_MESSAGES,
  templateDescriptionProblem,
  templateNameTaken,
  type DocNodeJSON,
  type EstimateConfig,
  type StatusCategory,
  type TemplateData,
} from '@surface/domain';
import { docMentions, docToMarkdown, markdownToDoc, validateDoc } from '@surface/editor/schema';
import { SurfaceError } from '../../executor/errors.js';
import type { OverwriteGuard } from '../overwrite-guard.js';

export interface TemplateRow {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly note: string;
  readonly data: unknown;
  readonly creatorId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TemplateTeam {
  readonly id: string;
  readonly key: string;
  readonly private: boolean;
  readonly estimate: EstimateConfig;
}

export interface TemplateLabel {
  readonly id: string;
  readonly teamId: string | null;
  readonly isGroup: boolean;
  readonly parentId: string | null;
  readonly archived: boolean;
  /** Whether the label's group allows one of its labels only. */
  readonly groupExclusive: boolean;
}

export interface TemplateAccess {
  lockTeam(teamId: string): Promise<TemplateTeam | undefined>;
  teamTemplates(teamId: string): Promise<readonly { id: string; name: string }[]>;
  lockTemplate(id: string): Promise<TemplateRow | undefined>;
  status(
    id: string,
  ): Promise<{ teamId: string; category: StatusCategory; archived?: boolean } | undefined>;
  labels(ids: readonly string[]): Promise<readonly TemplateLabel[]>;
  isMember(teamId: string, userId: string): Promise<boolean>;
  project(
    id: string,
  ): Promise<{ leadTeamId: string; leadPrivate: boolean; deleted?: boolean } | undefined>;
  /** The team of an issue or project the writer can see (a project's lead team). */
  mentionHome(
    kind: 'issue' | 'project',
    id: string,
  ): Promise<{ teamId: string; private: boolean } | undefined>;
}

export interface TemplateRepo {
  insert(model: 'Template', row: Record<string, unknown>): Promise<unknown>;
  update(model: 'Template', id: string, patch: Record<string, unknown>): Promise<unknown>;
  deleteWhere(model: 'Template', field: 'id', ids: readonly string[]): Promise<unknown>;
}

/** The values of a call, as ids. A key left out stays as stored; null clears it. */
export interface TemplateChange {
  readonly title?: string | undefined;
  readonly description?: DocNodeJSON | null | undefined;
  readonly statusId?: string | null | undefined;
  readonly priority?: number | undefined;
  readonly assigneeId?: string | null | undefined;
  readonly labelIds?: readonly string[] | undefined;
  readonly estimate?: number | null | undefined;
  readonly projectId?: string | null | undefined;
}

function invalid(path: string, message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: [path], message }] });
}

const conflict = (message: string) => new SurfaceError('CONFLICT', message);
const gone = () =>
  new SurfaceError('CONFLICT', 'This template changed at the same time. Try again.');

/**
 * The input's description as a stored document: converted, validated, no files, at most 50 KB
 * (SPEC-044 §4). Null stays null, and so does an empty document.
 */
export function templateDocument(input: string | object | null): DocNodeJSON | null {
  if (input === null) return null;
  const result = validateDoc(typeof input === 'string' ? markdownToDoc(input) : input);
  if (!result.ok) {
    throw invalid('description', result.problems[0]?.message ?? 'Description is not a document.');
  }
  const problem = templateDescriptionProblem(result.doc);
  if (problem !== undefined) throw invalid('description', problem);
  return docToMarkdown(result.doc).trim() === '' && docJsonBytes(result.doc) < 200
    ? null
    : result.doc;
}

/**
 * Checks each value the call sets against the team's audience (SPEC-044 §5, AC-8). References are
 * already resolved and visible to the actor; this is what the row may carry to everyone who sees
 * the team.
 */
async function checkMentions(
  access: TemplateAccess,
  team: TemplateTeam,
  doc: DocNodeJSON,
): Promise<void> {
  for (const mention of docMentions(doc)) {
    // People are visible to everyone (permissions §5).
    if (mention.kind === 'user') continue;
    const home =
      mention.kind === 'document' ? undefined : await access.mentionHome(mention.kind, mention.id);
    // Unknown, hidden from the writer and private to another audience answer alike.
    if (home === undefined || (home.private && !(team.private && home.teamId === team.id))) {
      throw invalid('description', TEMPLATE_MESSAGES.mention);
    }
  }
}

async function checkAudience(
  access: TemplateAccess,
  team: TemplateTeam,
  change: TemplateChange,
): Promise<void> {
  if (change.description) await checkMentions(access, team, change.description);
  if (change.statusId) {
    const status = await access.status(change.statusId);
    if (
      status === undefined ||
      status.teamId !== team.id ||
      status.archived === true ||
      issueStatusProblem(status.category) !== undefined
    ) {
      throw invalid('status', TEMPLATE_MESSAGES.status);
    }
  }
  if (change.labelIds !== undefined && change.labelIds.length > 0) {
    const found = await access.labels(change.labelIds);
    const groups = new Set<string>();
    for (const id of change.labelIds) {
      const label = found.find((l) => l.id === id);
      if (
        label === undefined ||
        label.isGroup ||
        label.archived ||
        (label.teamId !== null && label.teamId !== team.id)
      ) {
        throw invalid('labels', TEMPLATE_MESSAGES.label);
      }
      if (label.parentId !== null && label.groupExclusive) {
        if (groups.has(label.parentId)) throw invalid('labels', TEMPLATE_MESSAGES.exclusive);
        groups.add(label.parentId);
      }
    }
  }
  if (change.assigneeId && team.private && !(await access.isMember(team.id, change.assigneeId))) {
    throw invalid('assignee', TEMPLATE_MESSAGES.assignee);
  }
  if (
    change.estimate !== undefined &&
    change.estimate !== null &&
    !isValidEstimate(team.estimate, change.estimate)
  ) {
    throw invalid('estimate', TEMPLATE_MESSAGES.estimate);
  }
  if (change.projectId) {
    const project = await access.project(change.projectId);
    if (project === undefined) throw invalid('project', TEMPLATE_MESSAGES.privateProject);
    if (project.deleted === true) throw invalid('project', TEMPLATE_MESSAGES.deletedProject);
    // A private project's id may only travel to the one team that sees it.
    if (project.leadPrivate && !(team.private && project.leadTeamId === team.id)) {
      throw invalid('project', TEMPLATE_MESSAGES.privateProject);
    }
  }
}

function merge(before: TemplateData, change: TemplateChange): TemplateData {
  const set = <T>(value: T | undefined, kept: T): T => (value === undefined ? kept : value);
  return {
    title: set(change.title, before.title),
    description: set(change.description, before.description),
    statusId: set(change.statusId, before.statusId),
    priority: set(change.priority, before.priority),
    assigneeId: set(change.assigneeId, before.assigneeId),
    labelIds: [...set(change.labelIds, before.labelIds)],
    estimate: set(change.estimate, before.estimate),
    projectId: set(change.projectId, before.projectId),
  };
}

export interface CreateTemplate {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly note: string;
  readonly creatorId: string;
  readonly change: TemplateChange;
}

export async function createTemplate(
  access: TemplateAccess,
  repo: TemplateRepo,
  input: CreateTemplate,
): Promise<TemplateRow> {
  const team = await access.lockTeam(input.teamId);
  if (team === undefined) throw gone();
  const others = await access.teamTemplates(team.id);
  if (templateNameTaken(others, input.name)) {
    throw conflict(TEMPLATE_MESSAGES.nameTaken(team.key, input.name));
  }
  if (others.length >= TEMPLATE_LIMIT) throw invalid('team', TEMPLATE_MESSAGES.limit);
  await checkAudience(access, team, input.change);
  await repo.insert('Template', {
    id: input.id,
    teamId: team.id,
    name: input.name,
    note: input.note,
    kind: 'issue',
    data: merge(EMPTY_TEMPLATE_DATA, input.change),
    creatorId: input.creatorId,
  });
  const row = await access.lockTemplate(input.id);
  if (row === undefined) throw gone();
  return row;
}

export async function updateTemplate(
  access: TemplateAccess,
  repo: TemplateRepo,
  input: {
    readonly id: string;
    readonly teamId: string;
    readonly name?: string | undefined;
    readonly note?: string | undefined;
    readonly change: TemplateChange;
    /** Refuses writing over a description the writer's app couldn't show (SPEC-041 §4.5). */
    readonly assertOverwrite?: OverwriteGuard;
  },
): Promise<TemplateRow> {
  const team = await access.lockTeam(input.teamId);
  if (team === undefined) throw gone();
  const before = await access.lockTemplate(input.id);
  if (before === undefined) throw gone();
  if (input.change.description !== undefined) input.assertOverwrite?.(before.data);
  if (
    input.name !== undefined &&
    templateNameTaken(await access.teamTemplates(team.id), input.name, before.id)
  ) {
    throw conflict(TEMPLATE_MESSAGES.nameTaken(team.key, input.name));
  }
  // Only what this call sets: a value that has since become unusable doesn't block a rename.
  await checkAudience(access, team, input.change);
  await repo.update('Template', before.id, {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.note === undefined ? {} : { note: input.note }),
    data: merge(readTemplateData(before.data), input.change),
  });
  const row = await access.lockTemplate(before.id);
  if (row === undefined) throw gone();
  return row;
}

export async function deleteTemplate(
  access: TemplateAccess,
  repo: TemplateRepo,
  input: { readonly id: string; readonly teamId: string },
): Promise<{ id: string }> {
  await access.lockTeam(input.teamId);
  const row = await access.lockTemplate(input.id);
  if (row === undefined) throw gone();
  await repo.deleteWhere('Template', 'id', [row.id]);
  return { id: row.id };
}

/**
 * The output of a row. A project the caller can't see reads as none (`visibleProjects`), so an
 * id never reaches someone outside it even if the project changed after the template was saved.
 */
export function templateOutput(
  row: TemplateRow,
  visibleProjects: ReadonlySet<string>,
  /** The reader's labels for mentions; without one a mention reads as inaccessible. */
  mention?: MentionLabel,
) {
  const data = readTemplateData(row.data);
  return {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    note: row.note,
    creatorId: row.creatorId,
    data: {
      title: data.title,
      description: data.description === null ? '' : docToMarkdown(data.description, mention),
      statusId: data.statusId,
      priority: data.priority,
      assigneeId: data.assigneeId,
      labelIds: [...data.labelIds],
      estimate: data.estimate,
      projectId:
        data.projectId !== null && visibleProjects.has(data.projectId) ? data.projectId : null,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
