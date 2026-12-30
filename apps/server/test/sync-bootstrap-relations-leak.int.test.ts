// PLAN-030 S5 leak test (SPEC-030 §5.1; permissions.md §5; CLAUDE.md rule 4). A partial bootstrap
// of public team ENG streams its relations, never one whose other end is in private team SEC.
// Needs Postgres.
import { randomUUID } from 'node:crypto';
import { teamGroup, type Actor } from '@surface/domain';
import type { BootstrapFrame } from '@surface/sync-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapFrames } from '../src/sync/bootstrap.js';
import { syncRegistry } from '../src/sync/registry.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let sam: Actor;

beforeAll(async () => {
  h = await executorHarness();
  const userId = randomUUID();
  await h.pool.query(
    `INSERT INTO users (id, email, name, display_name, role, sync_groups)
     VALUES ($1, 'sam@example.com', 'Sam', 'sam', 'member', ARRAY['workspace'])`,
    [userId],
  );
  sam = actorFor({
    id: userId,
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams: [h.teams.eng],
  });
  const { executor } = testExecutor(h.pool);
  const run = async (operation: string, input: object) => {
    const result = await executor.execute(operation, input, sam);
    if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  };
  await run('issue.create', { team: 'ENG', title: 'one' });
  await run('issue.create', { team: 'ENG', title: 'two' });
  await run('issue.create', { team: 'SEC', title: 'secret' });
  await run('relation.create', { issue: 'ENG-1', type: 'blocks', target: 'ENG-2' });
  await run('relation.create', { issue: 'ENG-1', type: 'related', target: 'SEC-1' });
});
afterAll(async () => {
  await h.close();
});

describe('partial bootstrap relations', () => {
  it('carries the public relation and not the one with a private end', async () => {
    const frames: BootstrapFrame[] = [];
    for await (const frame of bootstrapFrames({
      pool: h.pool,
      registry: syncRegistry({ includeFixtures: false }),
      groups: [teamGroup(h.teams.eng)],
      partial: true,
      now: () => new Date(),
    })) {
      frames.push(frame);
    }
    const relations = frames.filter((f) => f.t === 'row' && f.m === 'IssueRelation');
    expect(relations).toHaveLength(1);
    expect(JSON.stringify(frames)).not.toContain(h.teams.sec);
  });
});
