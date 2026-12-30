/** The document and resource-link handlers (SPEC-043 §6). */
import { DOCUMENT_MESSAGES, EMPTY_DOC, RETENTION_HOURS, type DocNodeJSON } from '@surface/domain';
import { docToMarkdown } from '@surface/editor/schema';
import * as ops from '@surface/operations';
import { and, inArray, isNotNull, isNull, eq, sql, type SQL } from 'drizzle-orm';
import { documents, projects, teams } from '../../db/schema/index.js';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler, type HandlerContext } from '../../executor/context.js';
import { SurfaceError } from '../../executor/errors.js';
import { defineFilterModel } from '../../executor/filter-sql.js';
import { defineListModel, visibleTo } from '../../executor/list.js';
import { linkMentions } from '../../mentions/link.js';
import { linkLookup, mentionLabels } from '../../mentions/lookups.js';
import { creatorOf, optionalId } from '../issues/shared.js';
import { resolved } from '../teams/shared.js';
import { documentEnv, inLiveProject, visibleDocuments } from './access.js';
import {
  bodyDoc,
  createDocument,
  createLink,
  deleteDocument,
  deleteLink,
  documentOutput,
  expireDocument,
  linkOutput,
  restoreDocument,
  updateDocument,
  updateDocumentBody,
  updateLink,
  type DocumentRow,
} from './core.js';

const documentIdOf = (ctx: HandlerContext) => resolved(ctx.refs['document'], 'document').id;
const linkIdOf = (ctx: HandlerContext) => resolved(ctx.refs['link'], 'link').id;

function isDoc(value: unknown): value is DocNodeJSON {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'doc';
}

/**
 * `bodyDoc`, and for Markdown the plain `@handle` and `ENG-42` made mentions (SPEC-041 §4.3), with
 * the size checked again on what will be stored.
 */
async function bodyInput(ctx: HandlerContext, input: string | object): Promise<DocNodeJSON> {
  const doc = bodyDoc(input);
  if (typeof input !== 'string') return doc;
  const linked = await linkMentions(doc, linkLookup(ctx));
  return linked === doc ? doc : bodyDoc(linked);
}

/** The workspace, team or project each listed document lives in, as the actor may see it. */
async function withParents(ctx: HandlerContext, rows: readonly DocumentRow[]) {
  const teamIds = rows.flatMap((row) => (row.teamId === null ? [] : [row.teamId]));
  const projectIds = rows.flatMap((row) => (row.projectId === null ? [] : [row.projectId]));
  const teamRows =
    teamIds.length === 0
      ? []
      : await ctx.tx
          .select({ id: teams.id, key: teams.key, name: teams.name })
          .from(teams)
          .where(and(inArray(teams.id, teamIds), visibleTo(ctx.actor, teams.syncGroups, teams.id)));
  const projectRows =
    projectIds.length === 0
      ? []
      : await ctx.tx
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(
            and(inArray(projects.id, projectIds), visibleTo(ctx.actor, projects.syncGroups, null)),
          );
  const teamById = new Map(teamRows.map((row) => [row.id, row]));
  const projectById = new Map(projectRows.map((row) => [row.id, row]));
  return rows.map((row) => {
    const team = row.teamId === null ? undefined : teamById.get(row.teamId);
    const project = row.projectId === null ? undefined : projectById.get(row.projectId);
    const type: 'workspace' | 'team' | 'project' =
      row.projectId !== null ? 'project' : row.teamId !== null ? 'team' : 'workspace';
    return {
      ...documentOutput(row),
      parent: { type, ...(team ? { team } : {}), ...(project ? { project } : {}) },
    };
  });
}

const list = handler(ops.documentList, async (ctx, input) => {
  const teamId = optionalId(ctx, 'team');
  const projectId = optionalId(ctx, 'project');
  const scope = (now: Date): SQL => {
    const where = and(
      input.deleted
        ? // Recently deleted, until the purge is due.
          and(
            isNotNull(documents.deletedAt),
            sql`${documents.deletedAt} > ${now.toISOString()}::timestamptz - make_interval(hours => ${RETENTION_HOURS})`,
          )
        : isNull(documents.deletedAt),
      inLiveProject,
      visibleDocuments(ctx),
      teamId === undefined ? undefined : eq(documents.teamId, teamId),
      projectId === undefined ? undefined : eq(documents.projectId, projectId),
      input.workspaceOnly ? and(isNull(documents.teamId), isNull(documents.projectId)) : undefined,
    );
    return where ?? sql`TRUE`;
  };
  const model = defineListModel({
    table: documents,
    filter: defineFilterModel({ fields: {}, columns: () => ({}) }),
    order: { updatedAt: 'instant', createdAt: 'instant', title: 'text' },
    defaultOrder: { field: 'updatedAt', direction: 'desc' },
    teamColumn: null,
    scope,
  });
  const page = await ctx.query.list(model, input);
  return { ...page, nodes: await withParents(ctx, page.nodes) };
});

const get = handler(ops.documentGet, async (ctx) => {
  const env = documentEnv(ctx);
  const row = await env.store.readDocument(documentIdOf(ctx));
  if (row === undefined) throw new SurfaceError('CONFLICT', DOCUMENT_MESSAGES.purged);
  if (row.projectId !== null) {
    const [project] = await ctx.tx
      .select({ deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, row.projectId));
    // Hidden with its project, as `project.get` refuses a deleted one (§4.3).
    if (project?.deletedAt !== null) {
      throw new SurfaceError('CONFLICT', DOCUMENT_MESSAGES.projectDeleted);
    }
  }
  const content = await env.store.content(row.id);
  const body = content !== undefined && isDoc(content.body) ? content.body : EMPTY_DOC;
  return {
    document: documentOutput(row),
    body: {
      markdown: docToMarkdown(body, await mentionLabels(ctx, [body])),
      json: { ...body },
    },
    version: content?.version ?? 1,
  };
});

const create = handler(ops.documentCreate, async (ctx, input) => {
  const body = input.body === undefined ? undefined : await bodyInput(ctx, input.body);
  const row = await createDocument(documentEnv(ctx), {
    id: input.id ?? uuidv7(),
    title: input.title ?? '',
    icon: input.icon ?? null,
    color: input.color ?? 'gray',
    teamId: optionalId(ctx, 'team') ?? null,
    projectId: optionalId(ctx, 'project') ?? null,
    creatorId: creatorOf(ctx),
    body,
  });
  return { document: documentOutput(row) };
});

const update = handler(ops.documentUpdate, async (ctx, input) => {
  const row = await updateDocument(documentEnv(ctx), documentIdOf(ctx), input, creatorOf(ctx));
  return { document: documentOutput(row) };
});

const updateBody = handler(ops.documentUpdateBody, async (ctx, input) => {
  const body = await bodyInput(ctx, input.body);
  const { document, version } = await updateDocumentBody(
    documentEnv(ctx),
    documentIdOf(ctx),
    input.baseVersion,
    body,
    creatorOf(ctx),
  );
  return { document: documentOutput(document), version };
});

const remove = handler(ops.documentDelete, async (ctx) => {
  const row = await deleteDocument(documentEnv(ctx), documentIdOf(ctx), ctx.actor.userId ?? null);
  return { document: documentOutput(row) };
});

const restore = handler(ops.documentRestore, async (ctx) => {
  const row = await restoreDocument(documentEnv(ctx), documentIdOf(ctx), creatorOf(ctx));
  return { document: documentOutput(row) };
});

const expire = handler(ops.documentExpire, async (ctx) => ({
  outcome: await expireDocument(documentEnv(ctx), documentIdOf(ctx)),
}));

const linkCreate = handler(ops.resourceLinkCreate, async (ctx, input) => {
  const row = await createLink(documentEnv(ctx), {
    id: input.id ?? uuidv7(),
    teamId: ctx.refs['team'] === undefined ? null : resolved(ctx.refs['team'], 'team').id,
    projectId:
      ctx.refs['project'] === undefined ? null : resolved(ctx.refs['project'], 'project').id,
    url: input.url,
    title: input.title,
    creatorId: creatorOf(ctx),
  });
  return { link: linkOutput(row) };
});

const linkUpdate = handler(ops.resourceLinkUpdate, async (ctx, input) => ({
  link: linkOutput(await updateLink(documentEnv(ctx), linkIdOf(ctx), input)),
}));

const linkDelete = handler(ops.resourceLinkDelete, async (ctx) => ({
  link: linkOutput(await deleteLink(documentEnv(ctx), linkIdOf(ctx))),
}));

export const DOCUMENT_HANDLERS = [
  create,
  get,
  list,
  update,
  updateBody,
  remove,
  restore,
  expire,
  linkCreate,
  linkUpdate,
  linkDelete,
] as const;
