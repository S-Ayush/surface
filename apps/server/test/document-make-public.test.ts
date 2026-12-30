// PLAN-043 S3, SPEC-043 §5.1 (AC-4): a private project made public writes its documents, bodies and
// links again, so their groups follow, without marking them as edited. Run over a recording
// connection; what Postgres then shows is `document-leak.int.test.ts`.
import { getTableColumns, type Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { documents, projects } from '../src/db/schema/index.js';
import type { HandlerContext } from '../src/executor/context.js';
import { PROJECT_HANDLERS } from '../src/handlers/projects/index.js';
import { syncRepo } from '../src/sync/repo.js';
import { recordingDb } from './support/scripted-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const BEFORE = new Date('2026-11-01T12:00:00.000Z');
const PROJECT = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const SEC = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const ENG = '0192f0c1-7e5a-7b3c-9d4e-0000000000e2';
const DOC = '0192f0c1-7e5a-7b3c-9d4e-000000000d01';
const LINK = '0192f0c1-7e5a-7b3c-9d4e-000000000f01';

const asRow = (table: Table, row: Record<string, unknown>) =>
  Object.keys(getTableColumns(table)).map((name) => row[name] ?? null);

describe('project.addTeam from private to public', () => {
  it('writes every Document, DocumentContent and ResourceLink again, keeping updatedAt', async () => {
    const { db } = recordingDb((text) => {
      if (/from "projects" where/.test(text)) {
        return [asRow(projects, { id: PROJECT, leadTeamId: SEC })];
      }
      if (text.includes('from "project_teams" inner join "teams"')) return [[SEC, true, 'Sec']];
      if (text.includes('from "teams"')) return [[ENG, false]];
      if (text.includes('from "documents"')) return [[DOC]];
      if (text.includes('from "resource_links"')) return [[LINK]];
      return [];
    });
    const writes: unknown[][] = [];
    const stop = new Error('the rest builds the output');
    const ctx = {
      actor: { kind: 'system' },
      tx: db,
      now: () => NOW,
      refs: { project: { id: PROJECT }, team: { id: ENG } },
      repo: {
        update: (...args: unknown[]) => Promise.resolve(writes.push(args)),
        insert: (...args: unknown[]) => Promise.resolve(writes.push(args)),
      },
      emit: () => {
        throw stop;
      },
    } as unknown as HandlerContext;
    const addTeam = PROJECT_HANDLERS.find((h) => h.op.name === 'project.addTeam') as unknown as {
      run(ctx: HandlerContext, input: unknown): Promise<unknown>;
    };
    await expect(addTeam.run(ctx, { confirmPublic: true })).rejects.toBe(stop);
    const kept = { touchUpdatedAt: false };
    expect(writes).toEqual(
      expect.arrayContaining([
        ['Project', PROJECT, { leadTeamId: ENG }],
        ['Document', DOC, {}, kept],
        ['DocumentContent', DOC, {}, kept],
        ['ResourceLink', LINK, {}, kept],
      ]),
    );
  });

  it('lets the repo rewrite a row’s groups without touching updatedAt', async () => {
    const stored = asRow(documents, {
      id: DOC,
      title: 'Plan',
      color: 'gray',
      syncGroups: ['workspace'],
      createdAt: BEFORE,
      updatedAt: BEFORE,
    });
    const { db, statements } = recordingDb((text) =>
      text.startsWith('update') ? [stored] : [[[`team:${SEC}`]]],
    );
    const repo = syncRepo(db, NOW);
    await repo.update('Document', DOC, {}, { touchUpdatedAt: false });
    await repo.update('Document', DOC, { title: 'Plan' });
    const [kept, touched] = statements.filter((s) => s.text.startsWith('update'));
    expect(kept?.text).toContain('set "updated_at" = "documents"."updated_at"');
    expect(touched?.text).toMatch(/"updated_at" = \$\d/);
  });
});
