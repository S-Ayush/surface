// PLAN-045 S3 leak test (SPEC-045 §5.3 items 1 to 3, AC-9; permissions.md §5; CLAUDE.md rule 4;
// not held, plans README §6). The hub over Postgres, with fake sockets: a non-member gets no
// presence for a private team's issue or project and can't tell it from an unknown id; a member
// who is removed gets nothing more and leaves the others' lists; an issue moved to a private team
// stops presence for those who can't see it before the next list.
import { randomUUID } from 'node:crypto';
import type { Actor } from '@surface/domain';
import {
  contentParent,
  decodeServerMessage,
  type ContentParent,
  type ServerMessage,
} from '@surface/sync-protocol';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { pgSyncLogSource } from '../src/sync/hub-source.js';
import { SyncHub, type HubConnection } from '../src/sync/hub.js';
import { presenceAccess } from '../src/sync/presence.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let hub: SyncHub;
const registry = syncRegistry({ includeFixtures: true });
const ana = randomUUID(); // a Member of ENG only
const leo = randomUUID(); // a Member of ENG only
const sam = randomUUID(); // a member of private SEC and of ENG
let anaActor: Actor;
let samActor: Actor;

const secIssue = uuidv7();
const engIssue = uuidv7();
const secProject = uuidv7();

/** One committed transaction through the repo, as the executor runs it. */
async function transaction(write: (repo: Repo) => Promise<unknown>): Promise<void> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    const repo = syncRepo(drizzle({ client, casing: 'snake_case' }), new Date());
    await write(repo);
    await repo.flush({});
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function ok(operation: string, input: object, actor: Actor): Promise<unknown> {
  const result = await executor.execute(operation, input, actor);
  if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
  return result.result;
}

beforeAll(async () => {
  h = await executorHarness();
  await transaction(async (repo) => {
    for (const [id, name] of [
      [ana, 'ana'],
      [leo, 'leo'],
      [sam, 'sam'],
    ] as const) {
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name,
        displayName: name,
        role: name === 'sam' ? 'admin' : 'member',
        syncGroups: [],
      });
    }
    for (const [teamId, userId] of [
      [h.teams.eng, ana],
      [h.teams.eng, leo],
      [h.teams.eng, sam],
      [h.teams.sec, sam],
      [h.teams.sec, ana],
    ] as const) {
      await repo.insert('TeamMembership', { id: randomUUID(), teamId, userId, syncGroups: [] });
    }
  });
  const publicTeams = [h.teams.eng];
  anaActor = actorFor({
    id: ana,
    memberships: [{ teamId: h.teams.eng, private: false }],
    publicTeams,
  });
  samActor = actorFor({
    id: sam,
    role: 'admin',
    memberships: [
      { teamId: h.teams.eng, private: false },
      { teamId: h.teams.sec, private: true },
    ],
    publicTeams,
  });
  executor = testExecutor(h.pool).executor;
  await ok('issue.create', { id: secIssue, team: 'SEC', title: 'Secret' }, samActor);
  await ok('issue.create', { id: engIssue, team: 'ENG', title: 'Open' }, anaActor);
  await ok('project.create', { id: secProject, name: 'Nightjar', team: 'SEC' }, samActor);
  hub = new SyncHub({
    source: pgSyncLogSource({
      pool: h.pool,
      listenClient: () => new pg.Client({ connectionString: h.db.url }),
    }),
    registry,
    log: pino({ level: 'silent' }),
    presenceAccess: presenceAccess(h.pool, registry),
  });
  await hub.start();
}, 120_000);
afterAll(async () => {
  await hub?.stop();
  await h?.close();
});

/** Polls `check` until it holds or 5 s pass. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in 5 s');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function join(userId: string, groups: readonly string[]) {
  const messages: ServerMessage[] = [];
  const connection: HubConnection = hub.connect(
    {
      bufferedAmount: 0,
      send: (text) => messages.push(decodeServerMessage(text)),
      close: () => undefined,
      terminate: () => undefined,
    },
    {
      userId,
      clientId: randomUUID(),
      groups: ['workspace', `user:${userId}`, ...groups],
      since: 0,
      schemaHash: registry.schemaHash,
    },
  );
  const lists = () => messages.flatMap((m) => (m.t === 'presence' ? [m] : []));
  const watch = (subject: ContentParent) =>
    connection.receive(JSON.stringify({ t: 'presence', subject, state: 'viewing' }));
  const sees = () =>
    lists()
      .at(-1)
      ?.users.map((user) => user.id);
  return { connection, watch, lists, sees };
}

/** A pause for what must not happen: the check and the list interval are well inside it. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 1500));

describe('presence and private teams (SPEC-045 AC-9)', () => {
  it.each([
    ['a private issue', contentParent('issue', secIssue)],
    ['a private project', contentParent('project', secProject)],
    ['an unknown issue', contentParent('issue', uuidv7())],
    ['a document', contentParent('document', uuidv7())],
  ])('tells a non-member nothing about %s', async (_case, subject) => {
    const member = join(sam, [`team:${h.teams.sec}`]);
    member.watch(subject);
    const outsider = join(leo, []);
    outsider.watch(subject);
    await aWhile();
    expect(outsider.lists()).toEqual([]);
    expect(member.sees() ?? []).toEqual([]);
    member.connection.closed();
    outsider.connection.closed();
  });

  it('stops for a member who is removed, and takes them off the others’ lists', async () => {
    const subject = contentParent('issue', secIssue);
    const stays = join(sam, [`team:${h.teams.sec}`]);
    const goes = join(ana, [`team:${h.teams.sec}`]);
    stays.watch(subject);
    goes.watch(subject);
    await eventually(() => stays.sees()?.[0] === ana);
    await ok('team.removeMember', { team: 'SEC', user: ana }, samActor);
    await eventually(() => stays.sees()?.length === 0);
    const before = goes.lists().length;
    goes.watch(subject);
    await aWhile();
    expect(goes.lists()).toHaveLength(before);
    expect(stays.sees()).toEqual([]);
    stays.connection.closed();
    goes.connection.closed();
  });

  it('stops for those who can’t see an issue moved to a private team', async () => {
    const subject = contentParent('issue', engIssue);
    const stays = join(sam, [`team:${h.teams.sec}`]);
    const goes = join(leo, []);
    stays.watch(subject);
    goes.watch(subject);
    await eventually(() => stays.sees()?.[0] === leo);
    await ok('issue.moveTeam', { issue: engIssue, team: 'SEC' }, samActor);
    await eventually(() => stays.sees()?.length === 0);
    const before = goes.lists().length;
    const late = join(sam, [`team:${h.teams.sec}`]);
    late.watch(subject);
    await aWhile();
    expect(goes.lists()).toHaveLength(before);
    for (const connection of [stays, goes, late]) connection.connection.closed();
  });
});
