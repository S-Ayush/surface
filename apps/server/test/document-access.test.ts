// PLAN-043 S3, SPEC-043 §4–§6: the SQL store (`handlers/documents/access.ts`) and the handlers
// (`index.ts`), run over a recording connection that answers by the table a statement reads.
import { DOCUMENT_MESSAGES, RETENTION_HOURS, type Actor } from '@surface/domain';
import * as ops from '@surface/operations';
import { getTableColumns, type SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { documents, resourceLinks } from '../src/db/schema/index.js';
import type { HandlerContext } from '../src/executor/context.js';
import { narrowToKeyTeams } from '../src/executor/key-scope.js';
import {
  documentStore,
  documentSummaries,
  projectResources,
  visibleDocuments,
} from '../src/handlers/documents/access.js';
import { DOCUMENT_HANDLERS } from '../src/handlers/documents/index.js';
import { recordingDb } from './support/scripted-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const PROJECT = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const DOC = '0192f0c1-7e5a-7b3c-9d4e-000000000d01';

const MEMBER: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`],
  publicTeams: [],
  memberOf: [],
};
const KEY: Actor = narrowToKeyTeams({
  ...MEMBER,
  kind: 'api',
  apiKey: { id: 'k1', permissions: ['read'], teamIds: [TEAM], allowDestructive: false },
});

/** A row as Drizzle reads it: values in the table's column order. */
const asRow = (table: Table, row: Record<string, unknown>) =>
  Object.keys(getTableColumns(table)).map((name) => row[name] ?? null);

const documentRow = (over: Record<string, unknown> = {}) => ({
  id: DOC,
  title: 'Plan',
  icon: null,
  color: 'gray',
  teamId: null,
  projectId: null,
  pinnedAt: null,
  creatorId: ADA,
  updatedById: ADA,
  deletedAt: null,
  deletedById: null,
  syncGroups: ['workspace'],
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const linkRow = {
  id: 'link-1',
  teamId: null,
  projectId: PROJECT,
  url: 'https://example.com/',
  title: 'Spec',
  creatorId: ADA,
  syncGroups: ['workspace'],
  createdAt: NOW,
  updatedAt: NOW,
};

const render = (where: SQL | undefined) =>
  where === undefined
    ? { sql: '', params: [] }
    : new PgDialect({ casing: 'snake_case' }).sqlToQuery(where);

describe('the SQL document store', () => {
  it('locks parents and rows in the mode asked for, by id', async () => {
    const { db, statements } = recordingDb();
    const store = documentStore({ tx: db });
    await store.lockProject(PROJECT, 'share');
    await store.lockTeam(TEAM, 'no key update');
    await store.lockDocument(DOC);
    await store.lockLink('link-1');
    await store.readDocument(DOC);
    await store.readLink('link-1');
    expect(
      statements.map((s) => [/from "(\w+)"/.exec(s.text)?.[1], / for (.*)$/.exec(s.text)?.[1]]),
    ).toEqual([
      ['projects', 'share'],
      ['teams', 'no key update'],
      ['documents', 'no key update'],
      ['resource_links', 'no key update'],
      ['documents', undefined],
      ['resource_links', undefined],
    ]);
    expect(statements.map((s) => s.params[0])).toEqual([
      PROJECT,
      TEAM,
      DOC,
      'link-1',
      DOC,
      'link-1',
    ]);
  });

  it('says whether the team is still there, and counts the links of one parent', async () => {
    const gone = documentStore({ tx: recordingDb().db });
    expect(await gone.lockTeam(TEAM, 'share')).toBe(false);
    expect(await gone.lockProject(PROJECT, 'share')).toBeUndefined();
    const { db, statements } = recordingDb((text) => (text.includes('count(') ? [[7]] : [[TEAM]]));
    const store = documentStore({ tx: db });
    expect(await store.lockTeam(TEAM, 'share')).toBe(true);
    expect(await store.countLinks({ teamId: TEAM, projectId: null })).toBe(7);
    expect(await store.countLinks({ teamId: null, projectId: PROJECT })).toBe(7);
    expect(statements[1]?.text).toContain('"resource_links"."team_id" = $1');
    expect(statements[2]?.text).toContain('"resource_links"."project_id" = $1');
  });

  it('finds a document’s and a project’s files by their own owner column, in id order', async () => {
    const { db, statements } = recordingDb(() => [['a'], ['b']]);
    const store = documentStore({ tx: db });
    expect(await store.documentFileIds(DOC)).toEqual(['a', 'b']);
    expect(await store.projectFileIds(PROJECT)).toEqual(['a', 'b']);
    expect(await store.projectDocumentIds(PROJECT)).toEqual(['a', 'b']);
    expect(await store.projectLinkIds(PROJECT)).toEqual(['a', 'b']);
    expect(statements.map((s) => /where (.*?) order by/.exec(s.text)?.[1])).toEqual([
      '"files"."document_id" = $1',
      '"files"."project_id" = $1',
      '"documents"."project_id" = $1',
      '"resource_links"."project_id" = $1',
    ]);
    // Deleted documents are purged with their project too.
    expect(statements[2]?.text).not.toContain('deleted_at');
  });

  it('upserts the search text of one document', async () => {
    const { db, statements } = recordingDb();
    await documentStore({ tx: db }).setSearchText(DOC, 'words');
    expect(statements[0]?.text).toMatch(/^insert into "document_search_text".*on conflict/);
    expect(statements[0]?.params).toEqual([DOC, 'words', 'words']);
  });
});

describe('what an actor sees of documents (§5.3)', () => {
  it('filters by sync groups, and narrows a limited key to its teams', () => {
    const member = render(visibleDocuments({ actor: MEMBER }));
    expect(member.sql).toContain('"documents"."sync_groups"');
    expect(member.sql).not.toContain('"documents"."team_id"');
    const key = render(visibleDocuments({ actor: KEY }));
    expect(key.sql).toContain('"documents"."team_id"');
    expect(JSON.stringify(key.params)).toContain(TEAM);
  });

  it('summarizes only live documents of live projects the actor sees', async () => {
    const { db, statements } = recordingDb(() => [[DOC, 'Plan', null, 'gray', TEAM, null]]);
    const ctx = { tx: db, actor: MEMBER };
    expect(await documentSummaries(ctx, [])).toEqual(new Map());
    expect(statements).toEqual([]);
    const found = await documentSummaries(ctx, [DOC]);
    expect(found.get(DOC)).toMatchObject({ title: 'Plan', teamId: TEAM });
    expect(statements[0]?.text).toContain('"documents"."deleted_at" is null');
    expect(statements[0]?.text).toContain('dp.deleted_at IS NOT NULL');
    expect(statements[0]?.text).toContain('"documents"."sync_groups"');
  });

  it('gives project.get the live documents and the links the actor sees', async () => {
    const { db, statements } = recordingDb((text) =>
      text.includes('from "documents"')
        ? [asRow(documents, documentRow({ projectId: PROJECT }))]
        : [asRow(resourceLinks, linkRow)],
    );
    const found = await projectResources({ tx: db, actor: MEMBER }, PROJECT);
    expect(found.documents.map((d) => d.id)).toEqual([DOC]);
    expect(found.links.map((l) => l.title)).toEqual(['Spec']);
    expect(statements[0]?.text).toContain('"documents"."deleted_at" is null');
    expect(statements[0]?.text).toContain('"documents"."sync_groups"');
    expect(statements[1]?.text).toContain('"resource_links"."sync_groups"');
  });
});

function handlerOf<O extends { name: string }>(op: O) {
  const found = DOCUMENT_HANDLERS.find((h) => h.op.name === op.name);
  if (!found) throw new Error(op.name);
  return found as unknown as { run(ctx: HandlerContext, input: unknown): Promise<unknown> };
}

function context(answer: (text: string) => unknown[][], extra: Record<string, unknown> = {}) {
  const { db, statements } = recordingDb(answer);
  const ctx = {
    actor: MEMBER,
    tx: db,
    now: () => NOW,
    refs: { document: { id: DOC } },
    ...extra,
  } as unknown as HandlerContext;
  return { ctx, statements };
}

describe('document.get', () => {
  const body = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
  };
  const answer = (row: unknown[] | undefined, projectDeletedAt?: Date | null) => (text: string) => {
    if (text.includes('from "documents"')) return row ? [row] : [];
    if (text.includes('from "projects"')) {
      return projectDeletedAt === undefined ? [] : [[projectDeletedAt]];
    }
    return [[body, 3]];
  };

  it('returns the body as Markdown and JSON, with its version', async () => {
    const { ctx } = context(answer(asRow(documents, documentRow())));
    expect(await handlerOf(ops.documentGet).run(ctx, {})).toMatchObject({
      document: { id: DOC, title: 'Plan' },
      body: { markdown: 'Hello', json: body },
      version: 3,
    });
  });

  it('says a purged document is gone', async () => {
    const { ctx } = context(answer(undefined));
    await expect(handlerOf(ops.documentGet).run(ctx, {})).rejects.toMatchObject({
      code: 'CONFLICT',
      message: DOCUMENT_MESSAGES.purged,
    });
  });

  it('hides a document with its deleted project, and one whose project is gone', async () => {
    const row = asRow(documents, documentRow({ projectId: PROJECT }));
    for (const deletedAt of [NOW, undefined]) {
      const { ctx } = context(answer(row, deletedAt));
      await expect(handlerOf(ops.documentGet).run(ctx, {})).rejects.toMatchObject({
        message: DOCUMENT_MESSAGES.projectDeleted,
      });
    }
    const { ctx } = context(answer(row, null));
    await expect(handlerOf(ops.documentGet).run(ctx, {})).resolves.toMatchObject({ version: 3 });
  });
});

describe('document.list', () => {
  async function listed(input: object, refs: Record<string, unknown> = {}) {
    const rows = [
      documentRow({ id: 'w' }),
      documentRow({ id: 't', teamId: TEAM, syncGroups: [] }),
      documentRow({ id: 'p', projectId: PROJECT }),
    ];
    let where: { sql: string; params: unknown[] } = { sql: '', params: [] };
    const { ctx, statements } = context(
      (text) => (text.includes('from "teams"') ? [[TEAM, 'ENG', 'Engineering']] : []),
      {
        refs,
        query: {
          list: (model: { scope(now: Date): SQL }) => {
            where = render(model.scope(NOW));
            return Promise.resolve({ nodes: rows, pageInfo: { hasNextPage: false } });
          },
        },
      },
    );
    const result = (await handlerOf(ops.documentList).run(
      ctx,
      ops.documentList.input.parse(input),
    )) as { nodes: { id: string; parent: unknown }[] };
    return { result, where, statements };
  }

  it('names each parent only when the actor can see it', async () => {
    const { result, statements } = await listed({});
    expect(result.nodes.map((n) => n.parent)).toEqual([
      { type: 'workspace' },
      { type: 'team', team: { id: TEAM, key: 'ENG', name: 'Engineering' } },
      { type: 'project' },
    ]);
    expect(statements.map((s) => s.text.includes('"sync_groups"'))).toEqual([true, true]);
  });

  it('lists live documents of live projects, filtered by visibility and the given parent', async () => {
    const { where } = await listed({ team: 'ENG' }, { team: { id: TEAM } });
    expect(where.sql).toContain('"documents"."deleted_at" is null');
    expect(where.sql).toContain('dp.deleted_at IS NOT NULL');
    expect(where.sql).toContain('"documents"."sync_groups"');
    expect(where.params).toContain(TEAM);
    const workspace = await listed({ workspaceOnly: true });
    expect(workspace.where.sql).toContain('"documents"."team_id" is null');
    expect(workspace.where.sql).toContain('"documents"."project_id" is null');
  });

  it('lists deleted ones only until the purge is due', async () => {
    const { where } = await listed({ deleted: true });
    expect(where.sql).toContain('"documents"."deleted_at" is not null');
    expect(where.sql).toContain('make_interval');
    expect(where.params).toContain(RETENTION_HOURS);
    expect(where.params).toContain(NOW.toISOString());
  });
});

describe('a Markdown body’s plain mentions (SPEC-041 §4.3)', () => {
  const BOB = '0192f0c1-7e5a-7b3c-9d4e-0000000000b0';
  const mention: unknown = expect.objectContaining({ attrs: { kind: 'user', id: BOB } });
  const paragraph: unknown = expect.objectContaining({
    content: expect.arrayContaining([mention]) as unknown,
  });

  /** The handler's context over one workspace document, keeping the bodies it writes. */
  function writing() {
    const bodies: unknown[] = [];
    const write = (model: string, row: Record<string, unknown>) => {
      if (model === 'DocumentContent') bodies.push(row['body']);
      return Promise.resolve(documentRow());
    };
    const { ctx } = context(
      (text) => {
        if (text.includes('from "users"')) return [[BOB, 'bob']];
        if (text.includes('from "document_content"')) return [[{ type: 'doc' }, 1]];
        if (text.includes('from "documents"')) return [asRow(documents, documentRow())];
        return [];
      },
      {
        repo: {
          insert: write,
          update: (model: string, _id: string, patch: Record<string, unknown>) =>
            write(model, patch),
        },
        emit: () => undefined,
      },
    );
    return { ctx, bodies };
  }

  it('become mentions when a document is created', async () => {
    const { ctx, bodies } = writing();
    await handlerOf(ops.documentCreate).run({ ...ctx, refs: {} }, { body: 'Ask @bob' });
    expect(bodies).toEqual([expect.objectContaining({ content: [paragraph] })]);
  });

  it('become mentions when its body is saved', async () => {
    const { ctx, bodies } = writing();
    await handlerOf(ops.documentUpdateBody).run(ctx, { baseVersion: 1, body: 'Ask @bob' });
    expect(bodies).toEqual([expect.objectContaining({ content: [paragraph] })]);
  });
});
