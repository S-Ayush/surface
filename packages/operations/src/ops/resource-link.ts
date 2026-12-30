/**
 * The links of a project or a team (SPEC-043 §6). Who may see the parent may add, change and
 * remove them (§5.3). A link's address is stored and shown, never fetched (CLAUDE.md rule 5).
 */
import {
  parseAttachmentUrl,
  ProjectRef,
  RESOURCE_LINK_LIMIT,
  RESOURCE_LINK_MESSAGES,
  ResourceLinkRef,
  resourceLinkTitle,
  resourceLinkTitleSchema,
  retitledLink,
  TeamRef,
  ATTACHMENT_MESSAGES,
} from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { OptimisticRefusal } from '../optimistic.js';
import { text } from './content-store.js';
import { Timestamp } from './shared.js';

const NewId = z
  .uuid({ version: 'v7', error: 'Use a UUIDv7 for id, or leave it out and the server makes one' })
  .optional();

/** As an attachment's address (SPEC-014 §4.1, E-8): `http` or `https`, no credentials. */
const Url = z
  .string()
  .max(10_000, ATTACHMENT_MESSAGES.urlTooLong)
  .superRefine((url, ctx) => {
    const parsed = parseAttachmentUrl(url);
    if (!parsed.ok) ctx.addIssue({ code: 'custom', message: parsed.problem });
  })
  .meta({ description: 'An http:// or https:// web address. Never fetched.' });

export const ResourceLinkSchema = z.object({
  id: z.uuid(),
  teamId: z.uuid().nullable(),
  projectId: z.uuid().nullable(),
  url: z.string(),
  title: z.string(),
  creatorId: z.uuid(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

const One = z.object({ link: ResourceLinkSchema });

/** The stored form of an address the schema already accepted. */
const normalized = (url: string): string => {
  const parsed = parseAttachmentUrl(url);
  return parsed.ok ? parsed.url : url;
};

export const resourceLinkCreate = defineOperation({
  name: 'resourceLink.create',
  kind: 'mutation',
  domain: 'document',
  summary: 'Add a link to a project or a team',
  description: `Adds a web link to a project’s resources or a team’s home page. Without a title the address is shown. Each can have ${RESOURCE_LINK_LIMIT} links.`,
  keywords: ['add link', 'add resource', 'project link', 'team link'],
  input: z
    .object({
      id: NewId,
      team: TeamRef.optional(),
      project: ProjectRef.optional(),
      url: Url,
      title: resourceLinkTitleSchema.optional(),
    })
    .superRefine((input, ctx) => {
      if ((input.team === undefined) === (input.project === undefined)) {
        ctx.addIssue({ code: 'custom', message: RESOURCE_LINK_MESSAGES.oneParent });
      }
    }),
  output: One,
  permission: (p) => p.any(),
  destructive: false,
  examples: [
    { id: '01930000-0000-7000-8000-000000004302', team: 'ENG', url: 'https://example.com/guide' },
  ],
  optimistic: (store, input) => {
    const creatorId = text(store.get('User', 'me'), 'id');
    if (input.id === undefined || creatorId === undefined) return;
    const parent =
      input.team === undefined
        ? store.get('Project', input.project ?? '')
        : store.get('Team', input.team);
    const parentId = text(parent, 'id');
    if (parent === undefined || parentId === undefined) return;
    const teamId = input.team === undefined ? null : parentId;
    const projectId = input.team === undefined ? parentId : null;
    const column = teamId === null ? { projectId } : { teamId };
    if (store.find('ResourceLink', column).length >= RESOURCE_LINK_LIMIT) {
      throw new OptimisticRefusal(RESOURCE_LINK_MESSAGES.limit);
    }
    const url = normalized(input.url);
    const groups =
      teamId === null
        ? parent['groups']
        : parent['private'] === true
          ? [`team:${teamId}`]
          : ['workspace'];
    const at = store.now.toISOString();
    store.insert('ResourceLink', {
      id: input.id,
      teamId,
      projectId,
      url,
      title: resourceLinkTitle(input.title, url),
      creatorId,
      groups: Array.isArray(groups) ? groups : [],
      createdAt: at,
      updatedAt: at,
    });
  },
});

export const resourceLinkUpdate = defineOperation({
  name: 'resourceLink.update',
  kind: 'mutation',
  domain: 'document',
  summary: 'Change a link’s address or title',
  description: 'Changes a link’s url, title or both. An empty title shows the address.',
  keywords: ['edit link', 'rename link'],
  input: z.object({
    link: ResourceLinkRef,
    url: Url.optional(),
    title: resourceLinkTitleSchema.optional(),
  }),
  output: One,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ link: '01930000-0000-7000-8000-000000004302', title: 'Style guide' }],
  optimistic: (store, input) => {
    const row = store.get('ResourceLink', input.link);
    const id = text(row, 'id');
    const oldUrl = text(row, 'url');
    if (id === undefined || oldUrl === undefined) return;
    const url = input.url === undefined ? oldUrl : normalized(input.url);
    const title = retitledLink({ url: oldUrl, title: text(row, 'title') ?? '' }, url, input.title);
    if (url === oldUrl && title === row?.['title']) return;
    store.patch('ResourceLink', id, { url, title, updatedAt: store.now.toISOString() });
  },
  inverse: (input, read) => {
    const row = read.get('ResourceLink', input.link);
    const link = text(row, 'id');
    const url = text(row, 'url');
    const title = text(row, 'title');
    if (link === undefined || url === undefined || title === undefined) return null;
    return [{ op: 'resourceLink.update', input: { link, url, title } }];
  },
});

export const resourceLinkDelete = defineOperation({
  name: 'resourceLink.delete',
  kind: 'mutation',
  domain: 'document',
  summary: 'Remove a link',
  description: 'Removes a link from its project or team for good.',
  keywords: ['remove link', 'delete link'],
  input: z.object({ link: ResourceLinkRef }),
  output: One,
  permission: (p) => p.any(),
  destructive: true,
  examples: [{ link: '01930000-0000-7000-8000-000000004302' }],
  optimistic: (store, input) => {
    const id = text(store.get('ResourceLink', input.link), 'id');
    if (id !== undefined) store.remove('ResourceLink', id);
  },
  // The removed row's id is gone, so the caller supplies a fresh one (as `attachment.delete`).
  inverse: (input, read) => {
    const row = read.get('ResourceLink', input.link);
    const url = text(row, 'url');
    const title = text(row, 'title');
    const teamId = text(row, 'teamId');
    const projectId = text(row, 'projectId');
    const parent =
      teamId !== undefined
        ? { team: teamId }
        : projectId !== undefined
          ? { project: projectId }
          : undefined;
    if (url === undefined || title === undefined || parent === undefined) return null;
    return [{ op: 'resourceLink.create', input: { ...parent, url, title }, freshId: 'id' }];
  },
});
