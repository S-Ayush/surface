// PLAN-061 S1, SPEC-061 §5.2 item 5, AC-15 (the executor half): a replay of a change stored before
// the caller lost access shows nothing of its result. PLAN-061 S3 adds item 2: what
// `search_operations` answers does not depend on workspace data. S6 adds the checks through MCP.
import { randomUUID } from 'node:crypto';
import type { Actor, Role } from '@surface/domain';
import { ALL_OPERATIONS, createRegistry } from '@surface/operations';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PostHandlerCheck } from '../src/executor/execute.js';
import { createExecutor } from '../src/executor/execute.js';
import { ACCESS_CHANGED_HINT } from '../src/executor/idempotency-rules.js';
import { HANDLERS } from '../src/handlers/index.js';
import { runExecute } from '../src/mcp/execute.js';
import { searchOperations } from '../src/mcp/search.js';
import type { ToolContext } from '../src/mcp/tool-kit.js';
import { seedTeamWorkflow, teamWorkflow } from '../src/handlers/teams/seed.js';
import { syncRepo } from '../src/sync/repo.js';
import { createTestDatabase, type TestDatabase } from './db.js';
import { actorFor, captureLogs } from './helpers.js';
import { seedFixture, type SeedFixture } from './seed.js';

let db: TestDatabase;
let seed: SeedFixture;
const secId = randomUUID();

beforeAll(async () => {
  db = await createTestDatabase();
  seed = await seedFixture(db);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    const workflow = teamWorkflow(secId);
    await repo.insert('Team', {
      id: secId,
      key: 'SEC',
      name: 'Security',
      private: true,
      defaultStatusId: workflow.defaultStatusId,
      syncGroups: [],
    });
    await seedTeamWorkflow(repo, workflow);
    await repo.insert('TeamMembership', {
      id: randomUUID(),
      teamId: secId,
      userId: seed.users.iris,
    });
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});
afterAll(async () => {
  await db.drop();
});

const executor = (checks: readonly PostHandlerCheck[] = []) =>
  createExecutor({
    checks,
    pool: db.pool,
    registry: createRegistry(ALL_OPERATIONS),
    handlers: HANDLERS,
    allowInternal: false,
    log: pino({ level: 'info' }, captureLogs().stream),
    backoff: () => 0,
    publicUrl: 'https://surface.example.com',
  });

// With the public teams, as a real session's actor has them (`SELECT_SESSION`).
const iris = (inSec: boolean, role: Role = 'member'): Actor => ({
  ...actorFor({
    id: seed.users.iris,
    role,
    memberships: inSec ? [{ teamId: secId, private: true }] : [],
  }),
  publicTeams: [seed.teams.eng],
});

const omitted = {
  ok: true,
  resultOmitted: { reason: 'access_changed', hint: ACCESS_CHANGED_HINT },
  replayed: true,
};

describe('a replayed change and private teams (SPEC-061 §4.7, permissions.md §5)', () => {
  const create = (who: Actor, fields?: string[]) =>
    executor().execute('issue.create', { team: 'SEC', title: 'Breach in billing' }, who, {
      clientMutationId: 'leak-1',
      ...(fields === undefined ? {} : { fields }),
    });

  it('replays the whole result while the caller is still in the team, without running again', async () => {
    const first = await create(iris(true));
    expect(first).toMatchObject({ ok: true, result: { title: 'Breach in billing' } });
    expect(await create(iris(true))).toMatchObject({
      ok: true,
      replayed: true,
      result: { title: 'Breach in billing' },
    });
    const { rows } = await db.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM issues WHERE team_id = $1',
      [secId],
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('stores the role and the visible groups, the private team among them', async () => {
    const { rows } = await db.pool.query<{ owner_role: string; visible_groups: string[] }>(
      `SELECT owner_role, visible_groups FROM api_idempotency WHERE client_mutation_id = 'leak-1'`,
    );
    expect(rows[0]?.owner_role).toBe('member');
    expect(rows[0]?.visible_groups).toContain(`team:${secId}`);
  });

  it('shows nothing of it to someone who has left the private team', async () => {
    const answer = await create(iris(false));
    expect(answer).toEqual(omitted);
    expect(JSON.stringify(answer)).not.toMatch(/Breach|SEC-/);
  });

  it.each([[['title']], [['identifier']]])('nor when they ask for %j', async (fields) => {
    expect(await create(iris(false), fields)).toEqual(omitted);
  });

  it('nor to an Admin outside the team', async () => {
    expect(await create(iris(false, 'admin'))).toEqual(omitted);
  });

  it('hides a result stored by someone who was an Admin and no longer is', async () => {
    const run = (who: Actor) =>
      executor().execute('issue.create', { team: 'ENG', title: 'Admin note' }, who, {
        clientMutationId: 'leak-2',
      });
    expect(await run(seed.actor)).toMatchObject({ ok: true });
    expect(await run({ ...seed.actor, role: 'member' })).toEqual(omitted);
  });

  it('hides a result from a team that was public then and can’t be seen now', async () => {
    const run = (who: Actor) =>
      executor().execute('issue.create', { team: 'ENG', title: 'Was public' }, who, {
        clientMutationId: 'leak-3',
      });
    expect(await run(seed.actor)).toMatchObject({ ok: true });
    expect(await run({ ...seed.actor, publicTeams: [] })).toEqual(omitted);
  });
});

// A retry usually overlaps its original: the client timed out while the first call was still
// running. The retry's actor was read before it began to wait, so access can go in between.
describe('access lost while a retry waits for the first call (SPEC-061 §4.7)', () => {
  async function overlapping(
    id: string,
    team: string,
    who: Actor,
    meanwhile: () => Promise<unknown>,
  ) {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let reached: (pid: number) => void = () => undefined;
    const holding = new Promise<number>((resolve) => {
      reached = resolve;
    });
    const park: PostHandlerCheck = async ({ tx }) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      reached(rows[0]?.pid ?? 0);
      await gate;
    };
    const input = { team, title: 'Written while waiting' };
    const first = executor([park]).execute('issue.create', input, who, { clientMutationId: id });
    let retry: Promise<unknown> = Promise.resolve();
    try {
      const pid = await Promise.race([
        holding,
        first.then((r) => {
          throw new Error(`the first call ended early: ${JSON.stringify(r)}`);
        }),
      ]);
      retry = executor().execute('issue.create', input, who, { clientMutationId: id });
      const deadline = Date.now() + 10_000;
      for (;;) {
        const { rowCount } = await db.pool.query(
          `SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND $1::int = ANY (pg_blocking_pids(pid))`,
          [pid],
        );
        if ((rowCount ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error('the retry never waited');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await meanwhile();
      open();
      expect(await first).toMatchObject({ ok: true });
      return await retry;
    } finally {
      open();
      await Promise.allSettled([first, retry]);
    }
  }

  it('shows nothing when the caller is removed from the private team during the wait', async () => {
    const answer = await overlapping('wait-1', 'SEC', iris(true), () =>
      db.pool.query('DELETE FROM team_memberships WHERE team_id = $1 AND user_id = $2', [
        secId,
        seed.users.iris,
      ]),
    );
    expect(answer).toEqual(omitted);
  }, 30_000);

  it('shows nothing when the caller stops being an Admin during the wait', async () => {
    await db.pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [seed.users.iris]);
    const answer = await overlapping('wait-2', 'ENG', iris(false, 'admin'), () =>
      db.pool.query(`UPDATE users SET role = 'member' WHERE id = $1`, [seed.users.iris]),
    );
    expect(answer).toEqual(omitted);
  }, 30_000);
});

describe('search_operations and workspace data (SPEC-061 §5.2 item 2, AC-15)', () => {
  const words = [
    'SEC',
    'Security',
    'Breach in billing',
    'iris',
    'issue',
    'create a team',
    'who is in the team',
  ];
  const answers = (who: Actor) =>
    words.map((query) =>
      JSON.stringify(searchOperations(executor().operations(who), { query, limit: 10 })),
    );

  it('answers byte for byte the same for a member of a private team and for someone outside it', () => {
    expect(answers(iris(true))).toEqual(answers(iris(false)));
  });

  it('names nothing from the workspace: not the private team’s key, the issue in it or the person', () => {
    for (const answer of answers(iris(true))) {
      // "security" is also an ordinary word in an operation's text: only workspace values count.
      expect(answer).not.toMatch(/Breach in billing|SEC-\d|\bIris\b|\bSEC\b/);
      expect(answer).not.toContain(secId);
    }
  });

  it('describes the lifecycle operations the same for everyone, as GET /api/ops does (lifecycle-leak)', () => {
    const lifecycle = [
      'issue.delete',
      'issue.restore',
      'issue.purge',
      'issue.listDeleted',
      'team.updateAutomations',
    ];
    const entryOf = (who: Actor, name: string) => {
      const answer = searchOperations(executor().operations(who), { query: name, limit: 1 });
      return 'operations' in answer ? answer.operations[0] : undefined;
    };
    for (const name of lifecycle) {
      const member = entryOf(iris(true), name);
      expect(member?.name, name).toBe(name);
      for (const who of [iris(false), iris(false, 'admin')]) {
        // A member sees what an Admin sees only where permissions agree: compare names and text.
        const other = entryOf(who, name);
        if (other?.name === name) expect(JSON.stringify(other)).toBe(JSON.stringify(member));
      }
    }
    const autoOnes = searchOperations(executor().operations(iris(true, 'admin')), {
      query: 'issue.autoArchive',
      limit: 10,
    });
    expect(JSON.stringify(autoOnes)).not.toContain('"issue.autoArchive"');
  });

  it('answers the same for an Admin outside the private team as for any Admin', () => {
    expect(answers(iris(false, 'admin'))).toEqual(answers(iris(true, 'admin')));
  });
});

describe('execute_operation and private teams, on both addresses (SPEC-061 §5.2 items 1 and 4, AC-15)', () => {
  let identifier = '';
  let missing = '';
  let bigIdentifier = '';
  beforeAll(async () => {
    const made = await executor().execute(
      'issue.create',
      { team: 'SEC', title: 'Leak probe issue' },
      iris(true),
    );
    if (!made.ok) throw new Error('could not create the probe issue');
    identifier = String(Reflect.get(made.result as object, 'identifier'));
    missing = `SEC-${Number(identifier.split('-')[1]) + 500}`;
    const big = await executor().execute(
      'issue.create',
      {
        team: 'SEC',
        title: 'Leak probe with a long description',
        description: 'word '.repeat(6000),
      },
      iris(true),
    );
    if (!big.ok) throw new Error('could not create the long probe issue');
    bigIdentifier = String(Reflect.get(big.result as object, 'identifier'));
  });

  const key = (who: Actor, over: { teamIds?: string[]; readOnly?: boolean }): Actor => ({
    ...who,
    kind: 'mcp',
    apiKey: {
      id: randomUUID(),
      permissions: null,
      teamIds: over.teamIds ?? null,
      allowDestructive: false,
      ...(over.readOnly ? { readOnly: true } : {}),
    },
  });

  const run = async (actor: Actor, readOnly: boolean, args: unknown) => {
    const ctx: ToolContext = {
      actor,
      executor: executor(),
      readOnly,
      correlationId: 'corr',
      log: { error: () => undefined },
    };
    const result = await runExecute(ctx, args);
    const text = result.content[0]?.text ?? '';
    return {
      text,
      body: JSON.parse(text) as { ok: boolean; error?: { code: string; message: string } },
    };
  };

  /** The answer with the one thing that must differ, the identifier asked for, taken out. */
  const withoutId = (text: string, id: string) =>
    text.replaceAll(id, 'ID').replace(/"correlationId":"[^"]*"/, '');

  it.each([[false], [true]])(
    'words an issue in a private team as an unknown one (readOnly %s)',
    async (readOnly) => {
      const outsider = key(iris(false), { readOnly });
      const hidden = await run(outsider, readOnly, {
        operation: 'issue.get',
        input: { issue: identifier },
      });
      const unknown = await run(outsider, readOnly, {
        operation: 'issue.get',
        input: { issue: missing },
      });
      expect(hidden.body.error?.code).toBe('NOT_FOUND');
      expect(withoutId(hidden.text, identifier)).toBe(withoutId(unknown.text, missing));
      expect(hidden.text).not.toContain('Leak probe');
    },
  );

  it.each([[false], [true]])(
    'also hides it from a key limited to another team (readOnly %s)',
    async (readOnly) => {
      // The person is in SEC, but the key reaches ENG only.
      const limited = key(iris(true), { teamIds: [seed.teams.eng], readOnly });
      const hidden = await run(limited, readOnly, {
        operation: 'issue.get',
        input: { issue: identifier },
      });
      expect(hidden.body.error?.code).toBe('NOT_FOUND');
      expect(hidden.text).not.toContain('Leak probe');
      const seen = await run(key(iris(true), { readOnly }), readOnly, {
        operation: 'issue.get',
        input: { issue: identifier },
      });
      expect(seen.body.ok).toBe(true);
    },
  );

  it.each([[false], [true]])(
    'measures only what the caller may read: no size for a hidden result (readOnly %s)',
    async (readOnly) => {
      const outsider = key(iris(false), { readOnly });
      const small = await run(outsider, readOnly, {
        operation: 'issue.get',
        input: { issue: identifier },
        maxKb: 4,
      });
      expect(small.body.error?.code).toBe('NOT_FOUND');
      expect(small.text).not.toMatch(/RESULT_TOO_LARGE|sizeKb|KB/);
      // And a result the member may read is measured against the limit, never shown cut.
      const member = key(iris(true), { readOnly });
      const tight = await run(member, readOnly, {
        operation: 'issue.get',
        input: { issue: bigIdentifier },
        maxKb: 4,
      });
      expect(tight.body.error?.code).toBe('RESULT_TOO_LARGE');
      expect(tight.text).not.toContain('word word');
      // The same issue, hidden from an outsider, is an unknown one: its size is not told.
      const hiddenBig = await run(outsider, readOnly, {
        operation: 'issue.get',
        input: { issue: bigIdentifier },
        maxKb: 4,
      });
      expect(hiddenBig.body.error?.code).toBe('NOT_FOUND');
      expect(hiddenBig.text).not.toMatch(/KB|sizeKb/);
    },
  );

  it('suggests no operation the key cannot see when a name is mistyped, on the read-only address', async () => {
    const answer = await run(key(iris(true), { readOnly: true }), true, {
      operation: 'issue.creat',
    });
    expect(answer.body.error?.code).toBe('UNKNOWN_OPERATION');
    expect(answer.text).not.toContain('issue.create');
  });
});

// PLAN-061 S5 with M2's real `issue.bulkUpdate` (SPEC-061 §4.6, E20, E21, AC-15 item 5): skipped
// items follow the same rules as any other answer. A hidden issue is worded as an unknown one, the
// `issue` text is the reference as sent, `fields` can't drop the list, and a replay after access
// shrank shows no list and no count.
describe('bulk changes with skipped items, through MCP (SPEC-061 §4.6, E20, E21, AC-15 item 5)', () => {
  let secIssue = '';
  let secMissing = '';
  let engIssues: string[] = [];

  const created = async (team: string, title: string): Promise<string> => {
    const made = await executor().execute('issue.create', { team, title }, iris(true));
    if (!made.ok) throw new Error(`could not create ${title}`);
    return String(Reflect.get(made.result as object, 'identifier'));
  };

  beforeAll(async () => {
    secIssue = await created('SEC', 'Bulk probe in the private team');
    secMissing = `SEC-${Number(secIssue.split('-')[1]) + 500}`;
    engIssues = [
      await created('ENG', 'Bulk probe one'),
      await created('ENG', 'Bulk probe two'),
      await created('ENG', 'Bulk probe three'),
    ];
  });

  // A real key row: a change by a key writes history that points at it (`issue_history.api_key_id`).
  const asKey = async (who: Actor): Promise<Actor> => {
    const id = randomUUID();
    await db.pool.query(
      `INSERT INTO api_keys (id, user_id, name, prefix, key_hash) VALUES ($1, $2, 'leak test key', 'sfc_leak', $3)`,
      [id, seed.users.iris, `hash-${id}`],
    );
    return {
      ...who,
      kind: 'mcp',
      apiKey: { id, permissions: null, teamIds: null, allowDestructive: false },
    };
  };

  const sameKey = (who: Actor, key: Actor): Actor => ({ ...who, kind: 'mcp', apiKey: key.apiKey });

  const call = async (actor: Actor, args: unknown) => {
    const ctx: ToolContext = {
      actor,
      executor: executor(),
      readOnly: false,
      correlationId: 'corr',
      log: { error: () => undefined },
    };
    const text = (await runExecute(ctx, args)).content[0]?.text ?? '';
    return {
      text,
      body: JSON.parse(text) as {
        ok: boolean;
        replayed?: boolean;
        resultOmitted?: { reason: string; hint: string };
        result?: { updated?: { identifier: string }[]; skipped?: SkippedShown[] };
        error?: { code: string };
      },
    };
  };
  type SkippedShown = { index: number; issue: string; code: string; message: string };

  // The fixed hint says "Some items may have been skipped" in words (M2's rule for operations that
  // declare skips), so check for the fields: no result, no list, no count, no entry.
  const expectNoList = (answer: Awaited<ReturnType<typeof call>>) => {
    expect(answer.body.result).toBeUndefined();
    expect(answer.text).not.toMatch(/"skipped"|"skippedTotal"|"skippedOmitted"|"index"/);
  };

  /** The same call again with the same key, by someone who has lost the team (E21). */
  const expectReplayShowsNothing = async (
    owner: Actor,
    now: Actor,
    args: object,
    references: string[],
  ) => {
    for (const fields of [undefined, ['skipped'], ['updated']]) {
      const replay = await call(sameKey(now, owner), {
        ...args,
        ...(fields === undefined ? {} : { fields }),
      });
      expect(replay.body).toMatchObject({
        ok: true,
        replayed: true,
        resultOmitted: { reason: 'access_changed' },
      });
      expectNoList(replay);
      for (const reference of references) expect(replay.text).not.toContain(reference);
    }
  };

  const bulk = (updates: { issue: string; priority: number }[], extra: object = {}) => ({
    operation: 'issue.bulkUpdate',
    input: { updates },
    ...extra,
  });

  it('words a hidden issue as an unknown one in `skipped`, and changes nothing in it', async () => {
    const outsider = await asKey(iris(false));
    const priorityOf = async (identifier: string) =>
      (
        await db.pool.query<{ priority: number }>(
          `SELECT i.priority FROM issues i JOIN teams t ON t.id = i.team_id
           WHERE t.key || '-' || i.number = $1`,
          [identifier],
        )
      ).rows[0]?.priority;
    const before = await priorityOf(secIssue);
    expect(before).toBeDefined();
    // Three kinds of reference the outsider can't use: hidden, missing in a team they can't see,
    // and in a team that doesn't exist at all (probing team keys must tell nothing either).
    const elsewhere = 'ZZZ-1';
    const answer = await call(
      outsider,
      bulk([
        { issue: engIssues[0] ?? '', priority: 2 },
        { issue: secIssue, priority: 1 },
        { issue: secMissing, priority: 1 },
        { issue: elsewhere, priority: 1 },
      ]),
    );
    expect(answer.body.ok, answer.text.slice(0, 600)).toBe(true);
    const skipped = answer.body.result?.skipped ?? [];
    expect(skipped.map((s) => s.index)).toEqual([1, 2, 3]);
    const normal = (entry: SkippedShown | undefined) => ({
      code: entry?.code,
      // The missing number first: `SEC-5` is a prefix of `SEC-505`.
      message: entry?.message
        .replaceAll(secMissing, 'ID')
        .replaceAll(secIssue, 'ID')
        .replaceAll(elsewhere, 'ID'),
    });
    expect(normal(skipped[0]).code).toBeDefined();
    expect(normal(skipped[1])).toEqual(normal(skipped[0]));
    expect(normal(skipped[2])).toEqual(normal(skipped[0]));
    expect(answer.text).not.toContain('Bulk probe in the private team');
    expect(answer.body.result?.updated?.map((u) => u.identifier)).toEqual([engIssues[0]]);
    expect(await priorityOf(secIssue)).toBe(before);
  });

  it('shows the reference as it was sent, and keeps `skipped` whatever `fields` names (E20)', async () => {
    const sent = `  ${secMissing.toLowerCase()} `;
    const answer = await call(
      await asKey(iris(true)),
      bulk(
        [
          { issue: engIssues[1] ?? '', priority: 3 },
          { issue: sent, priority: 3 },
        ],
        { fields: ['updated'] },
      ),
    );
    expect(answer.body.ok, answer.text.slice(0, 600)).toBe(true);
    const skipped = answer.body.result?.skipped ?? [];
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.issue).toBe(sent);
    expect(skipped[0]?.index).toBe(1);
  });

  it('shows no list and no count when the same call is repeated after access shrank (E21)', async () => {
    const args = bulk(
      [
        { issue: secIssue, priority: 2 },
        { issue: secMissing, priority: 2 },
      ],
      { clientMutationId: 'bulk-leak-1' },
    );
    // A retry is matched to the same key, so the replay reuses the key and loses the team.
    const owner = await asKey(iris(true));
    const first = await call(owner, args);
    expect(first.body.ok, first.text.slice(0, 600)).toBe(true);
    expect(first.body.result?.skipped).toHaveLength(1);

    await expectReplayShowsNothing(owner, iris(false), args, [secIssue, secMissing]);
  });

  it('is the same for an Admin outside the private team (E21)', async () => {
    const args = bulk([{ issue: secMissing, priority: 4 }], { clientMutationId: 'bulk-leak-2' });
    const owner = await asKey(iris(true, 'admin'));
    const first = await call(owner, args);
    expect(first.body.ok, first.text.slice(0, 600)).toBe(true);
    expect(first.body.result?.skipped).toHaveLength(1);
    await expectReplayShowsNothing(owner, iris(false, 'admin'), args, [secMissing]);
  });
});
