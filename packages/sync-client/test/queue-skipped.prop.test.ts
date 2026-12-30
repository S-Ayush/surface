/**
 * PLAN-022 S6, property (AC-12 client half, E50 to E52): whatever the order of send, ack,
 * response, lost response, removed result, failed save, crash, reload and another tab taking
 * over, every promise of the live session settles at most once and, once the faults stop,
 * exactly once; the server applies no mutation twice; no skip is lost; an acked entry is never
 * rejected; no entry is sent again after its result reached the queue.
 *
 * The oracle is built from what the fake server sent and what the test delivered
 * (`support/skip-queue.ts`), not from the queue's own bookkeeping. Fake timers only.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { SkippedResult } from '@surface/sync-protocol';
import type { MutationOutcome } from '../src/queue.js';
import { propertyParameters } from './support/fc.js';
import { id } from './support/models.js';
import { debugRename, debugTouch } from './support/ops.js';
import type { Dispatched, HeldRequest } from './support/skip-queue.js';
import {
  Harness,
  SKIP_CLIENT,
  debugBulk,
  settleMicrotasks,
  skipsOf,
} from './support/skip-queue.js';

/** A seed no other test uses (PLAN-022 S6). */
const SEED = 22060601;

type Kind = 'bulk' | 'allskip' | 'plain' | 'reject';

type Command =
  | { k: 'dispatch'; kind: Kind; flags: boolean[] }
  | { k: 'flush' }
  | { k: 'deliver' | 'lose'; which: number }
  | { k: 'ack'; count: number }
  | { k: 'tick' }
  | { k: 'evict' }
  | { k: 'failSave' }
  | { k: 'failRequest' }
  | { k: 'crash' }
  | { k: 'takeover' };

const flags = fc.array(fc.boolean(), { minLength: 1, maxLength: 4 });
const command: fc.Arbitrary<Command> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      k: fc.constant('dispatch' as const),
      kind: fc.constantFrom<Kind>('bulk', 'bulk', 'allskip', 'plain', 'reject'),
      flags,
    }),
  },
  { weight: 8, arbitrary: fc.constant({ k: 'flush' as const }) },
  {
    weight: 8,
    arbitrary: fc.record({ k: fc.constant('deliver' as const), which: fc.nat(3) }),
  },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('lose' as const), which: fc.nat(3) }) },
  {
    weight: 6,
    arbitrary: fc.record({ k: fc.constant('ack' as const), count: fc.integer({ min: 1, max: 3 }) }),
  },
  { weight: 3, arbitrary: fc.constant({ k: 'tick' as const }) },
  { weight: 2, arbitrary: fc.constant({ k: 'evict' as const }) },
  { weight: 1, arbitrary: fc.constant({ k: 'failSave' as const }) },
  { weight: 2, arbitrary: fc.constant({ k: 'failRequest' as const }) },
  { weight: 2, arbitrary: fc.constant({ k: 'crash' as const }) },
  { weight: 2, arbitrary: fc.constant({ k: 'takeover' as const }) },
);

/** What the fake server's result for a seq looked like when the test delivered it. */
type Consumed =
  | { kind: 'ok'; skipped: SkippedResult[] | undefined }
  | { kind: 'refused' }
  | { kind: 'forgotten' };

/**
 * The first result of a seq that reached the live queue, and whether its ack was already there
 * at that moment: an ack that comes after a rejection changes nothing, so the oracle must not
 * read the ack when it checks, but when the result was delivered.
 */
interface Seen {
  readonly consumed: Consumed;
  readonly ackedBefore: boolean;
}

interface Tracked {
  readonly kind: Kind;
  readonly input: unknown;
  readonly session: number;
  readonly call: Dispatched;
}

function inputOf(
  kind: Kind,
  flagList: boolean[],
  n: number,
): { op: Parameters<Harness['dispatch']>[0]; input: unknown } {
  switch (kind) {
    case 'bulk':
      // At least one element that is not skipped, so the commit writes a row (and is acked).
      return {
        op: debugBulk,
        input: { updates: [{ n }, ...flagList.map((skip) => ({ n, skip }))] },
      };
    case 'allskip':
      return { op: debugBulk, input: { updates: flagList.map(() => ({ n, skip: true })) } };
    case 'plain':
      return { op: debugTouch, input: { id: id(1 + (n % 5)) } };
    case 'reject':
      return { op: debugRename, input: { id: id(1), title: 'refuse' } };
  }
}

function classify(result: HeldRequest['results'][number]): Consumed {
  if (result.status === 'ok') return { kind: 'ok', skipped: result.skipped };
  return result.error.message === 'Refused.' ? { kind: 'refused' } : { kind: 'forgotten' };
}

/**
 * The outcome a promise must have, from what reached the queue and when the ack did.
 * `plain`: an ack before any result confirms it alone. Otherwise the first result decides.
 */
function expectedOutcome(
  tracked: Tracked,
  seen: Seen | undefined,
  ackNow: boolean,
): MutationOutcome | 'unsettled' | 'rejected-conflict' {
  const { kind } = tracked;
  const skips = kind === 'bulk' || kind === 'allskip';
  if (kind === 'plain' && (seen === undefined ? ackNow : seen.ackedBefore)) {
    return { status: 'confirmed' };
  }
  if (seen === undefined) return 'unsettled';
  const { consumed } = seen;
  if (consumed.kind === 'refused') {
    return { status: 'rejected', error: { code: 'CONFLICT', message: 'Refused.' } };
  }
  if (consumed.kind === 'forgotten') {
    // An ack that was already there proves the server applied it (sync_log rows only exist for
    // a committed seq); one that comes later changes nothing.
    return skips && seen.ackedBefore
      ? { status: 'confirmed', resultLost: true }
      : 'rejected-conflict';
  }
  if (kind === 'plain') return { status: 'confirmed' };
  return { status: 'confirmed', skipped: consumed.skipped ?? [] };
}

describe('skipped results, acks, crashes and takeovers (property)', () => {
  it('settles each promise once, applies nothing twice, loses no skip and never rejects an acked entry', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 40 }), async (commands) => {
        const h = new Harness();
        h.storage.gated = true;
        await h.start();
        const tracked: Tracked[] = [];
        // Per session: the first result to reach the live queue for each seq.
        const consumed = new Map<number, Map<number, Seen>>();
        const answered = new Map<number, Set<number>>();
        const checked = new Set<HeldRequest>();
        let storageLost = false;
        let counter = 0;

        const invariants = () => {
          const live = h.live;
          // Never applied twice, never a gap.
          for (const count of h.server.applied.values()) expect(count).toBeLessThanOrEqual(1);
          expect(h.server.gaps).toBe(0);
          // No entry is sent again after its result reached this queue.
          for (const request of h.server.requests) {
            if (request.session !== live.id || checked.has(request)) continue;
            checked.add(request);
            for (const seq of request.seqs) {
              expect(answered.get(live.id)?.has(seq) ?? false).toBe(false);
            }
          }
          // A layer without an entry, or for an acked one, is a change shown twice or too long.
          const keys = new Set(live.queue.pending.map((p) => `${SKIP_CLIENT}:${p.seq}`));
          for (const mutation of live.queue.mutations) expect(keys.has(mutation.key)).toBe(true);
          for (const view of live.queue.pending) {
            if (view.state === 'acked' && live.acked.has(view.seq)) {
              expect(live.queue.mutations.some((m) => m.key === `${SKIP_CLIENT}:${view.seq}`)).toBe(
                false,
              );
            }
          }
          // Each promise settles at most once, with onResult once before it, and only once the
          // oracle says its result (or, for an operation without skips, its ack) has come.
          for (const item of tracked) {
            expect(item.call.outcomes.length).toBeLessThanOrEqual(1);
            expect(item.call.results.length).toBeLessThanOrEqual(1);
            if (item.call.outcomes.length === 0) continue;
            expect(item.call.events).toEqual(['result', 'settled']);
            if (item.session !== live.id) continue;
            const seq = item.call.seq;
            const seen = consumed.get(item.session)?.get(seq);
            const expected = expectedOutcome(item, seen, live.acked.has(seq));
            expect(expected).not.toBe('unsettled');
            const [outcome] = item.call.outcomes;
            if (expected === 'rejected-conflict') {
              expect(outcome).toMatchObject({ status: 'rejected', error: { code: 'CONFLICT' } });
            } else expect(outcome).toEqual(expected);
            // The skips the queue gave are the ones the server sent, which are the input's.
            if (seen?.consumed.kind === 'ok' && seen.consumed.skipped !== undefined) {
              expect(seen.consumed.skipped).toEqual(skipsOf(item.input));
            }
            // `onResult` heard the same thing as the promise.
            const [heard] = item.call.results;
            if (outcome?.status === 'rejected') expect(heard).toMatchObject({ status: 'rejected' });
            else if (outcome?.status !== 'confirmed') expect.unreachable();
            else if (outcome.resultLost === true) {
              expect(heard).toStrictEqual({ status: 'ok', resultLost: true });
            } else expect(heard).toStrictEqual({ status: 'ok', skipped: outcome.skipped ?? [] });
          }
        };

        /** Hand a held response to the live queue, noting what it carries and the acks so far. */
        const deliver = (request: HeldRequest) => {
          const sessionId = h.live.id;
          const map = consumed.get(sessionId) ?? new Map<number, Seen>();
          consumed.set(sessionId, map);
          const done = answered.get(sessionId) ?? new Set<number>();
          answered.set(sessionId, done);
          for (const result of request.results) {
            if (!map.has(result.seq)) {
              map.set(result.seq, {
                consumed: classify(result),
                ackedBefore: h.live.acked.has(result.seq),
              });
            }
            done.add(result.seq);
          }
          request.deliver();
        };

        const liveHeld = () =>
          h.server.requests.filter(
            (request) => request.session === h.live.id && request.state === 'held',
          );

        const run = async (cmd: Command) => {
          switch (cmd.k) {
            case 'dispatch': {
              counter += 1;
              const { op, input } = inputOf(cmd.kind, cmd.flags, counter);
              const call = h.dispatch(op, input);
              tracked.push({ kind: cmd.kind, input, session: h.live.id, call });
              break;
            }
            case 'flush':
              await h.storage.flush();
              break;
            case 'deliver': {
              const held = liveHeld();
              const request = held[cmd.which % Math.max(held.length, 1)];
              if (request === undefined) break;
              deliver(request);
              break;
            }
            case 'lose': {
              const held = liveHeld();
              held[cmd.which % Math.max(held.length, 1)]?.lose();
              break;
            }
            case 'ack':
              h.deliverAcks(cmd.count);
              break;
            case 'tick':
              h.live.timers.advance(120_000);
              break;
            case 'evict': {
              // The oldest entry whose result has not reached the queue: its stored result is
              // gone when the entry is sent again.
              const seen = consumed.get(h.live.id);
              const next = h.live.queue.pending.find(
                (view) => !(seen?.has(view.seq) ?? false) && view.state !== 'committed',
              );
              if (next !== undefined) h.server.evict(SKIP_CLIENT, next.seq);
              break;
            }
            case 'failSave':
              // The disk is full: this tab goes on in memory, the stored queue stops changing.
              if (!storageLost) {
                storageLost = true;
                h.storage.failNext = true;
              }
              break;
            case 'failRequest':
              h.server.failNext += 1;
              break;
            case 'crash':
            case 'takeover': {
              // After a lost disk the stored queue is stale for good (the app says so, E6).
              if (storageLost) break;
              if (cmd.k === 'takeover') {
                await h.storage.flush();
                await h.live.queue.stop({ release: false });
              } else {
                // Held writes never land; the dead tab's requests never answer.
                h.storage.crash();
                h.live.queue.setOnline(false);
                for (const request of h.server.requests) {
                  if (request.session === h.live.id && request.state === 'held')
                    request.state = 'lost';
                }
              }
              await h.start();
              break;
            }
          }
          await settleMicrotasks(150);
          invariants();
        };

        for (const cmd of commands) await run(cmd);

        // The faults stop: land every write, answer every request, deliver every ack.
        h.server.failNext = 0;
        h.storage.failNext = false;
        await h.storage.flush();
        h.storage.gated = false;
        // A request the landed writes made is first seen here, before any answer: checked now, or
        // the first look would be after its answer and read it as a resend.
        await settleMicrotasks(150);
        invariants();
        for (let round = 0; round < 40 && h.live.queue.pending.length > 0; round += 1) {
          for (const request of liveHeld()) deliver(request);
          // The response is handled in a microtask and an ack at once: let the response go first,
          // so the order the oracle recorded (`ackedBefore`) is the order the queue saw.
          await settleMicrotasks(150);
          h.deliverAcks();
          // Only the retry timer, and only when no request waits: a longer advance would fire
          // the 30 s timeout of a request made in this round and abort it, every round.
          if (liveHeld().length === 0) h.live.timers.runNext();
          await settleMicrotasks(150);
          invariants();
        }

        expect(h.live.queue.pending).toEqual([]);
        expect(h.live.queue.mutations).toEqual([]);

        // Every promise of the live session settled exactly once, as the oracle says.
        for (const item of tracked) {
          if (item.session !== h.live.id) continue;
          expect(item.call.outcomes).toHaveLength(1);
          expect(item.call.results).toHaveLength(1);
        }

        // Exactly once on the server: every stored mutation was applied, once, as dispatched.
        const stored = await h.storage.readQueue();
        const next = stored.clients.find((client) => client.clientId === SKIP_CLIENT)?.nextSeq;
        const lastSeq = h.server.clients.get(SKIP_CLIENT)?.lastSeq ?? 0;
        if (!storageLost) expect(lastSeq).toBe((next ?? 1) - 1);
        for (const [key, count] of h.server.applied) expect(count, key).toBe(1);
        // No mutation was replaced by a later one under the same seq (the dispatched input won).
        for (let seq = 1; seq <= lastSeq; seq += 1) {
          const latest = tracked.filter((item) => item.call.seq === seq).at(-1);
          if (latest === undefined || storageLost) continue;
          const wasRefused = latest.kind === 'reject';
          expect(h.server.appliedCount(SKIP_CLIENT, seq)).toBe(wasRefused ? 0 : 1);
        }
      }),
      propertyParameters({ seed: SEED, numRuns: 400 }),
    );
  });
});
