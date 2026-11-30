// PLAN-022 S1, SPEC-022 §5, AC-14 (unit half): every writer that locks a team row takes it
// `FOR NO KEY UPDATE`, never `FOR UPDATE`. An issue edit's `IssueHistory` insert takes `FOR KEY
// SHARE` on the team row through its `team_id` foreign key, and `FOR UPDATE` conflicts with that:
// a label delete holding the team row while an edit holds the issue was a deadlock (reproduced in
// `tests/sync-sim/test/bulk-real-server.int.test.ts`). This does not forbid `FOR UPDATE` on a team
// row elsewhere: a path that changes a unique key may use it (SPEC-022 §5's named gap).
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { labelAccess } from '../src/handlers/labels/access.js';
import labelMoveToWorkspace from '../src/handlers/labels/move-to-workspace.js';
import { workflowAccess } from '../src/handlers/statuses/access.js';
import teamSetEstimates from '../src/handlers/teams/set-estimates.js';
import teamUpdateAutomations from '../src/handlers/teams/update-automations.js';
import { recordingDb } from './support/scripted-db.js';

const TEAM = '01930000-0000-7000-8000-0000000000a1';

/** A context whose transaction records the SQL and finds no row, so each rule stops at its team lock. */
function recording(refs: object = { team: { id: TEAM, key: 'ENG', private: false } }) {
  const { db, statements } = recordingDb();
  // Only `tx` and `refs` are read before the team lock.
  return { ctx: { tx: db, refs } as unknown as HandlerContext, statements };
}

const onTeams = (statements: { text: string }[]) =>
  statements.filter((s) => /from "teams"/i.test(s.text));

function expectNoKeyUpdate(statements: { text: string }[]): void {
  const locks = onTeams(statements);
  expect(locks, 'a statement on the team row').not.toHaveLength(0);
  for (const { text } of locks) {
    expect(text).toMatch(/for no key update$/i);
    expect(text).not.toMatch(/for update/i);
  }
}

describe('team-row locks are FOR NO KEY UPDATE (SPEC-022 §5, AC-14)', () => {
  it('label create, update, delete and archive lock the team row that way', async () => {
    const { ctx, statements } = recording();
    await labelAccess(ctx).lockTeam(TEAM);
    expectNoKeyUpdate(statements);
  });

  it('label.moveToWorkspace locks the workspace row, then the team row that way', async () => {
    const { ctx, statements } = recording({
      label: { id: TEAM, teamId: TEAM, name: 'Bug' },
      team: { id: TEAM, key: 'ENG', private: false },
    });
    await labelMoveToWorkspace
      .run(ctx, { label: 'Bug', team: 'ENG' } as never)
      .catch(() => undefined);
    const order = statements.map((s) =>
      /from "workspace"/i.test(s.text)
        ? 'workspace'
        : /from "teams"/i.test(s.text)
          ? 'team'
          : 'other',
    );
    expect(order.slice(0, 2)).toEqual(['workspace', 'team']);
    expectNoKeyUpdate(statements);
  });

  it('status create, update, reorder, delete and set-default lock the team row that way', async () => {
    const { ctx, statements } = recording();
    await workflowAccess(ctx).lockTeam(TEAM);
    expectNoKeyUpdate(statements);
  });

  it('team.updateAutomations locks the team row that way', async () => {
    const { ctx, statements } = recording();
    await teamUpdateAutomations
      .run(ctx, { team: 'ENG', autoArchiveMonths: 6 } as never)
      .catch(() => undefined);
    expectNoKeyUpdate(statements);
  });

  it('team.setEstimates locks the team row that way', async () => {
    const { ctx, statements } = recording();
    await teamSetEstimates
      .run(ctx, { team: 'ENG', extended: true } as never)
      .catch(() => undefined);
    expectNoKeyUpdate(statements);
  });
});
