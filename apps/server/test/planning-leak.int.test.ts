// M3 leak test (SPEC-030 AC-8, AC-9; SPEC-031 AC-1, AC-6, AC-7; SPEC-032; SPEC-033; permissions.md
// §5; CLAUDE.md rule 4; not held, plans README §6). Private team SEC, and Ana, a Member of public
// ENG only. Everything runs through the executor on Postgres.
import { randomUUID } from 'node:crypto';
import { systemActor, type Actor } from '@surface/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let ana: Actor;
let sam: Actor;
let samInSec: Actor;
const anaId = randomUUID();
const samId = randomUUID();

const engIssue = uuidv7();
const secIssue = uuidv7();
const secChild = uuidv7();
const project = uuidv7();

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.code} ${result.error.message}`);
  return result.result;
}

async function code(operation: string, input: object, actor: Actor): Promise<string> {
  const result = await executor.execute(operation, input, actor);
  return result.ok ? 'ok' : result.error.code;
}

/** Everything Ana's sync groups have ever been sent, as one string. */
async function seenByAna(): Promise<string> {
  const { rows } = await h.pool.query<{ t: string }>(
    'SELECT row_to_json(s)::text AS t FROM sync_log s WHERE s.groups && $1::text[]',
    [['workspace', `team:${h.teams.eng}`, `user:${anaId}`]],
  );
  return rows.map((row) => row.t).join('\n');
}

async function issueColumn(id: string, column: string): Promise<unknown> {
  const { rows } = await h.pool.query<Record<string, unknown>>(
    `SELECT ${column} AS v FROM issues WHERE id = $1`,
    [id],
  );
  return rows[0]?.['v'];
}

beforeAll(async () => {
  h = await executorHarness();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    for (const [id, name] of [
      [anaId, 'ana'],
      [samId, 'sam'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role: 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, anaId],
      [h.teams.eng, samId],
      [h.teams.sec, samId],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const publicTeams = [h.teams.eng];
  ana = actorFor({
    id: anaId,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  sam = actorFor({
    id: samId,
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams,
  });
  samInSec = sam;
  executor = testExecutor(h.pool).executor;
  await ok('issue.create', { id: engIssue, team: 'ENG', title: 'Public parent' }, ana);
  await ok(
    'issue.create',
    { id: secIssue, team: 'SEC', title: 'Rotate the leaked token' },
    samInSec,
  );
  await ok(
    'issue.create',
    { id: secChild, team: 'SEC', title: 'Hidden sub-task', parent: engIssue },
    samInSec,
  );
}, 120_000);

afterAll(async () => {
  await h?.close();
});

describe('relations (SPEC-030 AC-8, AC-9)', () => {
  it('a relation with a private issue is listed for members only and never synced outside', async () => {
    await ok('relation.create', { issue: secIssue, type: 'blocks', target: engIssue }, samInSec);
    expect(await ok('relation.list', { issue: engIssue }, ana)).toMatchObject({ nodes: [] });
    const members = JSON.stringify(await ok('relation.list', { issue: engIssue }, samInSec));
    expect(members).toContain('Rotate the leaked token');
    const seen = await seenByAna();
    expect(seen).not.toContain(secIssue);
    expect(seen).not.toContain('Rotate the leaked token');
  });

  it('an outsider cannot name the private issue in a relation', async () => {
    expect(
      await code('relation.create', { issue: engIssue, type: 'related', target: secIssue }, ana),
    ).toBe('NOT_FOUND');
  });
});

describe('sub-issues (SPEC-030 AC-8, AC-11)', () => {
  it('a private sub-issue of a public issue never reaches an outsider', async () => {
    const seen = await seenByAna();
    expect(seen).not.toContain(secChild);
    expect(seen).not.toContain('Hidden sub-task');
  });

  it('deleting the parent as an outsider detaches the private sub-issue and does not delete it', async () => {
    await ok('issue.delete', { issue: engIssue }, ana);
    expect(await issueColumn(secChild, 'deleted_at')).toBeNull();
    expect(await issueColumn(secChild, 'parent_id')).toBeNull();
    await ok('issue.restore', { issue: engIssue }, ana);
  });
});

describe('projects (SPEC-033 §5)', () => {
  it('a private team’s project is NOT_FOUND outside it, absent from lists and never synced', async () => {
    await ok('project.create', { id: project, team: 'SEC', name: 'Operation nightjar' }, samInSec);
    expect(await code('project.get', { project }, ana)).toBe('NOT_FOUND');
    expect(await code('project.progress', { project }, ana)).toBe('NOT_FOUND');
    expect(JSON.stringify(await ok('project.list', {}, ana))).not.toContain('nightjar');
    expect(JSON.stringify(await ok('project.list', {}, samInSec))).toContain('nightjar');
    expect(await seenByAna()).not.toContain('nightjar');
  });

  it('an outsider cannot put an issue into it', async () => {
    expect(await code('issue.update', { issue: engIssue, project }, ana)).toBe('NOT_FOUND');
  });
});

describe('expiring a private project (SPEC-033 AC-10)', () => {
  it('purges it with logged deletes that never reach an outsider, and clears its issues', async () => {
    const doomed = uuidv7();
    const held = uuidv7();
    await ok('project.create', { id: doomed, team: 'SEC', name: 'Operation kingfisher' }, samInSec);
    await ok('issue.create', { id: held, team: 'SEC', title: 'In it', project: doomed }, samInSec);
    expect(await ok('project.expire', { project: doomed }, systemActor())).toEqual({
      outcome: 'none',
    });
    await ok('project.delete', { project: doomed }, samInSec);
    await h.pool.query(
      "UPDATE projects SET deleted_at = now() - interval '31 days' WHERE id = $1",
      [doomed],
    );
    expect(await ok('project.expire', { project: doomed }, systemActor())).toEqual({
      outcome: 'purged',
    });
    expect(await issueColumn(held, 'project_id')).toBeNull();
    const { rows } = await h.pool.query('SELECT 1 FROM projects WHERE id = $1', [doomed]);
    expect(rows).toEqual([]);
    const seen = await seenByAna();
    expect(seen).not.toContain(doomed);
    expect(seen).not.toContain('kingfisher');
  });

  it('archives a completed project once the lead team’s period has passed', async () => {
    const done = uuidv7();
    await ok('project.create', { id: done, team: 'SEC', name: 'Done long ago' }, samInSec);
    await ok('project.update', { project: done, status: 'completed' }, samInSec);
    expect(await ok('project.expire', { project: done }, systemActor())).toEqual({
      outcome: 'none',
    });
    await h.pool.query(
      "UPDATE projects SET completed_at = now() - interval '5 years', updated_at = now() - interval '5 years' WHERE id = $1",
      [done],
    );
    expect(await ok('project.expire', { project: done }, systemActor())).toEqual({
      outcome: 'archived',
    });
  });
});

describe('cycles (SPEC-032 §5)', () => {
  it('a private team’s cycles exist for members and not for outsiders', async () => {
    await ok('team.updateCycleSettings', { team: 'SEC', enabled: true }, samInSec);
    await ok('cycle.tick', { team: 'SEC' }, systemActor());
    const { rows } = await h.pool.query<{ id: string }>(
      'SELECT id FROM cycles WHERE team_id = $1',
      [h.teams.sec],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(await code('cycle.list', { team: 'SEC' }, ana)).toBe('NOT_FOUND');
    const seen = await seenByAna();
    for (const { id } of rows) expect(seen).not.toContain(id);
  });
});

describe('automations (SPEC-030 AC-12, E-7)', () => {
  it('closing the last open sub-issue completes the parent, once the job runs', async () => {
    const parent = uuidv7();
    const child = uuidv7();
    await ok('team.updateAutomations', { team: 'ENG', parentAutoComplete: true }, ana);
    await ok('issue.create', { id: parent, team: 'ENG', title: 'Parent' }, ana);
    await ok('issue.create', { id: child, team: 'ENG', title: 'Child', parent }, ana);
    await ok('issue.update', { issue: child, status: 'Done' }, ana);
    expect(await ok('issue.automate', { issue: child }, systemActor())).toEqual({ changed: 1 });
    expect(await issueColumn(parent, 'completed_at')).not.toBeNull();
    expect(await ok('issue.automate', { issue: child }, systemActor())).toEqual({ changed: 0 });
  });
});

describe('moving to another team (SPEC-031 AC-1, AC-6, AC-7)', () => {
  it('an outsider cannot move an issue into a private team', async () => {
    expect(await code('issue.moveTeam', { issue: engIssue, team: 'SEC' }, ana)).toBe('NOT_FOUND');
  });

  it('out of a private team: a new number, and the old ID opens it for members only', async () => {
    const before = await ok('issue.get', { issue: secIssue }, samInSec);
    expect(JSON.stringify(before)).toContain('SEC-1');
    await ok('comment.create', { issue: secIssue, body: 'Kept through the move' }, samInSec);
    const preview = await ok('issue.moveTeamPreview', { issue: secIssue, team: 'ENG' }, samInSec);
    expect(preview).toMatchObject({ becomesPublic: true });
    const digest =
      typeof preview === 'object' && preview !== null && 'digest' in preview ? preview.digest : '';
    const moved = await ok(
      'issue.moveTeam',
      { issue: secIssue, team: 'ENG', expect: digest },
      samInSec,
    );
    expect(JSON.stringify(moved)).toMatch(/"identifier":"ENG-\d+"/);

    expect(await code('issue.get', { issue: secIssue }, ana)).toBe('ok');
    expect(await code('issue.get', { issue: 'SEC-1' }, ana)).toBe('NOT_FOUND');
    expect(await code('issue.get', { issue: 'SEC-1' }, samInSec)).toBe('ok');

    const { rows } = await h.pool.query<{ team_id: string; sync_groups: string[] }>(
      'SELECT team_id, sync_groups FROM comments WHERE issue_id = $1',
      [secIssue],
    );
    expect(rows).toEqual([{ team_id: h.teams.eng, sync_groups: [`team:${h.teams.eng}`] }]);
    expect(await seenByAna()).not.toContain('SEC-1');
  });

  it('a stale confirmation is refused', async () => {
    expect(
      await code('issue.moveTeam', { issue: secIssue, team: 'SEC', expect: 'stale' }, samInSec),
    ).toBe('CONFLICT');
  });

  it('into a private team: outsiders lose the issue', async () => {
    await ok('issue.moveTeam', { issue: secIssue, team: 'SEC' }, samInSec);
    expect(await code('issue.get', { issue: secIssue }, ana)).toBe('NOT_FOUND');
  });
});

describe('purging a parent (SPEC-030 E-2)', () => {
  it('detaches its sub-issues with a logged update', async () => {
    const parent = uuidv7();
    const child = uuidv7();
    await ok('issue.create', { id: parent, team: 'ENG', title: 'Doomed parent' }, ana);
    await ok('issue.create', { id: child, team: 'ENG', title: 'Survivor', parent }, ana);
    await ok('issue.delete', { issue: parent }, ana);
    await ok('issue.restore', { issue: child }, ana);
    await ok('issue.purge', { issue: parent }, systemActor()).catch(async () => {
      // The job purges only what is due; move the deletion back past the 720 hours.
      await h.pool.query(
        "UPDATE issues SET deleted_at = now() - interval '31 days' WHERE id = $1",
        [parent],
      );
      await ok('issue.purge', { issue: parent }, systemActor());
    });
    expect(await issueColumn(child, 'parent_id')).toBeNull();
    const { rows } = await h.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM sync_log s WHERE row_to_json(s)::text LIKE '%Survivor%'",
    );
    expect(rows[0]?.n).toBeGreaterThan(1);
  });
});
