/**
 * A queue against a fake server that models only what PLAN-022 S6 depends on (sync-protocol §4.4,
 * `apps/server/src/sync/client-mutations.ts`), written apart from `queue.ts`: results kept per
 * client up to a limit, a replay of a stored seq, `forgotten()` for an evicted one, an ack for a
 * mutation that logged a row and none for one that logged nothing. Responses are held until the
 * test delivers, loses or abandons them, so every order of ack, response and crash can be made.
 */
import { createRegistry, defineOperation, skippedSchema } from '@surface/operations';
import type { MutateRequest, MutationResult, SkippedResult } from '@surface/sync-protocol';
import { decodeMutateRequest } from '@surface/sync-protocol';
import { z } from 'zod';
import { claimQueue } from '../../src/owner.js';
import { Persistence } from '../../src/persistence.js';
import type { DispatchOptions, MutationOutcome, PendingView, Rejection } from '../../src/queue.js';
import { MutationQueue } from '../../src/queue.js';
import { MemoryStorage } from '../../src/storage/memory.js';
import type { PendingRecord, QueueWrite, SyncStorage } from '../../src/storage/types.js';
import { debugRename, debugTouch } from './ops.js';
import { TEST_MODELS, USER_ID } from './models.js';
import { TEST_SCHEMA_HASH } from './server.js';
import { ManualTimers } from './timers.js';

export const SKIP_CLIENT = '0190f4c4-0000-7000-8000-00000000c11e';

/** An operation that declares `skips`; its handler is the fake server below. */
export const debugBulk = defineOperation({
  domain: 'debug',
  permission: () => true,
  destructive: false,
  internal: true,
  name: 'debug.bulk',
  kind: 'mutation',
  summary: 'Change several debug items',
  description: 'Changes the elements it can and skips the rest. For skip-channel tests.',
  keywords: ['bulk debug', 'skipped elements'],
  input: z.object({
    updates: z
      .array(z.object({ n: z.number().int(), skip: z.boolean().optional() }))
      .min(1)
      .max(250),
  }),
  output: z.object({ updated: z.number().int(), skipped: skippedSchema }),
  examples: [{ updates: [{ n: 1 }] }],
  skips: { inputKey: 'updates' },
});

export const SKIP_OPS = createRegistry([debugBulk, debugTouch, debugRename]);

/** An older registry that no longer knows `debug.bulk` (an operation removed or changed). */
export const OLDER_OPS = createRegistry([debugTouch, debugRename]);

/** The skips a `debug.bulk` input has, as the server reports them (index and code only). */
export function skipsOf(input: unknown): SkippedResult[] {
  const updates = z
    .object({ updates: z.array(z.object({ skip: z.boolean().optional() })) })
    .parse(input).updates;
  return updates.flatMap((element, index) =>
    element.skip === true
      ? [
          {
            index,
            code: 'NOT_FOUND',
            message: `Issue ${index} not found.`,
            path: ['updates', index, 'issue'],
          },
        ]
      : [],
  );
}

/** `debug.bulk` whose first element is -1 is refused, so is `debug.rename` to "refuse". */
/** The first element's `n` that the fake server refuses with `error.issues` (a path to copy). */
export const REFUSED_WITH_ISSUES = -2;

function refuses(op: string, input: unknown): boolean {
  if (op === 'debug.rename') return z.object({ title: z.string() }).parse(input).title === 'refuse';
  if (op === 'debug.bulk') {
    return [-1, REFUSED_WITH_ISSUES].includes(
      z.object({ updates: z.array(z.object({ n: z.number() })) }).parse(input).updates[0]?.n ?? 0,
    );
  }
  return false;
}

/** One request the queue made: the server processed it at once, the response waits. */
export interface HeldRequest {
  readonly seqs: readonly number[];
  readonly results: readonly MutationResult[];
  readonly session: number;
  state: 'held' | 'delivered' | 'lost' | 'abandoned';
  /** Answer it: the queue sees the results. */
  deliver(): void;
  /** The response never arrives (the client times out); the server has processed it. */
  lose(): void;
}

export class SkipServer {
  head = 100;
  /** How many results the server keeps per client (the real one: `KEPT_RESULTS` = 100). */
  keep = 100;
  readonly clients = new Map<string, { lastSeq: number; results: Map<number, MutationResult> }>();
  /** `(clientId, seq)` → how many times the server applied it. */
  readonly applied = new Map<string, number>();
  readonly requests: HeldRequest[] = [];
  /** Acks the server would send: a mutation that logged a row. Not yet delivered to the queue. */
  readonly pendingAcks: { clientId: string; seq: number; syncId: number }[] = [];
  /** Fail the next N requests before they are processed (a 503 from a proxy). */
  failNext = 0;
  gaps = 0;
  /** Deliver each response as soon as it is made. */
  auto = false;
  /** The session (queue instance) whose requests are made now. */
  session = 0;

  /** A stored result the server no longer has (older than `keep`, or unreadable). */
  evict(clientId: string, seq: number): void {
    this.clients.get(clientId)?.results.delete(seq);
  }

  appliedCount(clientId: string, seq: number): number {
    return this.applied.get(`${clientId}:${seq}`) ?? 0;
  }

  readonly fetch = (url: string, init: RequestInit): Promise<Response> => {
    if (!url.endsWith('/sync/mutate')) return Promise.resolve(new Response(null, { status: 204 }));
    if (this.failNext > 0) {
      this.failNext -= 1;
      return Promise.resolve(new Response('bad gateway', { status: 502 }));
    }
    const body: MutateRequest = decodeMutateRequest(
      JSON.parse(typeof init.body === 'string' ? init.body : '{}'),
    );
    const results: MutationResult[] = [];
    for (const mutation of body.mutations) {
      const client = this.clients.get(body.clientId) ?? {
        lastSeq: 0,
        results: new Map<number, MutationResult>(),
      };
      this.clients.set(body.clientId, client);
      if (mutation.seq <= client.lastSeq) {
        // The replay: the stored result, or `forgotten()` (client-mutations.ts).
        results.push(
          client.results.get(mutation.seq) ?? {
            seq: mutation.seq,
            status: 'error',
            error: {
              code: 'CONFLICT',
              message: `Change ${mutation.seq} was already processed and its result is no longer kept.`,
            },
          },
        );
        continue;
      }
      if (mutation.seq > client.lastSeq + 1) {
        this.gaps += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: false,
              error: {
                code: 'SEQ_GAP',
                message: 'gap',
                correlationId: 'c',
                lastSeq: client.lastSeq,
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      client.lastSeq = mutation.seq;
      let result: MutationResult;
      if (refuses(mutation.op, mutation.input)) {
        // A rejection rolls back to its savepoint: no log row, so no ack (executeSynced).
        result = {
          seq: mutation.seq,
          status: 'error',
          error: {
            code: 'CONFLICT',
            message: 'Refused.',
            ...(withIssues(mutation.op, mutation.input)
              ? { issues: [{ path: ['updates', 0, 'n'], message: 'Too small.' }] }
              : {}),
          },
        };
      } else {
        const key = `${body.clientId}:${mutation.seq}`;
        this.applied.set(key, (this.applied.get(key) ?? 0) + 1);
        const skipped = mutation.op === 'debug.bulk' ? skipsOf(mutation.input) : undefined;
        const bulkInput = mutation.op === 'debug.bulk' ? mutation.input : undefined;
        const everyElementSkipped =
          bulkInput !== undefined && skipped?.length === elementCount(bulkInput);
        if (everyElementSkipped) {
          // Nothing written: no `sync_log` row, no ack; confirmed at the visible head.
          result = { seq: mutation.seq, status: 'ok', lastSyncId: this.head, skipped };
        } else {
          this.head += 1;
          this.pendingAcks.push({ clientId: body.clientId, seq: mutation.seq, syncId: this.head });
          result = {
            seq: mutation.seq,
            status: 'ok',
            lastSyncId: this.head,
            ...(skipped === undefined ? {} : { skipped }),
          };
        }
      }
      client.results.set(mutation.seq, result);
      client.results.delete(mutation.seq - this.keep);
      results.push(result);
    }
    return new Promise<Response>((resolve, reject) => {
      const held: HeldRequest = {
        seqs: body.mutations.map((m) => m.seq),
        results,
        session: this.session,
        state: 'held',
        deliver: () => {
          if (held.state !== 'held') return;
          held.state = 'delivered';
          resolve(
            new Response(JSON.stringify({ results }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        },
        lose: () => {
          if (held.state !== 'held') return;
          held.state = 'lost';
          reject(new TypeError('network error'));
        },
      };
      init.signal?.addEventListener('abort', () => {
        if (held.state === 'held') held.state = 'lost';
        reject(new DOMException('aborted', 'AbortError'));
      });
      this.requests.push(held);
      if (this.auto) held.deliver();
    });
  };
}

function withIssues(op: string, input: unknown): boolean {
  return (
    op === 'debug.bulk' &&
    z.object({ updates: z.array(z.object({ n: z.number() })) }).parse(input).updates[0]?.n ===
      REFUSED_WITH_ISSUES
  );
}

function elementCount(input: unknown): number {
  return z.object({ updates: z.array(z.unknown()) }).parse(input).updates.length;
}

/**
 * A storage whose queue writes land only when the test lets them: a crash before a save drops it,
 * a failing disk rejects it. Everything else is the memory storage.
 */
export class GatedStorage extends MemoryStorage {
  gated = false;
  failNext = false;
  readonly held: { write: QueueWrite; run: () => Promise<void>; fail: () => void }[] = [];

  override writeQueue(write: QueueWrite): Promise<void> {
    if (!this.gated) return super.writeQueue(write);
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('disk full'));
    }
    return new Promise<void>((resolve, reject) => {
      this.held.push({
        write,
        run: () => super.writeQueue(write).then(resolve, reject),
        fail: () => reject(new Error('disk full')),
      });
    });
  }

  /**
   * Let every held write land, in order. The queue chains its writes, so the next one is held
   * only a few microtasks after the last landed: look again before saying nothing is left.
   */
  async flush(): Promise<void> {
    for (let quiet = 0; quiet < 2;) {
      await settleMicrotasks(50);
      const next = this.held.shift();
      if (next === undefined) quiet += 1;
      else {
        quiet = 0;
        await next.run();
      }
    }
  }

  /** The tab died: held writes never land. */
  crash(): void {
    this.held.length = 0;
  }
}

export interface Replica {
  head: number;
}

export interface Session {
  readonly queue: MutationQueue;
  readonly timers: ManualTimers;
  readonly persistence: Persistence;
  readonly id: number;
  /** Rebuilds of the overlay, and the layers showing now. */
  rebuilds: number;
  rejections: string[];
  /** The whole rejection reports `onRejected` was given. */
  reports: Rejection[];
  /** Acks delivered to this session. */
  readonly acked: Set<number>;
}

export interface Dispatched {
  readonly seq: number;
  readonly outcomes: MutationOutcome[];
  readonly results: unknown[];
  /** Order of events: 'result' then 'settled' once each. */
  readonly events: string[];
}

export class Harness {
  readonly server = new SkipServer();
  readonly storage = new GatedStorage(TEST_MODELS.map((m) => m.name));
  readonly replica: Replica = { head: 100 };
  readonly sessions: Session[] = [];
  #owner = 0;
  /** The storage the queue writes: `storage`, unless a test runs it on another backend. */
  readonly #backing: SyncStorage;

  constructor(backing?: SyncStorage) {
    this.#backing = backing ?? this.storage;
  }

  get live(): Session {
    const session = this.sessions.at(-1);
    if (session === undefined) throw new Error('no session started');
    return session;
  }

  /** Start (or restart) a tab: claims the stored queue, which fences the previous one. */
  async start(
    options: { registry?: typeof SKIP_OPS; onRebuild?: () => void } = {},
  ): Promise<Session> {
    this.#owner += 1;
    const id = this.#owner;
    this.server.session = id;
    const timers = new ManualTimers();
    const persistence = new Persistence(this.#backing, undefined);
    const ownership = await claimQueue({
      persistence,
      replica: 'skip',
      locks: undefined,
      fresh: SKIP_CLIENT,
      owner: `tab-${id}`,
      clock: () => 0,
      timers,
      onLost: () => undefined,
      isIdle: () => true,
      onAdopt: () => false,
    });
    const session: Session = {
      timers,
      persistence,
      id,
      rebuilds: 0,
      rejections: [],
      reports: [],
      acked: new Set(),
      queue: new MutationQueue(ownership, persistence, {
        fetch: this.server.fetch,
        baseUrl: 'http://surface.test',
        userId: USER_ID,
        schemaHash: TEST_SCHEMA_HASH,
        registry: options.registry ?? SKIP_OPS,
        timers,
        random: () => 0,
        clock: () => 0,
        replicaAt: () => this.replica.head,
        onPush: () => undefined,
        onRebuild: () => {
          session.rebuilds += 1;
          options.onRebuild?.();
        },
        onRejected: (rejection) => {
          session.rejections.push(rejection.code);
          session.reports.push(rejection);
        },
        onOutdated: () => undefined,
        onUnauthenticated: () => undefined,
        onFenced: () => undefined,
        csrfToken: () => undefined,
      }),
    };
    this.sessions.push(session);
    session.queue.setOnline(true);
    return session;
  }

  /** Dispatch and track its promise and `onResult`. */
  dispatch(
    op: Parameters<MutationQueue['dispatch']>[0],
    input: unknown,
    extra: DispatchOptions = {},
  ): Dispatched {
    const tracked: Dispatched = { seq: -1, outcomes: [], results: [], events: [] };
    const outcome = this.live.queue.dispatch(op, input, {
      ...extra,
      onQueued: (key) => {
        (tracked as { seq: number }).seq = key.seq;
        extra.onQueued?.({ ...key, clientId: SKIP_CLIENT });
      },
      onResult: (result) => {
        tracked.results.push(result);
        tracked.events.push('result');
        extra.onResult?.(result);
      },
    });
    void outcome.then((o) => {
      tracked.outcomes.push(o);
      tracked.events.push('settled');
    });
    return tracked;
  }

  /**
   * What the replica's delta stream does: it reaches the server's head, and the acks of the
   * mutations that logged a row arrive with it (`count` of them, oldest first, or all).
   */
  deliverAcks(count = Number.POSITIVE_INFINITY): Session {
    const session = this.live;
    const acks = this.server.pendingAcks.splice(0, count);
    // The replica is at the last delivered ack, or at the head when every ack is delivered.
    const last = acks.at(-1);
    this.replica.head =
      count === Number.POSITIVE_INFINITY || last === undefined
        ? this.server.head
        : Math.max(this.replica.head, last.syncId);
    for (const ack of acks) {
      if (ack.clientId === session.queue.clientId) session.acked.add(ack.seq);
    }
    session.queue.confirm(
      this.replica.head,
      acks.map(({ clientId, seq }) => ({ clientId, seq })),
    );
    // The store rebuilds the overlay after a confirmation (`#confirm`).
    return session;
  }

  /** The records now in storage, as another tab would read them. */
  async stored(): Promise<readonly PendingRecord[]> {
    return (await this.#backing.readQueue()).pending;
  }

  pendingOf(session = this.live): readonly PendingView[] {
    return session.queue.pending;
  }
}

/** Let promise callbacks (the queue's storage writes and sends) run. */
export async function settleMicrotasks(turns = 30): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}
