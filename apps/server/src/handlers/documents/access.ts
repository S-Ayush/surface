/** `core.ts`'s store in SQL, and the reads other handlers share. */
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { keyTeamLimit } from '@surface/domain';
import {
  documentContent,
  documents,
  documentSearchText,
  files,
  projects,
  projectTeams,
  resourceLinks,
  teams,
} from '../../db/schema/index.js';
import { withinKeyTeams } from '../../executor/document-scope.js';
import type { HandlerContext } from '../../executor/context.js';
import { visibleTo } from '../../executor/list.js';
import { claimInlineFiles, claimStore } from '../../files/claim.js';
import { deleteFiles } from '../../files/bytes.js';
import { userNames } from '../../mentions/lookups.js';
import { overwriteGuard } from '../overwrite-guard.js';
import { documentOutput, linkOutput, type DocumentEnv, type DocumentStore } from './core.js';

export function documentStore(ctx: Pick<HandlerContext, 'tx'>): DocumentStore {
  const { tx } = ctx;
  const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);
  return {
    async lockProject(id, mode) {
      const [row] = await tx
        .select({ deletedAt: projects.deletedAt })
        .from(projects)
        .where(eq(projects.id, id))
        .for(mode);
      return row;
    },
    async lockTeam(id, mode) {
      const rows = await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, id)).for(mode);
      return rows.length > 0;
    },
    async readDocument(id) {
      const [row] = await tx.select().from(documents).where(eq(documents.id, id));
      return row;
    },
    async lockDocument(id) {
      const [row] = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, id))
        .for('no key update');
      return row;
    },
    async content(documentId) {
      const [row] = await tx
        .select({ body: documentContent.body, version: documentContent.version })
        .from(documentContent)
        .where(eq(documentContent.documentId, documentId));
      return row;
    },
    async setSearchText(documentId, text) {
      await tx
        .insert(documentSearchText)
        .values({ documentId, bodyText: text })
        .onConflictDoUpdate({ target: documentSearchText.documentId, set: { bodyText: text } });
    },
    documentFileIds: async (documentId) =>
      ids(
        await tx
          .select({ id: files.id })
          .from(files)
          .where(eq(files.documentId, documentId))
          .orderBy(asc(files.id)),
      ),
    async readLink(id) {
      const [row] = await tx.select().from(resourceLinks).where(eq(resourceLinks.id, id));
      return row;
    },
    async lockLink(id) {
      const [row] = await tx
        .select()
        .from(resourceLinks)
        .where(eq(resourceLinks.id, id))
        .for('no key update');
      return row;
    },
    async countLinks({ teamId, projectId }) {
      const [row] = await tx
        .select({ total: count() })
        .from(resourceLinks)
        .where(
          projectId === null
            ? eq(resourceLinks.teamId, teamId ?? '')
            : eq(resourceLinks.projectId, projectId),
        );
      return row?.total ?? 0;
    },
    projectDocumentIds: async (projectId) =>
      ids(
        await tx
          .select({ id: documents.id })
          .from(documents)
          .where(eq(documents.projectId, projectId))
          .orderBy(asc(documents.id)),
      ),
    projectLinkIds: async (projectId) =>
      ids(
        await tx
          .select({ id: resourceLinks.id })
          .from(resourceLinks)
          .where(eq(resourceLinks.projectId, projectId))
          .orderBy(asc(resourceLinks.id)),
      ),
    projectTeamIds: async (projectId) =>
      (
        await tx
          .select({ teamId: projectTeams.teamId })
          .from(projectTeams)
          .where(eq(projectTeams.projectId, projectId))
      ).map((row) => row.teamId),
    projectFileIds: async (projectId) =>
      ids(
        await tx
          .select({ id: files.id })
          .from(files)
          .where(eq(files.projectId, projectId))
          .orderBy(asc(files.id)),
      ),
  };
}

export function documentEnv(ctx: HandlerContext): DocumentEnv {
  return {
    store: documentStore(ctx),
    repo: ctx.repo,
    claim: (body, documentId) =>
      claimInlineFiles(claimStore(ctx), body, { kind: 'document', id: documentId }, ctx.actor),
    async deleteFiles(fileIds) {
      await deleteFiles(ctx.files, fileIds);
    },
    emit: (event) => ctx.emit(event),
    now: () => ctx.now(),
    userNames: (ids) => userNames(ctx, ids),
    assertOverwrite: overwriteGuard(ctx),
    auditPurge: (documentId, teamIds) =>
      ctx.audit('document.purged', { documentId, teamIds }, 'document purged'),
  };
}

/** A document of a deleted project is hidden with it (SPEC-043 §4.3). */
export const inLiveProject: SQL = sql`NOT EXISTS (
  SELECT 1 FROM projects dp WHERE dp.id = ${documents.projectId} AND dp.deleted_at IS NOT NULL)`;

/** What of `documents` the actor may see, a limited key's narrowing included (§5.3). */
export function visibleDocuments(ctx: Pick<HandlerContext, 'actor'>): SQL | undefined {
  return and(
    visibleTo(ctx.actor, documents.syncGroups, null),
    ctx.actor.kind === 'system'
      ? undefined
      : withinKeyTeams(
          sql`${documents.teamId}`,
          sql`${documents.projectId}`,
          keyTeamLimit(ctx.actor),
        ),
  );
}

export interface DocumentSummary {
  readonly id: string;
  readonly title: string;
  readonly icon: string | null;
  readonly color: string;
  readonly teamId: string | null;
  readonly projectId: string | null;
}

/** The live documents among `ids` the actor can see, for favorites (PLAN-043 S6). */
export async function documentSummaries(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  ids: readonly string[],
): Promise<ReadonlyMap<string, DocumentSummary>> {
  if (ids.length === 0) return new Map();
  const rows = await ctx.tx
    .select({
      id: documents.id,
      title: documents.title,
      icon: documents.icon,
      color: documents.color,
      teamId: documents.teamId,
      projectId: documents.projectId,
    })
    .from(documents)
    .where(
      and(
        inArray(documents.id, [...ids]),
        isNull(documents.deletedAt),
        inLiveProject,
        visibleDocuments(ctx),
      ),
    );
  return new Map(rows.map((row) => [row.id, row]));
}

/** A project's live documents and its links, oldest first, for `project.get` (§6). */
export async function projectResources(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  projectId: string,
) {
  const documentRows = await ctx.tx
    .select()
    .from(documents)
    .where(
      and(eq(documents.projectId, projectId), isNull(documents.deletedAt), visibleDocuments(ctx)),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const linkRows = await ctx.tx
    .select()
    .from(resourceLinks)
    .where(
      and(
        eq(resourceLinks.projectId, projectId),
        visibleTo(ctx.actor, resourceLinks.syncGroups, null),
      ),
    )
    .orderBy(asc(resourceLinks.createdAt), asc(resourceLinks.id));
  return { documents: documentRows.map(documentOutput), links: linkRows.map(linkOutput) };
}
