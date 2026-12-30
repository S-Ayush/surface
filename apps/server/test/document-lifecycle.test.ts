// PLAN-043 S3, SPEC-043 §4.3: a project's purge takes its documents and links with it, and the
// daily job expires the documents deleted 30 days ago. Over recording fakes; the rules of one
// document are in `document-handlers.test.ts`.
import { getTableColumns, type Table } from 'drizzle-orm';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { documents, projects } from '../src/db/schema/index.js';
import type { HandlerContext } from '../src/executor/context.js';
import { PROJECT_HANDLERS } from '../src/handlers/projects/index.js';
import { memoryBlobStore } from '../src/files/blob-store.js';
import { QUEUES, registerJobs, type JobQueue } from '../src/jobs/index.js';
import { recordingDb } from './support/scripted-db.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const LONG_AGO = new Date('2026-11-01T12:00:00.000Z');
const PROJECT = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const SEC = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const DOC = '0192f0c1-7e5a-7b3c-9d4e-000000000d01';

const asRow = (table: Table, row: Record<string, unknown>) =>
  Object.keys(getTableColumns(table)).map((name) => row[name] ?? null);

describe('project.expire of a deleted project', () => {
  it('purges its documents and links before the project itself', async () => {
    const document = asRow(documents, {
      id: DOC,
      projectId: PROJECT,
      createdAt: LONG_AGO,
      updatedAt: LONG_AGO,
    });
    const { db } = recordingDb((text) => {
      if (/from "projects" where/.test(text)) {
        return [asRow(projects, { id: PROJECT, leadTeamId: SEC, deletedAt: LONG_AGO })];
      }
      if (/^select "team_id" from "project_teams"/.test(text)) return [[SEC]];
      if (/^select "id" from "documents"/.test(text)) return [[DOC]];
      if (/from "documents" where "documents"\."id"/.test(text)) return [document];
      return [];
    });
    const deleted: unknown[][] = [];
    const audited: unknown[][] = [];
    const ctx = {
      actor: { kind: 'system' },
      tx: db,
      now: () => NOW,
      refs: { project: { id: PROJECT } },
      repo: {
        deleteWhere: (...args: unknown[]) => Promise.resolve(deleted.push(args)),
        updateWhere: () => Promise.resolve([]),
      },
      emit: () => undefined,
      audit: (...args: unknown[]) => audited.push(args.slice(0, 2)),
    } as unknown as HandlerContext;
    const expire = PROJECT_HANDLERS.find((h) => h.op.name === 'project.expire') as unknown as {
      run(ctx: HandlerContext, input: unknown): Promise<unknown>;
    };
    await expect(expire.run(ctx, {})).resolves.toEqual({ outcome: 'purged' });
    const order = deleted.map(([model, field]) => `${String(model)} ${String(field)}`);
    expect(order).toEqual(
      expect.arrayContaining([
        'DocumentContent documentId',
        'Document id',
        'ResourceLink projectId',
      ]),
    );
    expect(order.indexOf('Document id')).toBeLessThan(order.indexOf('Project id'));
    expect(order.indexOf('ResourceLink projectId')).toBeLessThan(order.indexOf('Project id'));
    expect(audited).toContainEqual(['document.purged', { documentId: DOC, teamIds: [SEC] }]);
  });
});

describe('the daily trash-purge job', () => {
  it('calls document.expire as the system for each document that is due', async () => {
    const workers = new Map<string, (jobs: object[]) => Promise<unknown>>();
    const queue: JobQueue = {
      createQueue: vi.fn(() => Promise.resolve()),
      schedule: vi.fn(() => Promise.resolve()),
      work: vi.fn((name: string, ...rest: unknown[]) => {
        workers.set(name, rest.at(-1) as (jobs: object[]) => Promise<unknown>);
        return Promise.resolve(name);
      }),
      offWork: vi.fn(() => Promise.resolve()),
      send: vi.fn(() => Promise.resolve('job-1')),
      findJobs: vi.fn(() => Promise.resolve([])),
    };
    const query = vi.fn((text: string) =>
      Promise.resolve({
        rows: text.includes('FROM documents') ? [{ id: DOC }] : [{ locked: true }],
      }),
    );
    // Only the documents query and the backup lock matter; every other step finds nothing.
    const anyQuery = (q: string | { text: string }) => {
      const text = typeof q === 'string' ? q : q.text;
      if (text.includes('FROM documents') || text.includes('advisory')) return query(text);
      return Promise.resolve({ rows: [], rowCount: 0 });
    };
    const client = { query: anyQuery, on: vi.fn(), off: vi.fn(), release: vi.fn() };
    const pool = { query: anyQuery, connect: () => Promise.resolve(client) } as unknown as Pool;
    const execute = vi.fn(() => Promise.resolve({ ok: true, result: {} }));
    await registerJobs(queue, {
      pool,
      blobs: memoryBlobStore(),
      executor: { execute } as never,
      log: pino({ level: 'silent' }),
    });
    await workers.get(QUEUES.trashPurge.name)?.([{ id: 'job' }]);
    expect(execute).toHaveBeenCalledWith(
      'document.expire',
      { document: DOC },
      expect.objectContaining({ kind: 'system' }),
    );
  });
});
