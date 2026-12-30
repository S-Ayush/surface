// SPEC-071 AC-6, AC-7, E-6, leak rules L1–L4, against Postgres.
import { randomUUID } from 'node:crypto';
import { systemActor, userActor, type Actor } from '@surface/domain';
import { registry, type AuditEntryOutput } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAuditEntries, type AuditEntry } from '../src/audit/store.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { createExecutor, type Executor } from '../src/executor/execute.js';
import { HANDLERS } from '../src/handlers/index.js';
import { syncRepo } from '../src/sync/repo.js';
import { executorHarness, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let admin: Actor;
let insider: Actor;
let member: Actor;
const issueId = randomUUID();

const actor = (role: 'admin' | 'member', teams: { teamId: string; private: boolean }[] = []) =>
  userActor({ userId: randomUUID(), role, memberships: teams });

async function add(teamId: string, action: string, targetId: string): Promise<void> {
  await insertAuditEntries(drizzle({ client: h.pool, casing: 'snake_case' }), [
    {
      id: uuidv7(),
      occurredAt: new Date(),
      action,
      actorKind: 'user',
      actorId: null,
      ip: '10.0.0.1',
      targetType: 'issue',
      targetId,
      teamIds: [teamId],
      data: {},
    },
  ]);
}

async function list(as: Actor, input: object = {}): Promise<AuditEntryOutput[]> {
  const answer = await executor.execute('audit.list', input, as);
  if (!answer.ok) throw new Error(answer.error.code);
  return (answer.result as { entries: AuditEntryOutput[] }).entries;
}

beforeAll(async () => {
  h = await executorHarness();
  executor = createExecutor({
    pool: h.pool,
    registry,
    handlers: HANDLERS,
    log: pino({ level: 'silent' }),
    allowInternal: false,
    publicUrl: 'http://localhost:3000',
  });
  admin = actor('admin');
  insider = actor('admin', [{ teamId: h.teams.sec, private: true }]);
  member = actor('member');
  await add(h.teams.sec, 'issue.purged', issueId);
});
afterAll(async () => {
  await h.close();
});

/** One row with everything a filter looks at. */
async function put(entry: Partial<AuditEntry> & { action: string }): Promise<string> {
  const id = uuidv7();
  await insertAuditEntries(drizzle({ client: h.pool, casing: 'snake_case' }), [
    { id, occurredAt: new Date(), actorKind: 'user', ...entry },
  ]);
  return id;
}

/** A user with a row and a team, so operations can run as them. */
async function newUser(name: string, teamId: string): Promise<string> {
  const id = uuidv7();
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    const email = `${name}@example.com`;
    await repo.insert('User', {
      id,
      email,
      name,
      displayName: name,
      role: 'member',
      syncGroups: [],
    });
    await repo.insert('TeamMembership', { id: uuidv7(), teamId, userId: id, syncGroups: [] });
    await repo.flush({});
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  return id;
}

const bare = { target: null, data: {}, ip: null, apiKeyId: null, detailHidden: true };

describe('private teams in the audit log', () => {
  it('L1: an outside Admin gets no target, data or team, with any filter', async () => {
    for (const filter of [{}, { actions: ['issue.purged'] }, { ip: '10.0.0.1' }, { limit: 1 }]) {
      const [entry] = await list(admin, filter);
      expect(entry).toMatchObject(bare);
      expect(JSON.stringify(entry)).not.toContain(h.teams.sec);
      expect(JSON.stringify(entry)).not.toContain(issueId);
    }
    expect((await list(insider))[0]).toMatchObject({ detailHidden: false });
  });

  it('L2: a private issue’s id answers like an unknown one', async () => {
    const filter = (id: string) => ({ target: { type: 'issue', id } });
    expect(await list(admin, filter(issueId))).toEqual(await list(admin, filter(randomUUID())));
    expect(await list(insider, filter(issueId))).toHaveLength(1);
  });

  it.each(['issue', 'project', 'document'] as const)(
    'hides a %s entry with no team once the record is gone',
    async (type) => {
      const id = randomUUID();
      await put({ action: 'operation.executed', targetType: type, targetId: id });
      expect((await list(admin))[0]).toMatchObject(bare);
      expect(await list(admin, { target: { type, id } })).toEqual([]);
    },
  );

  it.each(['issue', 'project'] as const)(
    'hides a %s’s older entries when it was purged from a private team it moved to',
    async (type) => {
      const id = randomUUID();
      const on = { targetType: type, targetId: id };
      await put({ ...on, action: 'operation.executed', teamIds: [h.teams.eng] });
      await put({ ...on, action: `${type}.purged`, teamIds: [h.teams.sec] });
      expect((await list(admin, { limit: 2 })).map((e) => e.detailHidden)).toEqual([true, true]);
      expect(await list(admin, { target: { type, id } })).toEqual([]);
    },
  );

  it('stores the team of an issue a personal operation points at', async () => {
    const sam = await newUser('sam', h.teams.sec);
    const key = { id: uuidv7(), permissions: null, teamIds: null, allowDestructive: false };
    await h.pool.query(
      `INSERT INTO api_keys (id, user_id, name, prefix, key_hash) VALUES ($1, $2, 'script', 'sfc_scrp', $3)`,
      [key.id, sam, key.id],
    );
    const script = userActor({
      userId: sam,
      role: 'member',
      memberships: [{ teamId: h.teams.sec, private: true }],
      via: { kind: 'api', apiKey: key },
    });
    const issue = uuidv7();
    for (const [operation, input] of [
      ['issue.create', { id: issue, team: 'SEC', title: 'Rotate it' }],
      ['favorite.add', { target: { issue } }],
    ] as const) {
      expect(await executor.execute(operation, input, script)).toMatchObject({ ok: true });
    }
    const { rows } = await h.pool.query<{ team_ids: string }>(
      `SELECT team_ids::text AS team_ids FROM audit_log
        WHERE data->>'operation' = 'favorite.add'`,
    );
    expect(rows).toEqual([{ team_ids: `{${h.teams.sec}}` }]);
    expect((await list(admin, { actor: sam })).every((e) => e.detailHidden)).toBe(true);
  });

  it('shows a live issue’s older public entries after it moves from private to public', async () => {
    const insider = userActor({
      userId: uuidv7(),
      role: 'admin',
      memberships: [{ teamId: h.teams.sec, private: true }],
    });
    const id = uuidv7();
    const created = await executor.execute(
      'issue.create',
      { id, team: 'ENG', title: 'Ship it' },
      userActor({
        userId: await newUser('ann', h.teams.eng),
        role: 'member',
        memberships: [{ teamId: h.teams.eng, private: false }],
      }),
    );
    expect(created).toMatchObject({ ok: true });
    const on = { targetType: 'issue' as const, targetId: id };
    const then = await put({ ...on, action: 'operation.executed', teamIds: [h.teams.sec] });
    const now = await put({ ...on, action: 'operation.executed', teamIds: [h.teams.eng] });
    const seen = await list(admin, { target: { type: 'issue', id } });
    expect(seen.map((e) => e.id)).toEqual([now]);
    expect((await list(insider, { target: { type: 'issue', id } })).map((e) => e.id)).toEqual([
      now,
      then,
    ]);
  });

  it('L3: older entries are hidden once a team becomes private', async () => {
    const older = randomUUID();
    await add(h.teams.eng, 'issue.purged', older);
    const about = { target: { type: 'issue', id: older } };
    expect(await list(admin, about)).toHaveLength(1);
    await h.db.pool.query('UPDATE teams SET private = true WHERE id = $1', [h.teams.eng]);
    expect(await list(admin, about)).toEqual([]);
    expect((await list(admin, { actions: ['issue.purged'] })).every((e) => e.detailHidden)).toBe(
      true,
    );
  });

  it('E-6: content with a team that can’t be found stays hidden', async () => {
    await add(randomUUID(), 'operation.executed', randomUUID());
    expect((await list(admin))[0]).toMatchObject(bare);
  });

  it('L4: a Member is FORBIDDEN, whatever the input', async () => {
    for (const input of [{}, { target: { type: 'issue', id: issueId } }, { limit: 1 }]) {
      const answer = await executor.execute('audit.list', input, member);
      expect(answer).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
  });

  it('applies each filter to rows, alone and together, and pages through them all', async () => {
    const at = (day: number) => new Date(Date.UTC(2040, 0, day));
    const who = await h.pool.query<{ id: string }>('SELECT id FROM users LIMIT 1');
    const actorId = who.rows[0]?.id ?? '';
    const first = await put({ action: 'auth.login', occurredAt: at(1), ip: '192.0.2.7', actorId });
    const second = await put({
      action: 'auth.login_failed',
      occurredAt: at(2),
      actorKind: 'anonymous',
    });
    const third = await put({ action: 'auth.login', occurredAt: at(3), actorKind: 'api' });
    const since = at(1).toISOString();
    const ids = async (input: object) =>
      (await list(admin, { from: since, ...input })).map((e) => e.id);
    expect(await ids({})).toEqual([third, second, first]);
    expect(await ids({ actions: ['auth.login'] })).toEqual([third, first]);
    expect(await ids({ actor: actorId })).toEqual([first]);
    expect(await ids({ actorKind: 'api' })).toEqual([third]);
    expect(await ids({ ip: '::ffff:192.0.2.7' })).toEqual([first]);
    expect(await ids({ to: at(3).toISOString() })).toEqual([second, first]);
    expect(await ids({ actions: ['auth.login'], actorKind: 'api' })).toEqual([third]);
    const page = await executor.execute('audit.list', { from: since, limit: 2 }, admin);
    if (!page.ok) throw new Error(page.error.code);
    const { nextCursor } = page.result as { nextCursor: string };
    expect(await ids({ cursor: nextCursor })).toEqual([first]);
  });
});

describe('a private team’s documents and links in the audit log (PLAN-043)', () => {
  it('are hidden from an outside Admin while they live and after their purge', async () => {
    // An earlier case leaves ENG private; this one needs a public team.
    await h.pool.query('UPDATE teams SET private = false WHERE id = $1', [h.teams.eng]);
    const userId = await newUser('dana', h.teams.sec);
    const api = actorFor(
      { id: userId, memberships: [{ teamId: h.teams.sec, private: true }] },
      {
        kind: 'api',
        apiKey: { id: randomUUID(), permissions: null, teamIds: null, allowDestructive: true },
      },
    );
    const run = async (operation: string, input: object, as: Actor = api) => {
      const answer = await executor.execute(operation, input, as);
      if (!answer.ok) throw new Error(`${operation}: ${answer.error.message}`);
    };
    const [doc, inProject, link, projectLink] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const url = 'https://example.com/private';
    await run('project.create', { name: 'Audit vault', team: 'SEC' });
    await run('document.create', { id: doc, team: 'SEC', title: 'Hidden plan' });
    await run('document.create', { id: inProject, project: 'Audit vault', title: 'Hidden too' });
    await run('resourceLink.create', { id: link, team: 'SEC', url });
    await run('resourceLink.create', { id: projectLink, project: 'Audit vault', url });
    await run('document.updateBody', { document: inProject, baseVersion: 1, body: 'x' });
    await run('resourceLink.update', { link, title: 'y' });

    const secret = [doc, inProject, link, projectLink, 'Hidden plan', 'Hidden too', h.teams.sec];
    const nothingShown = async () => {
      const mine = await list(admin, { actor: userId, limit: 100 });
      expect(mine.length).toBeGreaterThanOrEqual(7);
      for (const entry of mine) expect(entry).toMatchObject(bare);
      const all = JSON.stringify(await list(admin, { limit: 100 }));
      for (const value of secret) expect(all).not.toContain(value);
      for (const id of [doc, inProject]) {
        expect(await list(admin, { target: { type: 'document', id } })).toEqual([]);
        expect(await list(insider, { target: { type: 'document', id } })).not.toEqual([]);
      }
    };
    // An entry that stored only a public team: what the record is in now still decides.
    for (const id of [doc, inProject]) {
      await put({
        action: 'operation.executed',
        targetType: 'document',
        targetId: id,
        teamIds: [h.teams.eng],
      });
    }
    await nothingShown();
    const entries = await list(insider, { target: { type: 'document', id: doc } });
    const live = entries.find((e) => e.action === 'operation.executed');
    expect(live).toMatchObject({ detailHidden: false, target: { label: 'Hidden plan' } });

    await run('document.delete', { document: doc });
    await run('project.delete', { project: 'Audit vault' });
    // A write to the document row alone is recorded against it too.
    const onDoc = await list(insider, { target: { type: 'document', id: doc } });
    expect(onDoc.map((entry) => entry.data['operation'])).toContain('document.delete');
    for (const table of ['documents', 'projects']) {
      await h.pool.query(
        `UPDATE ${table} SET deleted_at = now() - interval '40 days' WHERE deleted_at IS NOT NULL`,
      );
    }
    await run('document.expire', { document: doc }, systemActor());
    const { rows } = await h.pool.query<{ id: string }>(
      `SELECT id FROM projects WHERE name = 'Audit vault'`,
    );
    await run('project.expire', { project: rows[0]?.id ?? '' }, systemActor());
    await nothingShown();
    const purged = await list(insider, { actions: ['document.purged'] });
    expect(purged.map((e) => e.target?.id).sort()).toEqual([doc, inProject].sort());
    for (const entry of await list(admin, { actions: ['document.purged'] })) {
      expect(entry).toMatchObject(bare);
    }
  });
});
