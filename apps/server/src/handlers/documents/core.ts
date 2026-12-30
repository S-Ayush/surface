/**
 * The rules of the document and resource-link writes (SPEC-043 §4, §6), over a small store so
 * they can be tested without a database; `access.ts` implements it in SQL.
 *
 * Lock order (§4.3): project or team row, then the Document row, then its content and files.
 * `project.delete` takes the project row `FOR NO KEY UPDATE`, so a write under `FOR SHARE` never
 * lands in a project that is being deleted (E-7). Adding a link takes its parent `FOR NO KEY
 * UPDATE` too, so two calls can't both be the hundredth link.
 */
import {
  DOC_MAX_BYTES,
  DOCUMENT_MESSAGES,
  docJsonBytes,
  EMPTY_DOC,
  retitledLink,
  RESOURCE_LINK_LIMIT,
  RESOURCE_LINK_MESSAGES,
  RETENTION_HOURS,
  resourceLinkTitle,
  parseAttachmentUrl,
  type ColorHue,
  type DocNodeJSON,
} from '@surface/domain';
import { markdownToDoc, validateDoc } from '@surface/editor/schema';
import type { DomainEvent } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { mentionFacts, type UserNames } from '../../mentions/text.js';
import type { OverwriteGuard } from '../overwrite-guard.js';
import type { Repo } from '../../sync/repo.js';
import type { ModelRow } from '../../sync/models.js';

export type DocumentRow = ModelRow<'Document'>;
export type ResourceLinkRow = ModelRow<'ResourceLink'>;

/** Where a row lives: at most one is set (INV-22). */
export interface Parent {
  readonly teamId: string | null;
  readonly projectId: string | null;
}

export type ParentLock = 'share' | 'no key update';

export interface DocumentStore {
  lockProject(id: string, mode: ParentLock): Promise<{ deletedAt: Date | null } | undefined>;
  /** False when the team is gone. */
  lockTeam(id: string, mode: ParentLock): Promise<boolean>;
  readDocument(id: string): Promise<DocumentRow | undefined>;
  /** `FOR NO KEY UPDATE`. */
  lockDocument(id: string): Promise<DocumentRow | undefined>;
  content(documentId: string): Promise<{ body: unknown; version: number } | undefined>;
  /** `document_search_text`, which is not synced. */
  setSearchText(documentId: string, text: string): Promise<void>;
  documentFileIds(documentId: string): Promise<readonly string[]>;
  readLink(id: string): Promise<ResourceLinkRow | undefined>;
  lockLink(id: string): Promise<ResourceLinkRow | undefined>;
  countLinks(parent: Parent): Promise<number>;
  /** Every document of the project, deleted ones included, in id order. */
  projectDocumentIds(projectId: string): Promise<readonly string[]>;
  projectLinkIds(projectId: string): Promise<readonly string[]>;
  /** The overview's files (SPEC-043 §4.2). */
  projectFileIds(projectId: string): Promise<readonly string[]>;
  /** The teams taking part in the project, its lead team among them. */
  projectTeamIds(projectId: string): Promise<readonly string[]>;
}

export interface DocumentEnv extends UserNames {
  readonly store: DocumentStore;
  readonly repo: Pick<Repo, 'insert' | 'update' | 'deleteWhere'>;
  /** `claimInlineFiles` for the document: the body to store (SPEC-014 §4.3). */
  claim(body: DocNodeJSON, documentId: string): Promise<DocNodeJSON>;
  /** The byte protocol's delete (SPEC-014 §4.5). */
  deleteFiles(ids: readonly string[]): Promise<void>;
  emit(event: DomainEvent): void;
  now(): Date;
  /** SPEC-041 §4.5: an outdated app must not write over what it couldn't show. */
  assertOverwrite: OverwriteGuard;
  /** The `document.purged` audit line; its teams decide who may see it (SPEC-071 §5). */
  auditPurge(documentId: string, teamIds: readonly string[]): void;
}

function invalid(field: string, message: string): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, { issues: [{ path: [field], message }] });
}
function conflict(field: string, message: string): SurfaceError {
  return new SurfaceError('CONFLICT', message, { issues: [{ path: [field], message }] });
}

/** The input body as a valid stored document: Markdown converted, then validated and measured. */
export function bodyDoc(input: string | object): DocNodeJSON {
  const result = validateDoc(typeof input === 'string' ? markdownToDoc(input) : input);
  if (!result.ok) {
    const [first] = result.problems;
    throw new SurfaceError('INVALID_INPUT', first?.message ?? 'Body is not a document.', {
      issues: result.problems.map((p) => ({ path: ['body', ...p.path], message: p.message })),
    });
  }
  if (docJsonBytes(result.doc) > DOC_MAX_BYTES.description) {
    throw invalid('body', DOCUMENT_MESSAGES.tooLong);
  }
  return result.doc;
}

const emit = (env: DocumentEnv, type: string, id: string, data?: Record<string, unknown>) =>
  env.emit({
    type,
    subject: { type: type.startsWith('resource_link') ? 'resource_link' : 'document', id },
    ...(data === undefined ? {} : { data }),
  });

/** Locks the row's project or team, first in the lock order; a workspace row has neither. */
async function lockParent(
  env: DocumentEnv,
  parent: Parent,
  field: string,
  options: { readonly mode?: ParentLock; readonly allowDeletedProject?: boolean } = {},
): Promise<void> {
  const mode = options.mode ?? 'share';
  if (parent.projectId !== null) {
    const project = await env.store.lockProject(parent.projectId, mode);
    if (project === undefined) throw conflict(field, 'This project was deleted for good.');
    if (project.deletedAt !== null && !options.allowDeletedProject) {
      throw conflict(field, DOCUMENT_MESSAGES.projectDeleted);
    }
  } else if (parent.teamId !== null && !(await env.store.lockTeam(parent.teamId, mode))) {
    throw conflict(field, 'That team was deleted. Choose another team.');
  }
}

/** The document locked after its parent. Its parent never changes (§4.1). */
async function lockForWrite(
  env: DocumentEnv,
  id: string,
  options: { readonly allowDeletedProject?: boolean } = {},
): Promise<DocumentRow> {
  const seen = await env.store.readDocument(id);
  if (seen === undefined) throw conflict('document', DOCUMENT_MESSAGES.purged);
  await lockParent(env, seen, 'document', options);
  const row = await env.store.lockDocument(id);
  if (row === undefined) throw conflict('document', DOCUMENT_MESSAGES.purged);
  return row;
}

export interface NewDocument extends Parent {
  readonly id: string;
  readonly title: string;
  readonly icon: string | null;
  readonly color: ColorHue;
  readonly creatorId: string;
  readonly body?: DocNodeJSON | undefined;
}

export async function createDocument(env: DocumentEnv, input: NewDocument): Promise<DocumentRow> {
  const field = input.teamId === null ? 'project' : 'team';
  await lockParent(env, input, field);
  const row = await env.repo.insert('Document', {
    id: input.id,
    title: input.title,
    icon: input.icon,
    color: input.color,
    teamId: input.teamId,
    projectId: input.projectId,
    pinnedAt: null,
    creatorId: input.creatorId,
    updatedById: input.creatorId,
    deletedAt: null,
    deletedById: null,
  });
  // The row first: a claimed file names it (`files.document_id`).
  const body = input.body === undefined ? EMPTY_DOC : await env.claim(input.body, row.id);
  await env.repo.insert('DocumentContent', {
    id: row.id,
    documentId: row.id,
    body,
    version: 1,
  });
  await env.store.setSearchText(row.id, (await mentionFacts(env, body)).searchText);
  emit(env, 'document.created', row.id);
  return row;
}

export interface DocumentPatch {
  readonly title?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly color?: ColorHue | undefined;
  readonly pinned?: boolean | undefined;
}

export async function updateDocument(
  env: DocumentEnv,
  id: string,
  input: DocumentPatch,
  userId: string,
): Promise<DocumentRow> {
  const row = await lockForWrite(env, id);
  if (row.deletedAt !== null) throw conflict('document', DOCUMENT_MESSAGES.deleted);
  if (input.pinned !== undefined && row.teamId === null) {
    throw invalid('pinned', DOCUMENT_MESSAGES.pinNeedsTeam);
  }
  const patch = {
    ...(input.title === undefined || input.title === row.title ? {} : { title: input.title }),
    ...(input.icon === undefined || input.icon === row.icon ? {} : { icon: input.icon }),
    ...(input.color === undefined || input.color === row.color ? {} : { color: input.color }),
    ...(input.pinned === undefined || input.pinned === (row.pinnedAt !== null)
      ? {}
      : { pinnedAt: input.pinned ? env.now() : null }),
  };
  if (Object.keys(patch).length === 0) return row;
  const updated = await env.repo.update('Document', id, { ...patch, updatedById: userId });
  emit(env, 'document.updated', id);
  return updated;
}

export async function updateDocumentBody(
  env: DocumentEnv,
  id: string,
  baseVersion: number,
  input: DocNodeJSON,
  userId: string,
): Promise<{ document: DocumentRow; version: number }> {
  const row = await lockForWrite(env, id);
  if (row.deletedAt !== null) throw conflict('document', DOCUMENT_MESSAGES.deleted);
  const content = await env.store.content(id);
  // Before the version check: a reload is what helps, and the message says so (SPEC-041 §4.5).
  env.assertOverwrite(content?.body);
  if (content?.version !== baseVersion) {
    throw conflict('baseVersion', DOCUMENT_MESSAGES.stale);
  }
  const body = await env.claim(input, id);
  const version = baseVersion + 1;
  await env.repo.update('DocumentContent', id, { body, version });
  await env.store.setSearchText(id, (await mentionFacts(env, body)).searchText);
  // Every save writes the Document row too, so lists say who edited it and when (§4.1).
  const document = await env.repo.update('Document', id, { updatedById: userId });
  emit(env, 'document.updated', id, { body: true, version });
  return { document, version };
}

/** Deleting is allowed in a deleted project: only writing new things there is not (§4.3). */
export async function deleteDocument(
  env: DocumentEnv,
  id: string,
  userId: string | null,
): Promise<DocumentRow> {
  const row = await lockForWrite(env, id, { allowDeletedProject: true });
  if (row.deletedAt !== null) return row;
  const updated = await env.repo.update('Document', id, {
    deletedAt: env.now(),
    deletedById: userId,
    ...(userId === null ? {} : { updatedById: userId }),
  });
  emit(env, 'document.deleted', id);
  return updated;
}

export async function restoreDocument(
  env: DocumentEnv,
  id: string,
  userId: string,
): Promise<DocumentRow> {
  const row = await lockForWrite(env, id);
  if (row.deletedAt === null) return row;
  const updated = await env.repo.update('Document', id, {
    deletedAt: null,
    deletedById: null,
    updatedById: userId,
  });
  emit(env, 'document.restored', id);
  return updated;
}

/**
 * Deletes a document for good, in the order of §4.3: its notifications and favorites, its search text (the foreign
 * key cascades), its files, its content, then the row. Synced deletes are logged.
 */
export async function purgeDocument(env: DocumentEnv, id: string): Promise<void> {
  const row = await env.store.readDocument(id);
  // Read before the rows go.
  const teamIds =
    row?.teamId != null
      ? [row.teamId]
      : row?.projectId != null
        ? await env.store.projectTeamIds(row.projectId)
        : [];
  // A project's purge takes documents that were never deleted on their own, so their
  // notifications may still be there (SPEC-043 §6.1).
  await env.repo.deleteWhere('Notification', 'documentId', [id]);
  await env.repo.deleteWhere('Favorite', 'documentId', [id]);
  const files = await env.store.documentFileIds(id);
  if (files.length > 0) await env.deleteFiles(files);
  await env.repo.deleteWhere('DocumentContent', 'documentId', [id]);
  await env.repo.deleteWhere('Document', 'id', [id]);
  emit(env, 'document.purged', id);
  env.auditPurge(id, teamIds);
}

/** `document.expire`: due is decided again under the lock. */
export async function expireDocument(env: DocumentEnv, id: string): Promise<'purged' | 'none'> {
  const row = await lockForWrite(env, id, { allowDeletedProject: true });
  if (row.deletedAt === null) return 'none';
  if (row.deletedAt.getTime() + RETENTION_HOURS * 3_600_000 > env.now().getTime()) return 'none';
  await purgeDocument(env, id);
  return 'purged';
}

/**
 * The document half of a project's purge (§4.3), before the project's own rows: its documents,
 * deleted or not, its links, and the files of its overview. The caller holds the project row.
 */
export async function purgeProjectDocuments(env: DocumentEnv, projectId: string): Promise<void> {
  for (const id of await env.store.projectDocumentIds(projectId)) {
    await env.store.lockDocument(id);
    await purgeDocument(env, id);
  }
  await env.repo.deleteWhere('ResourceLink', 'projectId', [projectId]);
  const files = await env.store.projectFileIds(projectId);
  if (files.length > 0) await env.deleteFiles(files);
}

/**
 * Logs every document, body and link of a project again, so their sync groups are recomputed from
 * its new lead team (§5.1). `project.addTeam` calls it when a private project becomes public.
 * Nobody edited them, so `updatedAt` stays.
 */
export async function rewriteProjectDocuments(env: DocumentEnv, projectId: string): Promise<void> {
  for (const id of await env.store.projectDocumentIds(projectId)) {
    await env.repo.update('Document', id, {}, { touchUpdatedAt: false });
    await env.repo.update('DocumentContent', id, {}, { touchUpdatedAt: false });
  }
  for (const id of await env.store.projectLinkIds(projectId)) {
    await env.repo.update('ResourceLink', id, {}, { touchUpdatedAt: false });
  }
}

const address = (url: string): string => {
  const parsed = parseAttachmentUrl(url);
  if (!parsed.ok) throw invalid('url', parsed.problem);
  return parsed.url;
};

export interface NewLink extends Parent {
  readonly id: string;
  readonly url: string;
  readonly title?: string | undefined;
  readonly creatorId: string;
}

export async function createLink(env: DocumentEnv, input: NewLink): Promise<ResourceLinkRow> {
  const field = input.teamId === null ? 'project' : 'team';
  await lockParent(env, input, field, { mode: 'no key update' });
  if ((await env.store.countLinks(input)) >= RESOURCE_LINK_LIMIT) {
    throw invalid(field, RESOURCE_LINK_MESSAGES.limit);
  }
  const url = address(input.url);
  const row = await env.repo.insert('ResourceLink', {
    id: input.id,
    teamId: input.teamId,
    projectId: input.projectId,
    url,
    title: resourceLinkTitle(input.title, url),
    creatorId: input.creatorId,
  });
  emit(env, 'resource_link.created', row.id);
  return row;
}

async function lockLinkForWrite(env: DocumentEnv, id: string): Promise<ResourceLinkRow> {
  const seen = await env.store.readLink(id);
  if (seen === undefined) throw conflict('link', RESOURCE_LINK_MESSAGES.gone);
  await lockParent(env, seen, 'link');
  const row = await env.store.lockLink(id);
  if (row === undefined) throw conflict('link', RESOURCE_LINK_MESSAGES.gone);
  return row;
}

export async function updateLink(
  env: DocumentEnv,
  id: string,
  input: { readonly url?: string | undefined; readonly title?: string | undefined },
): Promise<ResourceLinkRow> {
  const row = await lockLinkForWrite(env, id);
  const url = input.url === undefined ? row.url : address(input.url);
  const title = retitledLink(row, url, input.title);
  if (url === row.url && title === row.title) return row;
  return env.repo.update('ResourceLink', id, { url, title });
}

export async function deleteLink(env: DocumentEnv, id: string): Promise<ResourceLinkRow> {
  const row = await lockLinkForWrite(env, id);
  await env.repo.deleteWhere('ResourceLink', 'id', [id]);
  emit(env, 'resource_link.deleted', id);
  return row;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

export function documentOutput(row: DocumentRow) {
  return {
    id: row.id,
    title: row.title,
    icon: row.icon,
    color: row.color,
    teamId: row.teamId,
    projectId: row.projectId,
    pinnedAt: iso(row.pinnedAt),
    creatorId: row.creatorId,
    updatedById: row.updatedById,
    deletedAt: iso(row.deletedAt),
    deletedById: row.deletedById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function linkOutput(row: ResourceLinkRow) {
  return {
    id: row.id,
    teamId: row.teamId,
    projectId: row.projectId,
    url: row.url,
    title: row.title,
    creatorId: row.creatorId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
