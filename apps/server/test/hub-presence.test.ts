// PLAN-045 S3: presence in the hub (SPEC-045 §5.2, AC-1, AC-10, E-9), with fake timers, a fake
// log and fake sockets. Access against Postgres is `presence-leak.int.test.ts`.
import { randomUUID } from 'node:crypto';
import {
  contentParent,
  decodeServerMessage,
  MAX_PRESENCE_USERS,
  PRESENCE_EXPIRY_MS,
  PRESENCE_LIST_INTERVAL_MS,
  type PresenceListMessage,
  type ServerMessage,
} from '@surface/sync-protocol';
import pino from 'pino';
import { Registry } from 'prom-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hubMetrics, SyncHub, type HubSocket } from '../src/sync/hub.js';
import {
  MAX_PRESENCE_CHECKS,
  MAX_PRESENCE_CONNECTIONS_PER_USER,
  PRESENCE_CHECK_TIMEOUT_MS,
  type PresenceAccess,
} from '../src/sync/presence.js';
import { syncRegistry } from '../src/sync/registry.js';
import { deferred, FakeLog } from './sync-fake-log.js';

const registry = syncRegistry({ includeFixtures: true });
const issue = contentParent('issue', randomUUID());
const other = contentParent('project', randomUUID());
const ana = randomUUID();
const leo = randomUUID();

class FakeSocket implements HubSocket {
  readonly messages: ServerMessage[] = [];
  closedWith: number | undefined;
  bufferedAmount = 0;
  send(text: string): void {
    this.messages.push(decodeServerMessage(text));
  }
  close(code: number): void {
    this.closedWith = code;
  }
  terminate(): void {
    this.closedWith = 0;
  }
  get lists(): PresenceListMessage[] {
    return this.messages.filter((m): m is PresenceListMessage => m.t === 'presence');
  }
  get users() {
    return this.lists.at(-1)?.users;
  }
}

let hub: SyncHub;
let log: FakeLog;
let metrics: Registry;
/** `<userId> <subject>` pairs the database would refuse. */
let denied: Set<string>;
let asked: string[];
let gate: Promise<void> | undefined;

let failing = false;

const access: PresenceAccess = async (userIds, subject) => {
  asked.push(`${userIds.join(',')} ${subject}`);
  const allowed = userIds.filter((userId) => !denied.has(`${userId} ${subject}`));
  await gate;
  if (failing) throw new Error('database gone');
  return allowed;
};

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'setTimeout', 'clearTimeout', 'clearInterval', 'Date'],
  });
  log = new FakeLog();
  denied = new Set();
  asked = [];
  gate = undefined;
  failing = false;
  metrics = new Registry();
  hub = new SyncHub({
    source: log,
    registry,
    log: pino({ level: 'silent' }),
    presenceAccess: access,
    pingIntervalMs: 10 ** 9,
    metrics: hubMetrics(metrics),
  });
  await hub.start();
});
afterEach(async () => {
  await hub.stop();
  vi.useRealTimers();
});

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const listInterval = () => settle(PRESENCE_LIST_INTERVAL_MS);

async function join(userId: string) {
  const socket = new FakeSocket();
  const connection = hub.connect(socket, {
    userId,
    clientId: randomUUID(),
    groups: ['workspace'],
    since: 0,
    schemaHash: registry.schemaHash,
  });
  await settle();
  const say = async (state: 'viewing' | 'editing' | 'left', subject = issue) => {
    connection.receive(JSON.stringify({ t: 'presence', subject, state }));
    await settle();
  };
  return { socket, connection, say };
}

const subjects = async () =>
  (await metrics.getSingleMetric('surface_sync_presence_subjects')?.get())?.values[0]?.value;

describe('presence in the hub', () => {
  it('sends a new one the list at once, without the receiver, and the others within a second', async () => {
    const a = await join(ana);
    await a.say('viewing');
    expect(a.socket.users).toEqual([]);
    const l = await join(leo);
    await l.say('viewing');
    expect(l.socket.users).toEqual([{ id: ana, state: 'viewing' }]);
    await listInterval();
    expect(a.socket.users).toEqual([{ id: leo, state: 'viewing' }]);
    expect(await subjects()).toBe(1);
  });

  it('shows a user in two tabs once, editing winning, and never to themselves', async () => {
    const a = await join(ana);
    const second = await join(ana);
    const l = await join(leo);
    await a.say('viewing');
    await second.say('editing');
    await l.say('viewing');
    await listInterval();
    expect(l.socket.users).toEqual([{ id: ana, state: 'editing' }]);
    expect(a.socket.users).toEqual([{ id: leo, state: 'viewing' }]);
  });

  it('sends at most one list a second, and none for a repeated state', async () => {
    const a = await join(ana);
    const l = await join(leo);
    await a.say('viewing');
    await l.say('viewing');
    await listInterval();
    const before = a.socket.lists.length;
    for (let i = 0; i < 5; i += 1) await l.say(i % 2 === 0 ? 'editing' : 'viewing');
    await listInterval();
    expect(a.socket.lists.length - before).toBeLessThanOrEqual(2);
    expect(a.socket.users).toEqual([{ id: leo, state: 'editing' }]);
    const settled = a.socket.lists.length;
    await l.say('editing');
    await listInterval();
    expect(a.socket.lists).toHaveLength(settled);
  });

  it.each(['left', 'another subject', 'close', 'silence'])('ends an entry on %s', async (how) => {
    const a = await join(ana);
    const l = await join(leo);
    await a.say('viewing');
    await l.say('viewing');
    await listInterval();
    if (how === 'left') await l.say('left');
    else if (how === 'another subject') await l.say('viewing', other);
    else if (how === 'close') l.connection.closed();
    else {
      await settle(PRESENCE_EXPIRY_MS / 2);
      await a.say('viewing');
      await settle(PRESENCE_EXPIRY_MS / 2);
    }
    await listInterval();
    expect(a.socket.users).toEqual([]);
  });

  it('ignores a subject the user cannot see, with no answer, and leaves the one before', async () => {
    const a = await join(ana);
    const l = await join(leo);
    await a.say('viewing');
    await l.say('viewing');
    await listInterval();
    denied.add(`${leo} ${other}`);
    const before = l.socket.messages.length;
    await l.say('viewing', other);
    await listInterval();
    expect(l.socket.messages).toHaveLength(before);
    expect(a.socket.users).toEqual([]);
  });

  it('checks access again when the subject’s row changes, before sending more about it', async () => {
    const a = await join(ana);
    const l = await join(leo);
    await a.say('viewing');
    await l.say('viewing');
    await listInterval();
    const before = l.socket.lists.length;
    denied.add(`${leo} ${issue}`);
    log.write({ model: 'Issue', modelId: issue.slice('issue:'.length), groups: ['team:x'] });
    await listInterval();
    expect(a.socket.users).toEqual([]);
    await a.say('editing');
    await listInterval();
    expect(l.socket.lists).toHaveLength(before);
  });

  it('reads again when the row changed while a check was running', async () => {
    const a = await join(ana);
    await a.say('viewing');
    const l = await join(leo);
    const held = deferred<void>();
    gate = held.promise;
    await l.say('viewing');
    denied.add(`${leo} ${issue}`);
    log.write({ model: 'Issue', modelId: issue.slice('issue:'.length) });
    await settle();
    gate = undefined;
    held.resolve();
    await listInterval();
    expect(l.socket.lists).toEqual([]);
    expect(a.socket.users).toEqual([]);
  });

  it('runs one access check at a time per connection, keeping only the newest message', async () => {
    const a = await join(ana);
    const held = deferred<void>();
    gate = held.promise;
    for (let i = 0; i < 20; i += 1) await a.say(i % 2 === 0 ? 'viewing' : 'editing');
    expect(asked).toHaveLength(1);
    gate = undefined;
    held.resolve();
    await settle();
    expect(asked).toHaveLength(2);
  });

  it(`names at most ${MAX_PRESENCE_USERS} people`, async () => {
    for (let i = 0; i < MAX_PRESENCE_USERS + 1; i += 1) {
      await (await join(randomUUID())).say('viewing');
    }
    const a = await join(ana);
    await a.say('viewing');
    expect(a.socket.users).toHaveLength(MAX_PRESENCE_USERS);
  });

  it('closes a socket that sends a malformed presence message with 1008', async () => {
    const a = await join(ana);
    a.connection.receive(JSON.stringify({ t: 'presence', subject: 'team:x', state: 'viewing' }));
    expect(a.socket.closedWith).toBe(1008);
  });

  const change = (groups: readonly string[]) =>
    log.write({ model: 'Issue', modelId: issue.slice('issue:'.length), groups: [...groups] });

  async function pair() {
    const a = await join(ana);
    const l = await join(leo);
    await a.say('viewing');
    await l.say('viewing');
    await listInterval();
    return { a, l };
  }

  it('asks once for everyone, with one re-check running and one waiting', async () => {
    const { a } = await pair();
    asked = [];
    const held = deferred<void>();
    gate = held.promise;
    for (const group of ['a', 'b', 'c', 'd']) {
      change([group]);
      await settle();
    }
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`${ana},${leo}`);
    gate = undefined;
    held.resolve();
    await listInterval();
    expect(asked).toHaveLength(2);
    expect(a.socket.users).toEqual([{ id: leo, state: 'viewing' }]);
  });

  it('says nothing about a subject while its check fails, and recovers', async () => {
    const { a, l } = await pair();
    const before = a.socket.lists.length;
    failing = true;
    change(['a']);
    await settle();
    await l.say('editing');
    await listInterval();
    expect(a.socket.lists).toHaveLength(before);
    failing = false;
    await settle(10_000);
    // The client repeats its state, and the list is sent again.
    await l.say('editing');
    await listInterval();
    expect(a.socket.users).toEqual([{ id: leo, state: 'editing' }]);
  });

  it('keeps someone present when the check of a repeat fails', async () => {
    const { a, l } = await pair();
    failing = true;
    await l.say('viewing');
    failing = false;
    await a.say('editing');
    await listInterval();
    expect(l.socket.users).toEqual([{ id: ana, state: 'editing' }]);
  });

  it('admits a newcomer to a subject that changes all the time without moving', async () => {
    const a = await join(ana);
    await a.say('viewing');
    change(['workspace']);
    await listInterval();
    const held = deferred<void>();
    gate = held.promise;
    const l = await join(leo);
    await l.say('viewing');
    change(['workspace']);
    await settle();
    gate = undefined;
    held.resolve();
    await listInterval();
    expect(l.socket.users).toEqual([{ id: ana, state: 'viewing' }]);
  });

  it('sends the list again to a page switched away from and back while waiting', async () => {
    const { a, l } = await pair();
    const before = l.socket.lists.length;
    const held = deferred<void>();
    gate = held.promise;
    await l.say('viewing');
    await l.say('viewing', other);
    await l.say('viewing');
    gate = undefined;
    held.resolve();
    await listInterval();
    expect(l.socket.lists).toHaveLength(before + 1);
    expect(a.socket.users).toEqual([{ id: leo, state: 'viewing' }]);
  });

  it(`lets one user be present through ${MAX_PRESENCE_CONNECTIONS_PER_USER} connections`, async () => {
    for (let i = 0; i < MAX_PRESENCE_CONNECTIONS_PER_USER; i += 1) {
      await (await join(leo)).say('viewing');
    }
    asked = [];
    const extra = await join(leo);
    await extra.say('viewing', other);
    expect(asked).toEqual([]);
    expect(extra.socket.lists).toEqual([]);
  });

  it.each([
    ['with', true],
    ['without', false],
  ])(
    're-checks a subject moved away and back, %s a change while nobody was on it',
    async (_case, between) => {
      // A connection that closes during its check, after a change was seen for it.
      const gone = await join(randomUUID());
      const held = deferred<void>();
      gate = held.promise;
      await gone.say('viewing');
      change(['team:x']);
      await settle();
      gone.connection.closed();
      gate = undefined;
      held.resolve();
      await settle();
      if (between) {
        change(['team:y']);
        await settle();
      }
      const { a, l } = await pair();
      denied.add(`${leo} ${issue}`);
      const before = l.socket.lists.length;
      change(['team:x']);
      await settle();
      await a.say('editing');
      await listInterval();
      expect(l.socket.lists).toHaveLength(before);
      expect(a.socket.users).toEqual([]);
    },
  );

  async function viewers(count: number) {
    const joined = [];
    for (let i = 0; i < count; i += 1) {
      const viewer = await join(randomUUID());
      await viewer.say('viewing', contentParent('issue', randomUUID()));
      joined.push(viewer);
    }
    return joined;
  }

  it(`runs at most ${MAX_PRESENCE_CHECKS} access checks at once, and then the rest`, async () => {
    const held = deferred<void>();
    gate = held.promise;
    const joined = await viewers(10);
    expect(asked).toHaveLength(MAX_PRESENCE_CHECKS);
    gate = undefined;
    held.resolve();
    await settle();
    expect(asked).toHaveLength(10);
    expect(joined.map((viewer) => viewer.socket.lists.length)).toEqual(Array(10).fill(1));
  });

  it('keeps a slot until its query ends, and starts none for a check that gave up', async () => {
    const held = deferred<void>();
    gate = held.promise;
    await viewers(MAX_PRESENCE_CHECKS + 2);
    await settle(PRESENCE_CHECK_TIMEOUT_MS);
    expect(asked).toHaveLength(MAX_PRESENCE_CHECKS);
    gate = undefined;
    held.resolve();
    await settle();
    expect(asked).toHaveLength(MAX_PRESENCE_CHECKS);
    const [late] = await viewers(1);
    expect(late?.socket.lists).toHaveLength(1);
  });

  it('admits a newcomer alone on a subject that keeps being written', async () => {
    let held = deferred<void>();
    gate = held.promise;
    const a = await join(ana);
    await a.say('viewing');
    for (let i = 0; i < 6; i += 1) {
      change(['workspace']);
      await settle();
      const answering = held;
      held = deferred<void>();
      gate = held.promise;
      answering.resolve();
      await settle();
    }
    expect(a.socket.users).toEqual([]);
  });
});
