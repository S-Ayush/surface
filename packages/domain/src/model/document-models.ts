/**
 * The document models (SPEC-043 §4.1). `Document` and `ResourceLink` are eager; `DocumentContent`
 * is a content model whose parent is the Document. Their sync groups follow where they live
 * (§5.1): the workspace, a team, or a project's lead team.
 */
import { COLOR_HUES } from '../workspace.js';
import { defineModel, ref } from './define-model.js';
import { array, enumOf, int, json, str, timestamp, uuid } from './fields.js';

const audit = { createdAt: timestamp(), updatedAt: timestamp() };

export const Document = defineModel('Document', {
  load: 'eager',
  fields: {
    /** 0 to 255 characters; empty shows as "Untitled". */
    title: str(),
    /** As `CustomView.icon`. */
    icon: str().nullable(),
    color: enumOf(COLOR_HUES),
    /** At most one of `teamId` and `projectId` (INV-22); neither means the workspace. */
    teamId: uuid().nullable(),
    projectId: uuid().nullable(),
    /** Set only on a team document. */
    pinnedAt: timestamp().nullable(),
    creatorId: uuid(),
    updatedById: uuid(),
    deletedAt: timestamp().nullable(),
    deletedById: uuid().nullable(),
    groups: array(str()),
    ...audit,
  },
  refs: {
    team: ref('Team', 'teamId'),
    project: ref('Project', 'projectId'),
    creator: ref('User', 'creatorId'),
    updatedBy: ref('User', 'updatedById'),
    deletedBy: ref('User', 'deletedById'),
  },
  indexes: ['teamId', 'projectId'],
});

/** A document's body: one row per document, `id` = the document's id. */
export const DocumentContent = defineModel('DocumentContent', {
  load: 'content',
  parent: { model: 'Document', field: 'documentId' },
  fields: {
    documentId: uuid(),
    /** Editor JSON (SPEC-013); `EMPTY_DOC` when empty, never null. */
    body: json(),
    /** 1 at creation, +1 per save: `document.updateBody`'s `baseVersion`. */
    version: int(),
    ...audit,
  },
  refs: { document: ref('Document', 'documentId') },
  indexes: ['documentId'],
});

/** A link on a project or a team (§4.1): exactly one of `teamId` and `projectId`. */
export const ResourceLink = defineModel('ResourceLink', {
  load: 'eager',
  fields: {
    teamId: uuid().nullable(),
    projectId: uuid().nullable(),
    url: str(),
    title: str(),
    creatorId: uuid(),
    groups: array(str()),
    ...audit,
  },
  refs: {
    team: ref('Team', 'teamId'),
    project: ref('Project', 'projectId'),
    creator: ref('User', 'creatorId'),
  },
  indexes: ['teamId', 'projectId'],
});
