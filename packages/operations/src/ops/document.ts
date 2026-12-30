/**
 * Document operations (SPEC-043 §6). Who may see a document's parent may do everything with it
 * (§5.3), so the permission is `any` and visibility is the reference's check; only a key limited
 * to some teams reads workspace documents without writing them.
 */
import {
  COLOR_HUES,
  DOC_MAX_BYTES,
  DOCUMENT_MESSAGES,
  DOCUMENT_UNTITLED,
  DocumentRef,
  documentTitleSchema,
  ProjectRef,
  TeamRef,
  type PermissionPredicates,
  type ResolvedRefs,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { OptimisticRefusal, type OptimisticStore, type StoreRow } from '../optimistic.js';
import { text } from './content-store.js';
import { connectionOf, listInput } from '../list.js';
import { Timestamp } from './shared.js';

const NewId = z
  .uuid({ version: 'v7', error: 'Use a UUIDv7 for id, or leave it out and the server makes one' })
  .optional();
const Icon = z.string().trim().min(1).max(64);
const Color = z.enum(COLOR_HUES);

/** Markdown or editor JSON. The handler converts, validates and measures the stored form. */
const Body = z
  .union([
    z
      .string()
      .max(DOC_MAX_BYTES.description, DOCUMENT_MESSAGES.tooLong)
      .meta({ description: 'Markdown' }),
    z.record(z.string(), z.unknown()).meta({
      description: 'Editor JSON: {"type": "doc", "content": [...]}',
    }),
  ])
  .meta({ description: 'The document body, at most 200 KB.' });

export const DocumentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  icon: z.string().nullable(),
  color: Color,
  teamId: z.uuid().nullable(),
  projectId: z.uuid().nullable(),
  pinnedAt: Timestamp.nullable(),
  creatorId: z.uuid(),
  updatedById: z.uuid(),
  deletedAt: Timestamp.nullable(),
  deletedById: z.uuid().nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

/** Where a listed document lives. Only parents the caller can see are named. */
export const DocumentParentSchema = z.object({
  type: z.enum(['workspace', 'team', 'project']),
  team: z.object({ id: z.uuid(), key: z.string(), name: z.string() }).optional(),
  project: z.object({ id: z.uuid(), name: z.string() }).optional(),
});

const One = z.object({ document: DocumentSchema });

/** A new row: a document of the workspace is written only by a key that reaches every team. */
const mayCreate = (p: PermissionPredicates, refs: ResolvedRefs) =>
  refs['team'] === undefined && refs['project'] === undefined
    ? p.allTeamsKey('change workspace documents')
    : p.any();

const mayWrite = (p: PermissionPredicates, refs: ResolvedRefs) => {
  const row = refs['document'];
  if (row === undefined || !('id' in row)) return false;
  return typeof row['teamId'] !== 'string' && typeof row['projectId'] !== 'string'
    ? p.allTeamsKey('change workspace documents')
    : p.any();
};

const contentParent = (input: { document: string }) => ({
  model: 'Document',
  id: input.document,
});

interface Held {
  readonly row: StoreRow;
  readonly id: string;
}

function held(store: Pick<OptimisticStore, 'get'>, ref: string): Held | undefined {
  const row = store.get('Document', ref);
  const id = text(row, 'id');
  return row === undefined || id === undefined ? undefined : { row, id };
}

const isDeleted = (row: StoreRow) => typeof row['deletedAt'] === 'string';

function assertLiveProject(store: OptimisticStore, projectId: unknown): void {
  if (typeof projectId !== 'string') return;
  if (typeof store.get('Project', projectId)?.['deletedAt'] === 'string') {
    throw new OptimisticRefusal(DOCUMENT_MESSAGES.projectDeleted);
  }
}

/** The signed-in user's stamp on a write, when the store knows who that is. */
function stamp(store: OptimisticStore) {
  const me = text(store.get('User', 'me'), 'id');
  return {
    updatedAt: store.now.toISOString(),
    ...(me === undefined ? {} : { updatedById: me }),
  };
}

export const documentList = defineOperation({
  name: 'document.list',
  kind: 'query',
  domain: 'document',
  summary: 'List documents',
  description:
    'Lists the documents you can see without their bodies, last edited first: of one team, one project or the workspace only, or all of them. deleted lists Recently deleted instead.',
  keywords: ['list documents', 'find docs', 'team documents', 'project documents', 'deleted docs'],
  input: z
    .object({
      team: TeamRef.optional(),
      project: ProjectRef.optional(),
      /** Only the documents that belong to no team and no project. */
      workspaceOnly: z.boolean().optional(),
      deleted: z.boolean().default(false),
      ...listInput,
    })
    .superRefine((input, ctx) => {
      const scopes = [input.team, input.project, input.workspaceOnly === true ? true : undefined];
      if (scopes.filter((scope) => scope !== undefined).length > 1) {
        ctx.addIssue({ code: 'custom', message: DOCUMENT_MESSAGES.oneScope });
      }
    }),
  output: connectionOf(DocumentSchema.extend({ parent: DocumentParentSchema })),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}, { team: 'ENG' }],
});

export const documentGet = defineOperation({
  name: 'document.get',
  kind: 'query',
  domain: 'document',
  summary: 'Read a document',
  description:
    'Returns one document by id or exact title, with its body as Markdown and editor JSON and the version to give document.updateBody. A deleted document is returned with deletedAt.',
  keywords: ['get document', 'read doc', 'open document', 'document body'],
  input: z.object({ document: DocumentRef }),
  output: z.object({
    document: DocumentSchema,
    body: z.object({ markdown: z.string(), json: z.record(z.string(), z.unknown()) }),
    version: z.int().min(1),
  }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ document: 'Onboarding notes' }],
});

export const documentCreate = defineOperation({
  name: 'document.create',
  kind: 'mutation',
  domain: 'document',
  summary: 'Write a new document',
  description:
    'Creates a document in a team, in a project, or in the workspace when neither is given, with an optional body in Markdown or editor JSON.',
  keywords: ['create document', 'new doc', 'write a document', 'add page'],
  input: z
    .object({
      id: NewId,
      title: documentTitleSchema.optional(),
      icon: Icon.nullable().optional(),
      color: Color.optional(),
      team: TeamRef.optional(),
      project: ProjectRef.optional(),
      body: Body.optional(),
    })
    .superRefine((input, ctx) => {
      if (input.team !== undefined && input.project !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['project'],
          message: DOCUMENT_MESSAGES.bothScopes,
        });
      }
    }),
  output: One,
  permission: mayCreate,
  destructive: false,
  examples: [{ id: '01930000-0000-7000-8000-000000004301', title: 'Onboarding notes' }],
  optimistic: (store, input) => {
    const me = text(store.get('User', 'me'), 'id');
    if (input.id === undefined || me === undefined) return;
    let teamId: string | null = null;
    let projectId: string | null = null;
    let groups: unknown = ['workspace'];
    if (input.team !== undefined) {
      const team = store.get('Team', input.team);
      teamId = text(team, 'id') ?? null;
      if (teamId === null) return;
      groups = team?.['private'] === true ? [`team:${teamId}`] : ['workspace'];
    } else if (input.project !== undefined) {
      const project = store.get('Project', input.project);
      projectId = text(project, 'id') ?? null;
      if (projectId === null) return;
      assertLiveProject(store, projectId);
      groups = project?.['groups'];
    }
    const at = store.now.toISOString();
    store.insert('Document', {
      id: input.id,
      title: input.title ?? '',
      icon: input.icon ?? null,
      color: input.color ?? 'gray',
      teamId,
      projectId,
      pinnedAt: null,
      creatorId: me,
      updatedById: me,
      deletedAt: null,
      deletedById: null,
      groups: Array.isArray(groups) ? groups : [],
      createdAt: at,
      updatedAt: at,
    });
  },
});

export const documentUpdate = defineOperation({
  name: 'document.update',
  kind: 'mutation',
  domain: 'document',
  summary: 'Rename a document, change its icon or pin it',
  description:
    'Changes any of title, icon (null clears it), color and pinned. Only a team’s documents can be pinned to its home page.',
  keywords: ['rename document', 'document icon', 'pin document', 'unpin document'],
  input: z.object({
    document: DocumentRef,
    title: documentTitleSchema.optional(),
    icon: Icon.nullable().optional(),
    color: Color.optional(),
    pinned: z.boolean().optional(),
  }),
  output: One,
  permission: mayWrite,
  destructive: false,
  examples: [{ document: 'Onboarding notes', icon: 'book' }],
  contentParent,
  optimistic: (store, input) => {
    const found = held(store, input.document);
    if (found === undefined) return;
    const { row, id } = found;
    if (isDeleted(row)) throw new OptimisticRefusal(DOCUMENT_MESSAGES.deleted);
    assertLiveProject(store, row['projectId']);
    if (input.pinned !== undefined && typeof row['teamId'] !== 'string') {
      throw new OptimisticRefusal(DOCUMENT_MESSAGES.pinNeedsTeam);
    }
    const patch: Record<string, unknown> = {};
    if (input.title !== undefined && input.title !== row['title']) patch['title'] = input.title;
    if (input.icon !== undefined && input.icon !== row['icon']) patch['icon'] = input.icon;
    if (input.color !== undefined && input.color !== row['color']) patch['color'] = input.color;
    if (input.pinned !== undefined && input.pinned !== (typeof row['pinnedAt'] === 'string')) {
      patch['pinnedAt'] = input.pinned ? store.now.toISOString() : null;
    }
    if (Object.keys(patch).length > 0) store.patch('Document', id, { ...patch, ...stamp(store) });
  },
  inverse: (input, read) => {
    const found = held(read, input.document);
    if (found === undefined) return null;
    const { row, id } = found;
    const before: Record<string, unknown> = {};
    for (const key of ['title', 'icon', 'color'] as const) {
      if (input[key] !== undefined && input[key] !== row[key]) before[key] = row[key];
    }
    if (input.pinned !== undefined && input.pinned !== (typeof row['pinnedAt'] === 'string')) {
      before['pinned'] = !input.pinned;
    }
    return Object.keys(before).length === 0
      ? null
      : [{ op: 'document.update', input: { document: id, ...before } }];
  },
});

export const documentUpdateBody = defineOperation({
  name: 'document.updateBody',
  kind: 'mutation',
  domain: 'document',
  summary: 'Save a document’s body',
  description:
    'Replaces the body with Markdown or editor JSON, at most 200 KB. baseVersion is the version from document.get that you edited; a newer one on the server is a CONFLICT.',
  keywords: ['edit document', 'save document', 'write document body'],
  input: z.object({ document: DocumentRef, baseVersion: z.int().min(1), body: Body }),
  output: z.object({ document: DocumentSchema, version: z.int().min(1) }),
  permission: mayWrite,
  destructive: false,
  examples: [{ document: 'Onboarding notes', baseVersion: 1, body: '## Welcome' }],
  contentParent,
});

export const documentDelete = defineOperation({
  name: 'document.delete',
  kind: 'mutation',
  domain: 'document',
  summary: 'Delete a document',
  description: `Moves a document to Recently deleted, where it can be restored for 30 days; after that it is deleted for good. Deleting a deleted document changes nothing. A document without a title is listed as ${DOCUMENT_UNTITLED}.`,
  keywords: ['delete document', 'remove doc', 'trash document'],
  input: z.object({ document: DocumentRef }),
  output: One,
  permission: mayWrite,
  destructive: true,
  examples: [{ document: 'Onboarding notes' }],
  contentParent,
  optimistic: (store, input) => {
    const found = held(store, input.document);
    if (found === undefined || isDeleted(found.row)) return;
    const me = text(store.get('User', 'me'), 'id');
    store.patch('Document', found.id, {
      deletedAt: store.now.toISOString(),
      ...(me === undefined ? {} : { deletedById: me }),
      ...stamp(store),
    });
  },
  inverse: (input, read) => {
    const found = held(read, input.document);
    return found === undefined || isDeleted(found.row)
      ? null
      : [{ op: 'document.restore', input: { document: found.id } }];
  },
});

export const documentRestore = defineOperation({
  name: 'document.restore',
  kind: 'mutation',
  domain: 'document',
  summary: 'Restore a deleted document',
  description:
    'Brings a document back from Recently deleted. Restoring a document that is not deleted changes nothing.',
  keywords: ['restore document', 'undelete doc', 'recover document'],
  input: z.object({ document: DocumentRef }),
  output: One,
  permission: mayWrite,
  destructive: false,
  // Runs after document.delete on the same seed; by title it would no longer be found.
  examples: [{ document: '01930000-0000-7000-8000-000000004301' }],
  contentParent,
  optimistic: (store, input) => {
    const found = held(store, input.document);
    if (found === undefined || !isDeleted(found.row)) return;
    assertLiveProject(store, found.row['projectId']);
    store.patch('Document', found.id, { deletedAt: null, deletedById: null, ...stamp(store) });
  },
  inverse: (input, read) => {
    const found = held(read, input.document);
    return found === undefined || !isDeleted(found.row)
      ? null
      : [{ op: 'document.delete', input: { document: found.id } }];
  },
});

export const documentExpire = defineOperation({
  name: 'document.expire',
  kind: 'mutation',
  domain: 'document',
  summary: 'Purge a document that is due (the trash-purge job)',
  description:
    'Deletes a document for good 30 days after it was deleted, with its body, files and favorites. Only the trash-purge job calls it. outcome is none when the document is not due.',
  keywords: ['purge document', 'delete a document for good'],
  input: z.object({ document: DocumentRef }),
  output: z.object({ outcome: z.enum(['purged', 'none']) }),
  systemOnly: true,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ document: '01930000-0000-7000-8000-000000004301' }],
});
