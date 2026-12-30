/**
 * Document and resource-link rules (SPEC-043 §4), shared by the client's optimistic code and the
 * server's handlers, so both decide the same things.
 */
import { z } from 'zod';
import { ATTACHMENT_TITLE_MAX_LENGTH, defaultLinkTitle } from './attachment.js';
import { normalizeTitle } from './issue.js';
import { teamGroup, WORKSPACE_GROUP } from './permissions.js';
import { projectSyncGroups } from './project.js';

/** In code points, after trimming; empty shows as "Untitled". */
export const DOCUMENT_TITLE_MAX_LENGTH = 255;
export const DOCUMENT_UNTITLED = 'Untitled';
/** At most this many links per project or team (§4.1). */
export const RESOURCE_LINK_LIMIT = 100;

export const DOCUMENT_MESSAGES = {
  titleTooLong: `Document titles must be ${DOCUMENT_TITLE_MAX_LENGTH} characters or fewer.`,
  tooLong: 'This document is over 200 KB. Split it into two documents.',
  bothScopes: 'A document belongs to a team or a project, not both.',
  oneScope: 'Name at most one of team, project and workspaceOnly.',
  pinNeedsTeam: "Only a team's documents can be pinned.",
  stale: 'Someone else changed this document. Reload it and try again.',
  deleted: 'This document is deleted. Restore it to edit it.',
  projectDeleted: 'This project is deleted. Restore it first.',
  purged: 'This document was deleted for good.',
} as const;

export const RESOURCE_LINK_MESSAGES = {
  limit: `A project or team can have ${RESOURCE_LINK_LIMIT} links.`,
  oneParent: 'A link belongs to a team or a project. Name exactly one.',
  titleTooLong: `Link titles must be ${ATTACHMENT_TITLE_MAX_LENGTH} characters or fewer.`,
  gone: 'That link was removed.',
} as const;

export const documentTitleSchema = z
  .string()
  .transform(normalizeTitle)
  .refine((title) => [...title].length <= DOCUMENT_TITLE_MAX_LENGTH, {
    message: DOCUMENT_MESSAGES.titleTooLong,
  });

/** Empty means none: the address without its scheme is used. */
export const resourceLinkTitleSchema = z
  .string()
  .transform(normalizeTitle)
  .refine((title) => [...title].length <= ATTACHMENT_TITLE_MAX_LENGTH, {
    message: RESOURCE_LINK_MESSAGES.titleTooLong,
  });

/** The stored title of a link: the one typed, or the address without `https://`. */
export function resourceLinkTitle(typed: string | undefined, url: string): string {
  const title = typed === undefined ? '' : normalizeTitle(typed);
  return title === '' ? defaultLinkTitle(url) : title;
}

/**
 * A link's title after a change of title or address: the one typed; else, where it only showed
 * the old address, the new one; else the title it had.
 */
export function retitledLink(
  before: { readonly url: string; readonly title: string },
  url: string,
  typed: string | undefined,
): string {
  if (typed !== undefined) return resourceLinkTitle(typed, url);
  return before.title === resourceLinkTitle(undefined, before.url)
    ? resourceLinkTitle(undefined, url)
    : before.title;
}

/**
 * Where a document or link lives. `team` and `leadTeam` carry the privacy its sync groups
 * follow; a workspace scope is only for documents.
 */
export type DocumentScope =
  | { readonly kind: 'workspace' }
  | { readonly kind: 'team'; readonly team: { readonly id: string; readonly private: boolean } }
  | {
      readonly kind: 'project';
      readonly leadTeam: { readonly id: string; readonly private: boolean };
    };

/** SPEC-043 §5.1: a project's rows have the project's groups (ADR-0038). */
export function documentSyncGroups(scope: DocumentScope): readonly string[] {
  switch (scope.kind) {
    case 'workspace':
      return [WORKSPACE_GROUP];
    case 'team':
      return scope.team.private ? [teamGroup(scope.team.id)] : [WORKSPACE_GROUP];
    case 'project':
      return projectSyncGroups(scope.leadTeam);
  }
}
