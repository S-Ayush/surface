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
import type { PresenceAccess } from '../src/sync/presence.js';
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

const access: PresenceAccess = async (userId, subject) => {
  asked.push(`${userId} ${subject}`);
  const answer = !denied.has(`${userId} ${subject}`);
  await gate;
  return answer;
};

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'setTimeout', 'clearTimeout', 'clearInterval', 'Date'],
  });
  log = new FakeLog();
  denied = new Set();
  asked = [];
  gate = undefined;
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
});
