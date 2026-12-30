// SPEC-071 AC-6, AC-7, E-6, leak rules L1–L4, against Postgres. **Not run**: it needs the
// `audit_log` migration (pending, PLAN-071) and new Postgres tests are held.
import { randomUUID } from 'node:crypto';
import { userActor, type Actor } from '@surface/domain';
import { registry, type AuditEntryOutput } from '@surface/operations';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAuditEntries } from '../src/audit/store.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { createExecutor, type Executor } from '../src/executor/execute.js';
import { HANDLERS } from '../src/handlers/index.js';
import { executorHarness, type ExecutorHarness } from './executor.js';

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
  });
  admin = actor('admin');
  insider = actor('admin', [{ teamId: h.teams.sec, private: true }]);
  member = actor('member');
  await add(h.teams.sec, 'issue.purged', issueId);
});
afterAll(async () => {
  await h.close();
});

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

  it('L3: older entries are hidden once a team becomes private', async () => {
    const older = randomUUID();
    await add(h.teams.eng, 'issue.purged', older);
    const about = { target: { type: 'issue', id: older } };
    expect(await list(admin, about)).toHaveLength(1);
    await h.db.pool.query('UPDATE teams SET private = true WHERE id = $1', [h.teams.eng]);
    expect(await list(admin, about)).toEqual([]);
    expect((await list(admin)).every((e) => e.detailHidden)).toBe(true);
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
});
