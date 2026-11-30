/**
 * PLAN-022 S1 (SPEC-022 §5, AC-14, ADR-0029): the team-row lock cycle, driven step by step on two
 * connections with no sleeps (D24, the user's testing exception of 2026-11-26).
 *
 * An issue edit holds issue X `FOR UPDATE` and then inserts its `IssueHistory` row, whose `team_id`
 * foreign key needs `FOR KEY SHARE` on the team row. A `label.delete` holds the team row and then
 * waits for X. While the team row is `FOR UPDATE` each waits for the other (a deadlock); with
 * `FOR NO KEY UPDATE` it does not conflict with a key share and both finish.
 *
 * Connection A is a raw client holding the edit's locks. Connection B is the real `label.delete`,
 * through an executor with `retries: 0`, so a `40P01` surfaces as `CONFLICT` instead of being
 * retried away. A short `deadlock_timeout` makes Postgres detect the cycle quickly; `lock_timeout`
 * is only a guard so a hang fails the test. A lock timeout alone is not a deadlock: the test
 * records whether both waits were seen at once, which is the proof.
 */
import { randomUUID } from 'node:crypto';
import { createDatabaseFrom, startTestServer } from '@surface/server/testing';
import pg from 'pg';
import { describe, expect, inject, it } from 'vitest';

const ISSUE_ID = '01930000-0000-7000-8000-00000000b001';
const LABEL_ID = '01930000-0000-7000-8000-00000000b002';

interface Waiter {
  readonly pid: number;
  readonly blockers: readonly number[];
}

/** Polls `read` until it returns a value or the deadline passes (no fixed sleeps). */
async function until<T>(what: string, read: () => Promise<T | undefined>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function pgCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return String(error);
}

describe('the team-row lock cycle (AC-14)', () => {
  it('lets an issue edit and a label delete on its issue both finish (no deadlock)', async () => {
    const database = await createDatabaseFrom(inject('pgAdminUrl'), inject('pgTemplateDb'));
    const admin = new pg.Client({ connectionString: inject('pgAdminUrl') });
    await admin.connect();
    // Set before the server's pool opens, so every connection of the database has them.
    await admin.query(`ALTER DATABASE "${database.name}" SET deadlock_timeout = '1s'`);
    await admin.query(`ALTER DATABASE "${database.name}" SET lock_timeout = '20s'`);
    const server = await startTestServer({ databaseUrl: database.url });
    const a = new pg.Client({ connectionString: database.url });
    const monitor = new pg.Client({ connectionString: database.url });
    try {
      await a.connect();
      await monitor.connect();
      const user = server.users[0];
      if (user === undefined) throw new Error('The test server has no users.');
      const run = async (name: string, input: object): Promise<void> => {
        const result = await server.run(user, name, input);
        if (!result.ok) throw new Error(`${name} failed: ${result.error.message}`);
      };
      await run('label.create', { id: LABEL_ID, team: 'SIM', name: 'Frontend' });
      await run('issue.create', {
        id: ISSUE_ID,
        team: 'SIM',
        title: 'Has the label',
        labels: ['Frontend'],
      });
      const team = await monitor.query<{ id: string }>("SELECT id FROM teams WHERE key = 'SIM'");
      const teamId = team.rows[0]?.id;
      if (teamId === undefined) throw new Error('The SIM team is missing.');
      const pidOf = async (client: pg.Client): Promise<number> => {
        const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        return rows[0]?.pid ?? 0;
      };
      const aPid = await pidOf(a);
      const waiters = async (): Promise<Waiter[]> => {
        const { rows } = await monitor.query<{ pid: number; blockers: number[] }>(
          `SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return rows.map((r) => ({ pid: r.pid, blockers: r.blockers }));
      };

      // A: an edit's first step, issue X FOR UPDATE (as lockIssueForWrite does), then stops.
      await a.query('BEGIN');
      await a.query('SELECT id FROM issues WHERE id = $1 FOR UPDATE', [ISSUE_ID]);

      // B: the label delete takes the team row, then waits for X. Poll until it is waiting on A.
      const bDone = server
        .runOnce('label.delete', { label: LABEL_ID, team: 'SIM' })
        .catch((error: unknown) => ({ ok: false as const, code: `threw: ${String(error)}` }));
      await until('the label delete to wait for the issue', async () =>
        (await waiters()).find((w) => w.blockers.includes(aPid)),
      );

      // A: the history insert (its team_id foreign key needs a key share on the team row).
      let aSettled = false;
      const aInsert = a
        .query(
          `INSERT INTO issue_history (id, issue_id, team_id, actor_kind, actor_id, kind, sync_groups)
           VALUES ($1, $2, $3, 'user', $4, 'updated', ARRAY[]::text[])`,
          [randomUUID(), ISSUE_ID, teamId, user.id],
        )
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, code: pgCode(error) }),
        )
        .finally(() => {
          aSettled = true;
        });

      // Either the insert finishes (the fix), or both waits show at once (the cycle).
      let bothWaits = false;
      await until('the history insert to finish or to wait on the label delete', async () => {
        if (aSettled) return true;
        const all = await waiters();
        const mine = all.find((w) => w.pid === aPid);
        if (mine === undefined) return undefined;
        const theirs = all.find((w) => mine.blockers.includes(w.pid) && w.blockers.includes(aPid));
        if (theirs === undefined) return undefined;
        bothWaits = true;
        return true;
      });

      // Let Postgres resolve a cycle (one side gets 40P01), then finish A so B can finish.
      const aResult = await aInsert;
      await a.query(aResult.ok ? 'COMMIT' : 'ROLLBACK');
      const bResult = await bDone;

      expect(
        { bothWaits, a: aResult, b: bResult },
        'A deadlock: the edit and the label delete waited for each other (SPEC-022 §5)',
      ).toEqual({ bothWaits: false, a: { ok: true }, b: { ok: true } });
    } finally {
      await a.query('ROLLBACK').catch(() => undefined);
      await a.end().catch(() => undefined);
      await monitor.end().catch(() => undefined);
      await server.stop();
      await admin.end().catch(() => undefined);
      await database.drop();
    }
  }, 60_000);
});
