// PLAN-043 S3, SPEC-043 §4 and §6: the rules of the document and link writes over an in-memory
// store. The SQL store is `handlers/documents/access.ts`; unit tests of it are in
// `document-access.test.ts`.
/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once. */
import { EMPTY_DOC, RESOURCE_LINK_MESSAGES } from '@surface/domain';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema/index.js';
import {
  bodyDoc,
  createDocument,
  createLink,
  deleteDocument,
  deleteLink,
  expireDocument,
  purgeProjectDocuments,
  restoreDocument,
  rewriteProjectDocuments,
  updateDocument,
  updateDocumentBody,
  updateLink,
  type DocumentEnv,
  type DocumentRow,
  type ResourceLinkRow,
} from '../src/handlers/documents/core.js';
import { SurfaceError } from '../src/executor/errors.js';
import { SYNCED_MODELS } from '../src/sync/models.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const DAY = 86_400_000;
const PROJECT = 'project-1';
const TEAM = 'team-1';

function world(options: { deletedProject?: boolean; links?: number; outdated?: boolean } = {}) {
  const audited: { id: string; teamIds: readonly string[] }[] = [];
  const calls: string[] = [];
  const events: unknown[] = [];
  const documents = new Map<string, Record<string, unknown>>();
  const contents = new Map<string, { body: unknown; version: number }>();
  const links = new Map<string, Record<string, unknown>>();
  const search = new Map<string, string>();
  const files = { document: new Map<string, string[]>(), project: ['overview-file'] };
  const project = { deletedAt: options.deletedProject ? NOW : null };
  const tableOf = (model: string) => (model === 'ResourceLink' ? links : documents);
  const env: DocumentEnv = {
    store: {
      lockProject: async (id, mode) => {
        calls.push(`lock Project ${id} ${mode}`);
        return project;
      },
      lockTeam: async (id, mode) => {
        calls.push(`lock Team ${id} ${mode}`);
        return true;
      },
      readDocument: async (id) => documents.get(id) as DocumentRow | undefined,
      lockDocument: async (id) => {
        calls.push(`lock Document ${id}`);
        return documents.get(id) as DocumentRow | undefined;
      },
      content: async (id) => contents.get(id),
      setSearchText: async (id, text) => {
        search.set(id, text);
      },
      documentFileIds: async (id) => files.document.get(id) ?? [],
      readLink: async (id) => links.get(id) as ResourceLinkRow | undefined,
      lockLink: async (id) => links.get(id) as ResourceLinkRow | undefined,
      countLinks: async () => options.links ?? links.size,
      projectDocumentIds: async (id) =>
        [...documents.values()].filter((d) => d['projectId'] === id).map((d) => String(d['id'])),
      projectLinkIds: async (id) =>
        [...links.values()].filter((l) => l['projectId'] === id).map((l) => String(l['id'])),
      projectFileIds: async () => files.project,
      projectTeamIds: async () => [TEAM],
    },
    repo: {
      insert: (async (model: string, row: Record<string, unknown>) => {
        calls.push(`insert ${model}`);
        const stored = { createdAt: NOW, updatedAt: NOW, ...row };
        if (model === 'DocumentContent') {
          contents.set(String(row['id']), { body: row['body'], version: Number(row['version']) });
        } else tableOf(model).set(String(row['id']), stored);
        return stored;
      }) as DocumentEnv['repo']['insert'],
      update: (async (model: string, id: string, patch: Record<string, unknown>) => {
        calls.push(`update ${model} ${id}`);
        if (model === 'DocumentContent') {
          const content = { ...contents.get(id), ...patch } as { body: unknown; version: number };
          contents.set(id, content);
          return content;
        }
        const row = { ...tableOf(model).get(id), ...patch, updatedAt: NOW };
        tableOf(model).set(id, row);
        return row;
      }) as DocumentEnv['repo']['update'],
      deleteWhere: async (model: string, field: string, ids: readonly string[]) => {
        calls.push(`delete ${model} by ${field} ${ids.join(',')}`);
        if (model === 'ResourceLink' && field === 'id') ids.forEach((id) => links.delete(id));
        return [];
      },
    },
    claim: async (body, id) => {
      calls.push(`claim ${id}`);
      return body;
    },
    deleteFiles: async (ids) => {
      calls.push(`delete files ${ids.join(',')}`);
    },
    emit: (event) => events.push(event),
    now: () => NOW,
    userNames: async (ids) => new Map(ids.map((id) => [id, 'Ada'])),
    assertOverwrite: (stored) => {
      if (options.outdated) throw new SurfaceError('CONFLICT', `outdated ${typeof stored}`);
    },
    auditPurge: (id, teamIds) => audited.push({ id, teamIds }),
  };
  const add = (id: string, fields: Record<string, unknown> = {}) => {
    documents.set(id, {
      id,
      title: 'Notes',
      icon: null,
      color: 'gray',
      teamId: null,
      projectId: null,
      pinnedAt: null,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...fields,
    });
    contents.set(id, { body: EMPTY_DOC, version: 1 });
  };
  return { env, calls, events, audited, documents, contents, links, search, files, add };
}

const writes = (calls: readonly string[]) =>
  calls.filter((c) => /^(insert|update|delete|claim)/.test(c));

const newDocument = {
  id: 'doc-1',
  title: 'Plan',
  icon: null,
  color: 'gray' as const,
  teamId: null,
  projectId: PROJECT,
  creatorId: 'ada',
};

describe('creating a document (SPEC-043 §6)', () => {
  it('locks the project, writes the row before claiming its files, then the body', async () => {
    const w = world();
    await createDocument(w.env, { ...newDocument, body: bodyDoc('Hello **there**') });
    expect(w.calls).toEqual([
      `lock Project ${PROJECT} share`,
      'insert Document',
      'claim doc-1',
      'insert DocumentContent',
    ]);
    expect(w.contents.get('doc-1')?.version).toBe(1);
    expect(w.search.get('doc-1')).toContain('Hello there');
    expect(w.events).toEqual([
      { type: 'document.created', subject: { type: 'document', id: 'doc-1' } },
    ]);
  });

  it('refuses a deleted project and writes nothing (E-7)', async () => {
    const w = world({ deletedProject: true });
    await expect(createDocument(w.env, newDocument)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'This project is deleted. Restore it first.',
    });
    expect(writes(w.calls)).toEqual([]);
  });

  it('refuses a body over 200 KB', () => {
    expect(() => bodyDoc('word '.repeat(50_000))).toThrow(/200 KB/);
  });
});

describe('changing a document (SPEC-043 §4.3, §6)', () => {
  it('pins a team document and refuses to pin any other', async () => {
    const w = world();
    w.add('team-doc', { teamId: TEAM });
    w.add('workspace-doc');
    const pinned = await updateDocument(w.env, 'team-doc', { pinned: true }, 'ada');
    expect(pinned.pinnedAt).toEqual(NOW);
    await expect(
      updateDocument(w.env, 'workspace-doc', { pinned: true }, 'ada'),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: "Only a team's documents can be pinned.",
    });
  });

  it('writes nothing when nothing changes', async () => {
    const w = world();
    w.add('a');
    await updateDocument(w.env, 'a', { title: 'Notes', color: 'gray', icon: null }, 'ada');
    expect(writes(w.calls)).toEqual([]);
    expect(w.events).toEqual([]);
  });

  it('refuses to edit a deleted document', async () => {
    const w = world();
    w.add('a', { deletedAt: NOW });
    for (const edit of [
      () => updateDocument(w.env, 'a', { title: 'x' }, 'ada'),
      () => updateDocumentBody(w.env, 'a', 1, bodyDoc('x'), 'ada'),
    ]) {
      await expect(edit()).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'This document is deleted. Restore it to edit it.',
      });
    }
    expect(writes(w.calls)).toEqual([]);
  });

  it('saves a body on the current version only, and stamps the document', async () => {
    const w = world();
    w.add('a', { teamId: TEAM });
    await expect(updateDocumentBody(w.env, 'a', 2, bodyDoc('x'), 'bo')).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(writes(w.calls)).toEqual([]);
    const saved = await updateDocumentBody(w.env, 'a', 1, bodyDoc('Secret canary'), 'bo');
    expect(saved.version).toBe(2);
    expect(w.documents.get('a')?.['updatedById']).toBe('bo');
    expect(writes(w.calls)).toEqual(['claim a', 'update DocumentContent a', 'update Document a']);
    // Events carry ids and the version, never the text (§5.4 item 6).
    expect(JSON.stringify(w.events)).not.toContain('canary');
  });

  it('deletes twice, deletes in a deleted project, and restores only in a live one', async () => {
    const w = world({ deletedProject: true });
    w.add('a', { projectId: PROJECT });
    await deleteDocument(w.env, 'a', 'ada');
    await deleteDocument(w.env, 'a', 'ada');
    expect(writes(w.calls)).toEqual(['update Document a']);
    await expect(restoreDocument(w.env, 'a', 'ada')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('purging (SPEC-043 §4.3)', () => {
  it('leaves a document that is not due', async () => {
    const w = world();
    w.add('a', { deletedAt: new Date(NOW.getTime() - 29 * DAY) });
    w.add('b');
    expect(await expireDocument(w.env, 'a')).toBe('none');
    expect(await expireDocument(w.env, 'b')).toBe('none');
    expect(writes(w.calls)).toEqual([]);
  });

  it('removes notifications, favorites, files, content and the row, in that order', async () => {
    const w = world();
    w.add('a', { deletedAt: new Date(NOW.getTime() - 30 * DAY) });
    w.files.document.set('a', ['image']);
    expect(await expireDocument(w.env, 'a')).toBe('purged');
    expect(writes(w.calls)).toEqual([
      'delete Notification by documentId a',
      'delete Favorite by documentId a',
      'delete files image',
      'delete DocumentContent by documentId a',
      'delete Document by id a',
    ]);
  });

  it('purges a project’s documents, deleted or not, its links and its overview files', async () => {
    const w = world();
    w.add('live', { projectId: PROJECT });
    w.add('deleted', { projectId: PROJECT, deletedAt: NOW });
    w.add('other', { teamId: TEAM });
    await purgeProjectDocuments(w.env, PROJECT);
    expect(w.calls).toContain('delete Document by id live');
    expect(w.calls).toContain('delete Document by id deleted');
    expect(w.calls).not.toContain('delete Document by id other');
    expect(w.calls).toContain(`delete ResourceLink by projectId ${PROJECT}`);
    expect(w.calls).toContain('delete files overview-file');
  });

  it('handles every table that refers to a document', () => {
    const referring = Object.values<unknown>(schema)
      .flatMap((value) => (value instanceof PgTable ? [value] : []))
      .flatMap((table) =>
        getTableConfig(table).foreignKeys.map((fk) => ({
          from: getTableConfig(table).name,
          to: getTableConfig(fk.reference().foreignTable).name,
        })),
      )
      .filter((fk) => fk.to === 'documents')
      .map((fk) => fk.from);
    // Content and files by the purge; the search text cascades.
    expect([...new Set(referring)].sort()).toEqual([
      'document_content',
      'document_search_text',
      'files',
    ]);
  });
});

describe('a private project becoming public (SPEC-043 §5.1)', () => {
  it('writes every synced model of the project’s documents and links again', async () => {
    const w = world();
    w.add('a', { projectId: PROJECT });
    w.links.set('link', { id: 'link', projectId: PROJECT });
    await rewriteProjectDocuments(w.env, PROJECT);
    const rewritten = new Set(writes(w.calls).map((call) => call.split(' ')[1]));
    // Every model that belongs to a project, or to a document of one.
    const expected = Object.entries(SYNCED_MODELS)
      .filter(
        ([, { def }]) =>
          def.parent?.model === 'Document' ||
          Object.values(def.refs ?? {}).some((r) => r.model === 'Project'),
      )
      .map(([name]) => name)
      // Rewritten by `project.addTeam` itself, or with groups that follow a team or a user.
      .filter(
        (name) =>
          !['ProjectTeam', 'ProjectMember', 'ProjectMilestone', 'ProjectContent'].includes(name) &&
          !['Issue', 'Favorite', 'Recent', 'IssueHistory', 'Draft'].includes(name),
      );
    expect([...rewritten].sort()).toEqual(expected.sort());
  });
});

describe('links (SPEC-043 §4.1, §6)', () => {
  const link = {
    id: 'link-1',
    teamId: TEAM,
    projectId: null,
    url: 'https://example.com/guide',
    creatorId: 'ada',
  };

  it('takes its parent for writing and shows the address without a title', async () => {
    const w = world();
    const row = await createLink(w.env, link);
    expect(row.title).toBe('example.com/guide');
    expect(w.calls[0]).toBe(`lock Team ${TEAM} no key update`);
    expect(JSON.stringify(w.events)).not.toContain('example.com');
  });

  it('refuses the hundred and first', async () => {
    const w = world({ links: 100 });
    await expect(createLink(w.env, link)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: RESOURCE_LINK_MESSAGES.limit,
    });
    expect(writes(w.calls)).toEqual([]);
  });

  it('refuses an address that is not http or https (E-8)', async () => {
    const w = world();
    await expect(createLink(w.env, { ...link, url: 'javascript:alert(1)' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('changes and removes a link, and says when it is gone', async () => {
    const w = world();
    await createLink(w.env, link);
    const changed = await updateLink(w.env, 'link-1', { title: 'Guide' });
    expect(changed.title).toBe('Guide');
    await deleteLink(w.env, 'link-1');
    await expect(deleteLink(w.env, 'link-1')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: RESOURCE_LINK_MESSAGES.gone,
    });
  });
});

describe('what a body and a purge carry along (SPEC-041 §4.5, SPEC-071 §5)', () => {
  const mention = {
    type: 'doc' as const,
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { kind: 'user', id: '0192f0c1-7e5a-7b3c-9d4e-0000000000ad' } },
        ],
      },
    ],
  };

  it('names mentioned people in the search text of a new and a saved document', async () => {
    const w = world();
    await createDocument(w.env, { ...newDocument, body: mention });
    expect(w.search.get('doc-1')).toContain('@Ada');
    w.search.clear();
    await updateDocumentBody(w.env, 'doc-1', 1, mention, 'bo');
    expect(w.search.get('doc-1')).toContain('@Ada');
  });

  it('refuses a save from an app that can’t show the stored body, and writes nothing', async () => {
    const w = world({ outdated: true });
    w.add('a');
    await expect(updateDocumentBody(w.env, 'a', 1, bodyDoc('x'), 'bo')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'outdated object',
    });
    expect(writes(w.calls)).toEqual([]);
  });

  it.each([
    ['a team’s', { teamId: TEAM }, [TEAM]],
    ['a project’s', { projectId: PROJECT }, [TEAM]],
    ['a workspace', {}, []],
  ])('records the purge of %s document with its teams', async (_whose, at, teamIds) => {
    const w = world();
    w.add('a', { ...at, deletedAt: new Date(NOW.getTime() - 31 * DAY) });
    await expireDocument(w.env, 'a');
    expect(w.audited).toEqual([{ id: 'a', teamIds }]);
  });

  it('gives a link that showed its address the new one, and leaves a typed title alone', async () => {
    const w = world();
    const link = { teamId: TEAM, projectId: null, creatorId: 'ada' };
    const plain = await createLink(w.env, { id: 'l1', ...link, url: 'https://example.com/a' });
    const named = await createLink(w.env, {
      id: 'l2',
      ...link,
      url: 'https://example.com/a',
      title: 'Guide',
    });
    expect(plain.title).toBe('example.com/a');
    const url = 'https://example.com/b';
    expect((await updateLink(w.env, plain.id, { url })).title).toBe('example.com/b');
    expect((await updateLink(w.env, named.id, { url })).title).toBe('Guide');
  });
});
