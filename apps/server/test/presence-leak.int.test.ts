// PLAN-045 S3 leak test (SPEC-045 §5.3 items 1 to 3, AC-9; permissions.md §5; CLAUDE.md rule 4;
// not held, plans README §6). The hub over Postgres, with fake sockets: a non-member gets no
// presence for a private team's issue or project and can't tell it from an unknown id; a member
// who is removed gets nothing more, on a new connection either; an issue moved to a private team
// stops presence for those who can't see it before the next list; a deleted subject, an ended
// session and a deactivated user end it too; no log line ties a subject to a person.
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
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7 } from '../src/db/uuidv7.js';
import type { Executor } from '../src/executor/execute.js';
import { createLogger } from '../src/logger.js';
import { pgSyncLogSource, sessionCloser } from '../src/sync/hub-source.js';
import { SyncHub, type HubConnection } from '../src/sync/hub.js';
import { presenceAccess } from '../src/sync/presence.js';
import { syncRegistry } from '../src/sync/registry.js';
import { syncRepo, type Repo } from '../src/sync/repo.js';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor, captureLogs, testConfig } from './helpers.js';

let h: ExecutorHarness;
let executor: Executor;
let hub: SyncHub;
const registry = syncRegistry({ includeFixtures: true });
const logs = captureLogs();
const NAMES = new Map<string, string>();
const ana = randomUUID(); // a Member of ENG only
const leo = randomUUID(); // a Member of ENG only
const sam = randomUUID(); // a member of private SEC and of ENG
let anaActor: Actor;
let samActor: Actor;

const secIssue = uuidv7();
const engIssue = uuidv7();
const secProject = uuidv7();
const engProject = uuidv7();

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
      NAMES.set(id, `Quill-${name}`);
      await repo.insert('User', {
        id,
        email: `${name}@example.com`,
        name: `Quill-${name}`,
        displayName: `Quill-${name}`,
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
  await ok('project.create', { id: engProject, name: 'Open project', team: 'ENG' }, anaActor);
  hub = new SyncHub({
    source: pgSyncLogSource({
      pool: h.pool,
      listenClient: () => new pg.Client({ connectionString: h.db.url }),
    }),
    registry,
    log: createLogger(testConfig({ logLevel: 'trace' }), logs.stream),
    presenceAccess: presenceAccess(h.pool, registry),
  });
  await hub.start();
}, 120_000);
/** Every connection a test opened: closed after it, so a failed one leaves nobody on a page. */
const opened: HubConnection[] = [];
// Each case starts with everyone active and ana in SEC, however the last one ended.
afterEach(async () => {
  for (const connection of opened.splice(0)) connection.closed();
  await h.pool.query('UPDATE users SET active = true');
  await ok('team.addMember', { team: 'SEC', user: ana }, samActor);
});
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

/**
 * A connection starts at the head, as a client that has just bootstrapped does: from 0 it would
 * meet its own membership, resync and lose its presence.
 */
async function head(): Promise<number> {
  const { rows } = await h.pool.query<{ last: string }>(
    'SELECT last_sync_id AS last FROM sync_state',
  );
  return Number(rows[0]?.last);
}

async function join(userId: string, groups: readonly string[], sessionId?: string) {
  const messages: ServerMessage[] = [];
  let closed: number | undefined;
  const connection: HubConnection = hub.connect(
    {
      bufferedAmount: 0,
      send: (text) => messages.push(decodeServerMessage(text)),
      close: (code) => void (closed = code),
      terminate: () => undefined,
    },
    {
      userId,
      ...(sessionId === undefined ? {} : { sessionId }),
      clientId: randomUUID(),
      groups: ['workspace', `user:${userId}`, ...groups],
      since: await head(),
      schemaHash: registry.schemaHash,
    },
  );
  opened.push(connection);
  const lists = () => messages.flatMap((m) => (m.t === 'presence' ? [m] : []));
  const watch = (subject: ContentParent) =>
    connection.receive(JSON.stringify({ t: 'presence', subject, state: 'viewing' }));
  const sees = () =>
    lists()
      .at(-1)
      ?.users.map((user) => user.id);
  return { connection, watch, lists, sees, closedWith: () => closed };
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
    const member = await join(sam, [`team:${h.teams.sec}`]);
    member.watch(subject);
    const outsider = await join(leo, []);
    outsider.watch(subject);
    await aWhile();
    expect(outsider.lists()).toEqual([]);
    expect(member.sees() ?? []).toEqual([]);
  });

  it('shows two members each other on a private project, as a control', async () => {
    const one = await join(sam, [`team:${h.teams.sec}`]);
    const two = await join(ana, [`team:${h.teams.sec}`]);
    one.watch(contentParent('project', secProject));
    two.watch(contentParent('project', secProject));
    await eventually(() => one.sees()?.[0] === ana && two.sees()?.[0] === sam);
  });

  it('ends with the session, and never admits a deactivated user', async () => {
    const subject = contentParent('project', engProject);
    const stays = await join(sam, []);
    const goes = await join(leo, [], 'session-leo');
    stays.watch(subject);
    goes.watch(subject);
    await eventually(() => stays.sees()?.[0] === leo);
    sessionCloser({ hub, pool: h.pool, log: createLogger(testConfig(), logs.stream) })([
      'session-leo',
    ]);
    expect(goes.closedWith()).toBe(4001);
    await eventually(() => stays.sees()?.length === 0);
    await h.pool.query('UPDATE users SET active = false WHERE id = $1', [leo]);
    const again = await join(leo, []);
    again.watch(subject);
    await aWhile();
    expect(again.lists()).toEqual([]);
    expect(stays.sees()).toEqual([]);
  });

  it.each([
    ['issue', contentParent('issue', secIssue)],
    ['project', contentParent('project', secProject)],
  ])('stops for a member removed from the team of a private %s', async (_case, subject) => {
    // Without the team's group: removing ana would resync sam's connection too, ending his
    // presence. Who may be present is read from the database, not from a connection's groups.
    const stays = await join(sam, []);
    const goes = await join(ana, [`team:${h.teams.sec}`]);
    stays.watch(subject);
    goes.watch(subject);
    await eventually(() => stays.sees()?.[0] === ana);
    const before = goes.lists().length;
    await ok('team.removeMember', { team: 'SEC', user: ana }, samActor);
    await eventually(() => stays.sees()?.length === 0);
    // The old connection must resync; a new one is refused by the access check itself.
    const again = await join(ana, []);
    again.watch(subject);
    await aWhile();
    expect(goes.lists()).toHaveLength(before);
    expect(again.lists()).toEqual([]);
    expect(stays.sees()).toEqual([]);
  });

  it('stops for those who can’t see an issue moved to a private team', async () => {
    const subject = contentParent('issue', engIssue);
    const stays = await join(sam, [`team:${h.teams.sec}`]);
    const goes = await join(leo, []);
    stays.watch(subject);
    goes.watch(subject);
    await eventually(() => stays.sees()?.[0] === leo);
    const before = goes.lists().length;
    await ok('issue.moveTeam', { issue: engIssue, team: 'SEC' }, samActor);
    await eventually(() => stays.sees()?.length === 0);
    const late = await join(sam, [`team:${h.teams.sec}`]);
    late.watch(subject);
    await aWhile();
    expect(goes.lists()).toHaveLength(before);
  });

  it('ends for a deleted subject', async () => {
    const subject = contentParent('issue', secIssue);
    const one = await join(sam, [`team:${h.teams.sec}`]);
    const two = await join(ana, [`team:${h.teams.sec}`]);
    one.watch(subject);
    two.watch(subject);
    await eventually(() => one.sees()?.[0] === ana);
    const before = [one.lists().length, two.lists().length];
    await ok('issue.delete', { issue: secIssue }, samActor);
    await aWhile();
    one.watch(subject);
    const late = await join(sam, [`team:${h.teams.sec}`]);
    late.watch(subject);
    await aWhile();
    expect([one.lists().length, two.lists().length]).toEqual(before);
    expect(late.lists()).toEqual([]);
  });

  it('logs no line that ties a subject to a person (§5.3 item 5)', () => {
    const subjects = [secIssue, engIssue, secProject, engProject];
    for (const line of logs.lines.map((entry) => JSON.stringify(entry))) {
      if (!subjects.some((id) => line.includes(id))) continue;
      for (const [id, name] of NAMES) {
        expect(line).not.toContain(id);
        expect(line).not.toContain(name);
      }
    }
  });
});
