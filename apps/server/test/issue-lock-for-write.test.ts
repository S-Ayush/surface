// PLAN-022 S9a (SPEC-022 §5, SPEC-011 §4.8): the bulk issue lock `lockIssuesForWrite` and its
// helpers `refusalOf` and `identifiersOf`, and `lockIssueForWrite` as one id of it. The single
// helper keeps its errors and texts (`issue-lock.test.ts` checks them too); the bulk helper never
// throws, so a missing id and an invisible one are both simply absent. The visibility filter runs in
// Postgres: the leak test is `issue-lock-for-write.leak.int.test.ts` (not run here).
import type { Actor } from '@surface/domain';
import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { issues } from '../src/db/schema/index.js';
import { SurfaceError } from '../src/executor/errors.js';
import { refNotFound } from '../src/executor/refs/resolve.js';
import {
  identifiersOf,
  lockIssueForWrite,
  lockIssuesForWrite,
  refusalOf,
} from '../src/issues/lifecycle.js';
import { recordingDb } from './support/scripted-db.js';

const ENG = '0190f0c0-0000-7000-8000-00000000e000';
const OPS = '0190f0c0-0000-7000-8000-00000000f000';
const ADA = '0190f0c0-0000-7000-8000-0000000000a1';
const AT = '2026-11-01T09:00:00.000Z';
const ids = [
  '0190f0c0-0000-7000-8000-000000000001',
  '0190f0c0-0000-7000-8000-000000000002',
  '0190f0c0-0000-7000-8000-000000000003',
] as const;

const ada: Actor = {
  kind: 'user',
  userId: ADA,
  groups: ['workspace', `user:${ADA}`],
  publicTeams: [ENG],
  memberOf: [ENG],
};
const system: Actor = { kind: 'system', groups: [], publicTeams: [], memberOf: [] };

type State = { readonly archivedAt: string | null; readonly deletedAt: string | null };
const LIVE: State = { archivedAt: null, deletedAt: null };
const ARCHIVED: State = { archivedAt: AT, deletedAt: null };
const DELETED: State = { archivedAt: null, deletedAt: AT };

function issueRow(id: string, number: number, state: State): unknown[] {
  const row: Record<string, unknown> = {
    id,
    teamId: ENG,
    number,
    title: 'Fix login',
    statusId: '0190f0c0-0000-7000-8000-000000000051',
    priority: 0,
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    sortOrder: 'a0V001',
    creatorId: ADA,
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    archivedAt: state.archivedAt,
    deletedAt: state.deletedAt,
    deletedById: state.deletedAt === null ? null : ADA,
    syncGroups: ['workspace'],
    createdAt: AT,
    updatedAt: AT,
  };
  return Object.keys(getTableColumns(issues)).map((column) => row[column]);
}

/** A connection that holds the given issues (those it can "see") and team ENG. */
function connection(held: readonly { id: string; state: State }[]) {
  return recordingDb((text, params) => {
    if (text.includes('from "issues"')) {
      return held
        .filter((h) => params.includes(h.id))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((h, i) => issueRow(h.id, i + 1, h.state));
    }
    if (text.startsWith('select "key" from "teams"')) return [['ENG']];
    if (text.includes('from "teams"')) return [[ENG, 'ENG']];
    return [];
  });
}

describe('lockIssuesForWrite', () => {
  it('locks every id in one statement, ordered by id, FOR UPDATE', async () => {
    const { db, statements } = connection(ids.map((id) => ({ id, state: LIVE })));
    const rows = await lockIssuesForWrite(db, [ids[2], ids[0], ids[1]], { actor: ada });
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toMatch(
      /^select .* from "issues" where .* order by "issues"."id" asc for update$/,
    );
    expect(statements[0]?.text).toContain('"issues"."id" in ($1, $2, $3)');
    expect(rows.map((r) => r.id)).toEqual([...ids]);
    expect(rows.every((r) => r.state === 'live')).toBe(true);
  });

  it('carries the same visibility filter as the single helper: groups, and an API key’s teams', async () => {
    const { db, statements } = connection([{ id: ids[0], state: LIVE }]);
    await lockIssuesForWrite(db, [ids[0]], { actor: ada });
    expect(statements[0]?.text).toContain('"issues"."sync_groups" && $2');
    expect(statements[0]?.params[1]).toBe(`{"workspace","user:${ADA}","team:${ENG}"}`);
    expect(statements[0]?.text).not.toContain('"issues"."team_id" in');

    const keyed: Actor = {
      ...ada,
      kind: 'api',
      apiKey: { id: 'key-1', permissions: null, teamIds: [OPS], allowDestructive: false },
    };
    const limited = connection([{ id: ids[0], state: LIVE }]);
    await lockIssuesForWrite(limited.db, [ids[0]], { actor: keyed });
    expect(limited.statements[0]?.text).toContain('"issues"."team_id" in ($3)');
    expect(limited.statements[0]?.params[2]).toBe(OPS);
    // An empty key list matches no team: only null means every team (SPEC-060 §4.1).
    const none = connection([{ id: ids[0], state: LIVE }]);
    await lockIssuesForWrite(none.db, [ids[0]], {
      actor: { ...keyed, apiKey: { ...keyed.apiKey!, teamIds: [] } },
    });
    expect(none.statements[0]?.text).toContain('and false');
  });

  it('applies no visibility filter for the system actor', async () => {
    const { db, statements } = connection([{ id: ids[0], state: LIVE }]);
    await lockIssuesForWrite(db, [ids[0]], { actor: system });
    expect(statements[0]?.text).not.toContain('sync_groups" &&');
  });

  it('never throws: a missing id and an invisible id are both just absent', async () => {
    // The database answers only for the issue the actor can see; the other two ids give no row.
    const { db } = connection([{ id: ids[1], state: LIVE }]);
    const rows = await lockIssuesForWrite(db, [...ids], { actor: ada });
    expect(rows.map((r) => r.id)).toEqual([ids[1]]);
    const nothing = await lockIssuesForWrite(connection([]).db, [...ids], { actor: ada });
    expect(nothing).toEqual([]);
  });

  it('runs no statement for an empty list', async () => {
    const { db, statements } = connection([]);
    expect(await lockIssuesForWrite(db, [], { actor: ada })).toEqual([]);
    expect(statements).toEqual([]);
  });

  it('returns archived and deleted rows with their state, and refuses nothing', async () => {
    const { db } = connection([
      { id: ids[0], state: ARCHIVED },
      { id: ids[1], state: DELETED },
      { id: ids[2], state: LIVE },
    ]);
    const rows = await lockIssuesForWrite(db, [...ids], { actor: ada });
    expect(rows.map((r) => r.state)).toEqual(['archived', 'deleted', 'live']);
  });
});

describe('refusalOf', () => {
  it('is the rule of each mode: edit refuses archived and deleted, the others refuse nothing', () => {
    expect(refusalOf('edit', { state: 'live' })).toBeUndefined();
    expect(refusalOf('edit', { state: 'archived' })).toBeDefined();
    expect(refusalOf('edit', { state: 'deleted' })).toBeDefined();
    for (const mode of ['lifecycle', 'cascade'] as const) {
      for (const state of ['live', 'archived', 'deleted'] as const) {
        expect(refusalOf(mode, { state })).toBeUndefined();
      }
    }
  });
});

describe('identifiersOf', () => {
  it('words every row with its team key in ONE plain select, no lock', async () => {
    const { db, statements } = connection([]);
    const rows = [
      { id: ids[0], teamId: ENG, number: 7 },
      { id: ids[1], teamId: ENG, number: 8 },
    ];
    const names = await identifiersOf(db, rows);
    expect([...names]).toEqual([
      [ids[0], 'ENG-7'],
      [ids[1], 'ENG-8'],
    ]);
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toMatch(/^select .* from "teams" where/);
    expect(statements[0]?.text).not.toMatch(/for (update|share|no key update|key share)/);
  });

  it('runs no statement for no rows', async () => {
    const { db, statements } = connection([]);
    expect((await identifiersOf(db, [])).size).toBe(0);
    expect(statements).toEqual([]);
  });
});

describe('lockIssueForWrite as one id of lockIssuesForWrite', () => {
  it('answers a missing and an invisible issue with the same NOT_FOUND text, at the given path', async () => {
    const error = async (path?: readonly (string | number)[]) => {
      const run = lockIssueForWrite(
        connection([]).db,
        ids[0],
        { actor: ada, ...(path ? { path } : {}) },
        'edit',
      );
      return run.then(
        () => undefined,
        (e: unknown) => e,
      );
    };
    const found = await error();
    expect(found).toBeInstanceOf(SurfaceError);
    expect((found as SurfaceError).message).toBe(
      refNotFound('IssueRef', ids[0], ['issue']).message,
    );
    expect(((await error(['issues', 2])) as SurfaceError).details.issues?.[0]?.path).toEqual([
      'issues',
      2,
    ]);
  });

  it('refuses an archived issue in edit mode with the §6.4 wording, and returns it in lifecycle mode', async () => {
    const edit = lockIssueForWrite(
      connection([{ id: ids[0], state: ARCHIVED }]).db,
      ids[0],
      { actor: ada },
      'edit',
    );
    await expect(edit).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'ENG-1 is archived. Restore it to edit it.',
    });
    const locked = await lockIssueForWrite(
      connection([{ id: ids[0], state: ARCHIVED }]).db,
      ids[0],
      { actor: ada },
      'lifecycle',
    );
    expect(locked.state).toBe('archived');
  });
});
