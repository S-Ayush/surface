// PLAN-022 S1, SPEC-022 §5, AC-14 (unit half): the team-row locks of every writer, in order.
//
// An issue edit's `IssueHistory` insert takes `FOR KEY SHARE` on the team row through its
// `team_id` foreign key, and `FOR UPDATE` conflicts with that: a label delete holding the team row
// while an edit held the issue was a deadlock (seen on the old code by
// `tests/sync-sim/test/bulk-real-server.int.test.ts`). Writers now take the team row `FOR NO KEY
// UPDATE` first.
//
// But `repo.update('Team', …)` (`sync/repo.ts` `change()`) runs `SELECT … FOR UPDATE` on the row
// for every synced model, so `team.update`, `team.updateAutomations`, `team.setEstimates` and
// `team.setDefaultStatus` still end up holding the team row `FOR UPDATE`. These tests run the real
// handlers over the scripted connection as far as `repo.update`, and pin the lock sequence
// including that `FOR UPDATE`; the lock model in `issue-label-lock.test.ts` shows why it does not
// deadlock with an edit's key share. Drizzle writes the lock text from the strength it is given
// (`pg-core/dialect.js`: ` for ${strength}`), so `for('no key update')` is `for no key update`.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { labelAccess } from '../src/handlers/labels/access.js';
import labelMoveToWorkspace from '../src/handlers/labels/move-to-workspace.js';
import { workflowAccess } from '../src/handlers/statuses/access.js';
import teamSetDefaultStatus from '../src/handlers/teams/set-default-status.js';
import teamSetEstimates from '../src/handlers/teams/set-estimates.js';
import teamUpdate from '../src/handlers/teams/update.js';
import teamUpdateAutomations from '../src/handlers/teams/update-automations.js';
import { recordingDb, scriptedDb, type Row } from './support/scripted-db.js';

const NOW = new Date('2026-11-30T10:00:00.000Z');
const AT = '2026-11-01T09:00:00.000Z';
const TEAM = '01930000-0000-7000-8000-0000000000a1';
const TODO = '01930000-0000-7000-8000-0000000000b1';
const BACKLOG = '01930000-0000-7000-8000-0000000000b2';

const teamRow: Row = {
  id: TEAM,
  key: 'ENG',
  name: 'Engineering',
  icon: null,
  color: 'gray',
  timezone: 'UTC',
  private: false,
  triage_enabled: false,
  default_status_id: TODO,
  estimate_scale: 'off',
  estimate_extended: false,
  estimate_allow_zero: false,
  estimate_count_unestimated_as_one: true,
  auto_archive_months: 6,
  auto_close_months: null,
  auto_close_status_id: null,
  parent_auto_complete: false,
  sync_groups: ['workspace'],
  created_at: AT,
  updated_at: AT,
  archived_at: null,
};

const statusRow = (id: string, category: string): Row => ({
  id,
  team_id: TEAM,
  name: category,
  category,
  color: 'gray',
  description: null,
  position: 'a0',
  sync_groups: ['workspace'],
  created_at: AT,
  updated_at: AT,
  archived_at: null,
});

const resolvedTeam = { id: TEAM, key: 'ENG', private: false };

/** The handler's context over a scripted connection that holds one team and two statuses. */
function scripted(refs: object = { team: resolvedTeam }) {
  const db = scriptedDb(
    {
      teams: [teamRow],
      workflow_statuses: [statusRow(TODO, 'unstarted'), statusRow(BACKLOG, 'backlog')],
    },
    { now: NOW },
  );
  const ctx = {
    tx: db.db,
    repo: db.repo,
    refs,
    emit: () => undefined,
    // `team.update` and `team.setDefaultStatus` read the team through the query helper.
    query: { get: () => Promise.resolve({ ...camel(teamRow), createdAt: NOW, updatedAt: NOW }) },
  } as unknown as HandlerContext;
  return { ctx, statements: db.statements };
}

function camel(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()),
      v,
    ]),
  );
}

/** `select teams for no key update`, `update teams`, …: the row-level statements, in order. */
function trace(statements: readonly { text: string }[], tables = ['teams', 'workflow_statuses']) {
  return statements.flatMap(({ text }) => {
    const table = /^update "(\w+)"/.exec(text)?.[1] ?? /^select .*? from "(\w+)"/.exec(text)?.[1];
    if (table === undefined || !tables.includes(table)) return [];
    const verb = text.startsWith('update') ? 'update' : 'select';
    const lock = /for (no key update|key share|share|update)$/.exec(text)?.[1];
    return [lock === undefined ? `${verb} ${table}` : `${verb} ${table} for ${lock}`];
  });
}

describe('team writers that update the Team row hold its lock in this order (SPEC-022 §5, AC-14)', () => {
  it('team.setEstimates: FOR NO KEY UPDATE, then the repo raises it to FOR UPDATE, then updates', async () => {
    const { ctx, statements } = scripted();
    await teamSetEstimates.run(ctx, { team: 'ENG', extended: true });
    expect(trace(statements)).toEqual([
      'select teams for no key update',
      'select teams for update',
      'update teams',
    ]);
  });

  it('team.updateAutomations: FOR NO KEY UPDATE, then FOR UPDATE from the repo, then updates', async () => {
    const { ctx, statements } = scripted();
    await teamUpdateAutomations.run(ctx, { team: 'ENG', autoArchiveMonths: 3 });
    expect(trace(statements)).toEqual([
      'select teams for no key update',
      'select teams for update',
      'update teams',
    ]);
  });

  it('team.setDefaultStatus: FOR NO KEY UPDATE, the status FOR KEY SHARE, then FOR UPDATE from the repo', async () => {
    const { ctx, statements } = scripted({ team: resolvedTeam, status: { id: BACKLOG } });
    await teamSetDefaultStatus.run(ctx, { team: 'ENG', status: BACKLOG });
    expect(trace(statements)).toEqual([
      'select teams for no key update',
      'select workflow_statuses for key share',
      'select teams for update',
      'update teams',
    ]);
  });

  it('team.update takes no FOR NO KEY UPDATE first: the repo’s FOR UPDATE is its only team lock', async () => {
    const { ctx, statements } = scripted();
    await teamUpdate.run(ctx, { team: 'ENG', name: 'Platform' });
    expect(trace(statements)).toEqual(['select teams for update', 'update teams']);
  });
});

describe('writers that lock the team row and never update it (SPEC-022 §5, AC-14)', () => {
  it('label create, update, delete and archive: lockTeam is FOR NO KEY UPDATE and nothing raises it', async () => {
    const { db, statements } = recordingDb();
    await labelAccess({ tx: db } as unknown as HandlerContext).lockTeam(TEAM);
    expect(trace(statements)).toEqual(['select teams for no key update']);
  });

  it('status create, update, reorder and delete: lockTeam is FOR NO KEY UPDATE and nothing raises it', async () => {
    const { db, statements } = recordingDb();
    await workflowAccess({ tx: db } as unknown as HandlerContext).lockTeam(TEAM);
    expect(trace(statements)).toEqual(['select teams for no key update']);
  });

  it('label.moveToWorkspace: the workspace row, then the team row FOR NO KEY UPDATE (checked up to that lock)', async () => {
    const { db, statements } = recordingDb();
    const ctx = {
      tx: db,
      refs: {
        label: { id: TEAM, teamId: TEAM, name: 'Bug' },
        team: resolvedTeam,
      },
    } as unknown as HandlerContext;
    // The recording connection finds no row, so the rule stops after the team lock.
    await labelMoveToWorkspace.run(ctx, { label: 'Bug', team: 'ENG' }).catch(() => undefined);
    expect(trace(statements, ['workspace', 'teams'])).toEqual([
      'select workspace for update',
      'select teams for no key update',
    ]);
  });
});

describe('the operations that raise the team lock to FOR UPDATE are a known list', () => {
  /** Every source file under `src/handlers` that calls `update('Team', …)`, relative to it. */
  function callers(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return callers(file);
      if (!entry.name.endsWith('.ts')) return [];
      return /\b(?:update|archive|unarchive)\('Team'/.test(readFileSync(file, 'utf8'))
        ? [file]
        : [];
    });
  }

  it('is team.update, its settings operations and team.setDefaultStatus', () => {
    const root = path.resolve(import.meta.dirname, '../src/handlers');
    const found = callers(root)
      .map((file) => path.relative(root, file))
      .sort();
    // `statuses/core.ts` holds `setDefaultStatus`; the others hold their operation's rules.
    expect(found).toEqual([
      'cycles/update-settings.ts',
      'statuses/core.ts',
      'teams/automations.ts',
      'teams/estimates.ts',
      // It locks its issue rows before this update, so no edit can hold one and wait.
      'teams/update-triage.ts',
      'teams/update.ts',
    ]);
  });
});
