/**
 * The client sync store: owns the pool, the replica storage, the start-up
 * sequence (SPEC-002 §3.1–3.2), the live connection with delta apply (§3.4,
 * §3.6), and local mutations: `dispatch`, the queue and the overlay (§3.3,
 * §3.5, PLAN-002 S8).
 *
 * With an Issue model, it loads issues partially (SPEC-011 §5.7, PLAN-011 S4c): the socket names
 * the public teams this tab follows, and `subscriptions.ts` loads, keeps and removes their rows.
 * Content models (comments, history) load per issue (SPEC-011 §5.3, §5.4, PLAN-011 S5b):
 * `content.ts` hydrates and pages them in, and a content mutation waits for its issue first.
 *
 * Once ready, the store connects the socket and applies each `deltas`
 * message to the pool at once, then persists it as one storage write. Storage
 * writes, starts and resyncs run one at a time, in order. Each message also
 * confirms the mutations it covers, and the overlay is rebuilt in the same
 * MobX batch, so a view never sees a change twice or not at all.
 */
import type { ClientRefResolver } from '@surface/domain';
import type { ModelDef, ModelRow } from '@surface/domain/model';
import type {
  AnyOperation,
  ContentParentRef,
  InputOf,
  InverseRead,
  OperationRegistry,
} from '@surface/operations';
import { registry as defaultRegistry } from '@surface/operations';
import type { DeltasMessage, ResyncMessage, SyncGroup } from '@surface/sync-protocol';
import {
  ProtocolError,
  SESSION_PATH,
  SOCKET_PATH,
  computeSchemaHash,
  encodeSocketConnectParams,
  CONTENT_PARENT_MODELS,
  splitParent,
} from '@surface/sync-protocol';
import type { IObservableValue } from 'mobx';
import { observable, reaction, runInAction } from 'mobx';
import type { BaseChange } from './pool.js';
import type { PartialLoading, PartialRules } from './partial.js';
import { ON_DEMAND_LIMIT, fetchPartial, partialRules } from './partial.js';
import type { TeamLoadState } from './subscriptions.js';
import { TeamSubscriptions } from './subscriptions.js';
import type { BootstrapProgress, FetchLike } from './bootstrap.js';
import { ClientOutdatedError, bootstrap } from './bootstrap.js';
import type { ContentHandle, ContentLoadState, ContentPeek } from './content.js';
import {
  CONTENT_CACHE_LIMIT,
  ContentHydration,
  ContentLoadFailedError,
  ContentUnavailableError,
  contentModels,
  fetchContent,
} from './content.js';
import type { AppliedPacket } from './deltas.js';
import { planDeltas } from './deltas.js';
import type { HydrateResult } from './hydrate.js';
import { hydrate } from './hydrate.js';
import type { LockMode, ReplicaLocks } from './locks.js';
import { replicaLockName, webLocks } from './locks.js';
import { documentVisibility, PresenceClient } from './presence.js';
import type { PresenceHandle, PresenceSubject, PresenceUser } from './presence.js';
import { PrefetchScheduler } from './prefetch.js';
import { OverlayEngine } from './overlay.js';
import type { QueueOwnership } from './owner.js';
import { claimQueue } from './owner.js';
import { Persistence } from './persistence.js';
import type { ReadonlyPool } from './pool.js';
import { ObjectPool } from './pool.js';
import type {
  DispatchOptions,
  MutationOutcome,
  PendingView,
  Rejection,
  ReviseResult,
} from './queue.js';
import { InvalidInputError, MutationQueue } from './queue.js';
import { createClientRefResolver, poolRefSource } from './refs.js';
import type { StorageConnector } from './storage/open.js';
import { deleteReplicaDatabase, openStorage, replicaName } from './storage/open.js';
import type { ReplicaBytes } from './storage/types.js';
import { QueueFencedError } from './storage/types.js';
import type { ConnectionState, OnlineSource, SocketFactory, Timers, Verdict } from './socket.js';
import { SyncSocket, globalTimers, socketUrl, webSocketFactory, windowOnline } from './socket.js';
import { browserCsrfToken } from './csrf.js';
import { randomUuid } from './uuid.js';

/** `outdated`: the server runs another schema; the page must reload (E7). */
export type SyncStatus = 'idle' | 'hydrating' | 'bootstrapping' | 'ready' | 'failed' | 'outdated';

/** How the live connection is made. Every member has a browser default. */
export interface ConnectionOptions {
  /** Defaults to the browser WebSocket at `baseUrl`. */
  readonly socket?: SocketFactory;
  readonly timers?: Timers;
  /** For backoff jitter; defaults to `Math.random`. */
  readonly random?: () => number;
  /** Defaults to the window `online` event. */
  readonly online?: OnlineSource;
}

export interface SyncStoreOptions {
  readonly models: readonly ModelDef[];
  readonly workspaceId: string;
  readonly userId: string;
  readonly fetch: FetchLike;
  /** Server origin and base path; `''` (default) for same-origin. */
  readonly baseUrl?: string;
  /** How to open the replica; defaults to IndexedDB in a worker with a memory fallback. */
  readonly connectStorage?: StorageConnector;
  /** Models whose `D` deltas `seenDeleted` remembers; defaults to `REMEMBERED_DELETES`. */
  readonly rememberDeletes?: readonly string[];
  /** How `destroy` deletes the replica database by name; defaults to `indexedDB.deleteDatabase`. */
  readonly deleteStorage?: (name: string) => Promise<void>;
  /**
   * Cross-tab locks; defaults to `navigator.locks` where available (see
   * `locks.ts`). `null`: none, as on a plain-HTTP origin.
   */
  readonly locks?: ReplicaLocks | null;
  readonly chunkSize?: number;
  readonly connection?: ConnectionOptions;
  /**
   * The client id of this store's first new mutation queue (E5); defaults to a
   * fresh UUID. For tests: it must never have been used before, or the server
   * takes seq 1 for a resend. Later starts (after `close`) always use a fresh
   * id, and a start that adopts a queue left by a closed tab keeps that id.
   */
  readonly clientId?: string;
  /** Close code 4001: the session was revoked; send the user to login (E10). */
  readonly onSessionRevoked?: () => void;
  /**
   * The CSRF token sent with each mutate request (SPEC-001 §6.1); read again
   * for every request. Defaults to the page's `surface_csrf` cookie.
   */
  readonly csrfToken?: () => string | undefined;
  /** Operations that pending mutations name; defaults to every operation. */
  readonly operations?: OperationRegistry;
  /** The server rejected a mutation; its effect is gone (SPEC-002 §3.5): show a toast. */
  readonly onRejected?: (rejection: Rejection) => void;
  /** The server runs a newer schema (`CLIENT_OUTDATED`): show the reload banner (E7). */
  readonly onOutdated?: () => void;
  /** Epoch ms, for mutation timestamps and queue leases; defaults to `Date.now`. */
  readonly clock?: () => number;
  /**
   * Partial issue loading (SPEC-011 §5.7): the team, membership and Issue models. Defaults to
   * Team, TeamMembership and Issue when the models include Issue; `null` turns it off.
   */
  readonly partial?: PartialLoading | null;
  /** On-demand teams kept at most; defaults to 5 (SPEC-011 §5.7). For tests. */
  readonly onDemandLimit?: number;
  /** Hydrated issues the replica keeps at most; defaults to 2,000 (SPEC-011 §5.4, Q11). For tests. */
  readonly contentCacheLimit?: number;
}

/** How long the "is the server up?" probe waits for an answer (sync-protocol.md §4.3). */
const PROBE_TIMEOUT_MS = 10_000;

/** Rejections kept for the inspector (SPEC-002 §5.4). */
const RECENT_REJECTIONS = 20;
/** Applied packets kept for the inspector (SPEC-002 §5.4). */
export const RECENT_PACKETS = 50;

/** Models whose deletes `seenDeleted` remembers: the statuses a queued change may name (E1). */
export const REMEMBERED_DELETES: readonly string[] = ['WorkflowStatus'];

/** A row a `D` delta removed, as the replica held it before. */
export interface DeletedRow {
  readonly id: string;
  readonly name?: string;
  readonly teamId?: string;
}

/** An applied delta packet, for the inspector: what changed, not the row (SPEC-002 §5.4). */
export interface PacketView extends AppliedPacket {
  /** Epoch ms when it was applied. */
  readonly appliedAt: number;
}

/** This tab's most recent confirmed mutation and how long it took (SPEC-002 §5.4 server lag). */
export interface RoundTrip {
  readonly op: string;
  readonly seq: number;
  readonly ms: number;
}
/** Another tab took over this tab's queue while it had work in it. */
const QUEUE_LOST = new QueueFencedError().message;

/** Rejected deliveries of one message before the store re-bootstraps instead. */
const REJECTED_MESSAGE_LIMIT = 3;

/** Per-issue content (SPEC-011 §5.3, §5.4): `store.content`. */
export interface ContentAccess {
  /**
   * Page an issue's content in from the replica, or fetch it; it stays live while the handle is
   * held. Opening an issue of a public team the user isn't a member of subscribes that team.
   */
  open(issueId: string): ContentHandle;
  /** Whether the issue's content can be shown. Observable. */
  state(issueId: string): ContentLoadState;
  /** The issue's content rows in memory, per content model, by id. Observable. */
  rows(issueId: string): Readonly<Record<string, readonly ModelRow[]>>;
  /**
   * Fetch and store these issues' content now, so opening them reads the replica (SPEC-011 §5.4):
   * issues held, of subscribed teams, not hydrated yet; 50 per request, 4 requests in flight.
   */
  prefetch(issueIds: readonly string[]): void;
  /**
   * A view (`slot`) shows these issues, in order: the first `limit` (50) are prefetched once they
   * stay for 200 ms. A later call for the slot replaces a pending one; an empty list cancels it.
   */
  prefetchList(slot: string, issueIds: readonly string[], limit?: number): void;
  /** The pointer rests on an issue: prefetched after 150 ms. Call the result when it leaves. */
  prefetchOnHover(issueId: string): () => void;
  /**
   * The issue's content read once from the server, stored nowhere (PLAN-012 S4b): the read-only
   * view of an archived or deleted issue, which the replica doesn't hold.
   */
  peek(issueId: string): Promise<ContentPeek>;
}

/** Where the replica position stands after a start or resync. */
export interface ReplicaPosition {
  readonly lastSyncId: number;
  readonly groups: readonly SyncGroup[];
  /** The generation deltas are written to (PLAN-002 S7); `undefined` if storage failed. */
  readonly generation: string | undefined;
}

/** One recorded dispatch: told how it ended (`undefined`: it was never queued, or failed). */
export interface RecordedAction {
  settle(outcome: MutationOutcome | undefined): void;
}

/** The undo stack's side of `setActionRecorder`. `read` is the store before the dispatch. */
export interface ActionRecorder {
  begin(op: AnyOperation, input: unknown, read: InverseRead): RecordedAction | undefined;
  /** The replica is being replaced by a resync. */
  reset?(): void;
}

export class SyncStore {
  readonly #pool: ObjectPool;
  readonly schemaHash: string;
  readonly #options: SyncStoreOptions;
  readonly #replica: string;
  readonly #locks: ReplicaLocks | undefined;
  readonly #status: IObservableValue<SyncStatus> = observable.box('idle');
  readonly #progress: IObservableValue<BootstrapProgress | undefined> = observable.box(undefined, {
    deep: false,
  });
  readonly #position: IObservableValue<ReplicaPosition | undefined> = observable.box(undefined, {
    deep: false,
  });
  readonly #persistence: IObservableValue<Persistence | undefined> = observable.box(undefined, {
    deep: false,
  });
  /** `start` and `resync` run one at a time, in call order. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Aborted by `close`, which stops whatever is running. */
  #abort = new AbortController();
  readonly #socket: SyncSocket;
  /** A resync failed; it runs again as soon as the server is reachable. */
  #resyncPending = false;
  /** How the running store started; `undefined` until started and after `close`. */
  #started: 'warm' | 'cold' | undefined;
  /** The same message rejected on reconnect after reconnect, at one position. */
  #rejected: { at: number; count: number } | undefined;
  readonly #error = observable.box<string | undefined>(undefined);
  readonly #overlay: OverlayEngine;
  #recorder: ActionRecorder | undefined;
  readonly #refs: ClientRefResolver;
  /** The queue this tab owns; set by a start, cleared by `close`. */
  readonly #mutations: IObservableValue<MutationQueue | undefined> = observable.box(undefined, {
    deep: false,
  });
  readonly #rejections = observable.array<Rejection>([], { deep: false });
  /** Newest first. */
  readonly #packets = observable.array<PacketView>([], { deep: false });
  /** Rows of `REMEMBERED_DELETES` models a `D` delta removed this session, by model and id. */
  readonly #seenDeleted = new Map<string, Map<string, DeletedRow>>();
  readonly #roundTrip = observable.box<RoundTrip | undefined>(undefined, { deep: false });
  /**
   * The id a new queue gets if no queue is adopted. Never reused once a start
   * may have sent under it: a new queue starts at seq 1, and the server would
   * answer a reused `(clientId, seq)` with the old result (review B1).
   */
  #freshClientId: string;
  /** This tab's queue-owner token (see `owner.ts`). */
  readonly #tab = randomUuid();
  /** Another tab took this tab's queue (with work in it) over: failed until a new start. */
  #lost = false;
  readonly #rules: PartialRules | undefined;
  readonly #teams: TeamSubscriptions | undefined;
  readonly #content: ContentHydration;
  readonly #presence: PresenceClient;
  readonly #prefetch: PrefetchScheduler;
  /**
   * Content dispatches wait for their issue in call order (SPEC-011 §5.3 step 6): a later
   * dispatch, content or not, takes its seq after them.
   */
  #chain: Promise<unknown> = Promise.resolve();
  #chained = 0;

  constructor(options: SyncStoreOptions) {
    this.#options = options;
    this.#pool = new ObjectPool(options.models);
    this.schemaHash = computeSchemaHash(options.models);
    this.#replica = replicaName(options.workspaceId, options.userId);
    this.#locks = options.locks === null ? undefined : (options.locks ?? webLocks());
    this.#freshClientId = options.clientId ?? randomUuid();
    this.#refs = createClientRefResolver(poolRefSource(this.#pool), () => options.userId);
    this.#overlay = new OverlayEngine(this.#pool, () => options.userId);
    this.#rules = partialRules(options.models, options.partial);
    this.#teams = this.#rules && this.#subscriptions(this.#rules);
    this.#content = this.#contentHydration();
    this.#prefetch = new PrefetchScheduler(this.#timers, (ids) => this.#content.prefetch(ids));
    const connection = options.connection ?? {};
    const online = connection.online ?? windowOnline();
    this.#presence = new PresenceClient({
      send: (message) => this.#socket.send(message),
      online: () => this.#socket.state === 'online',
      holds: (subject) => this.#holdsSubject(subject),
      timers: this.#timers,
      visibility: documentVisibility(),
    });
    this.#socket = new SyncSocket({
      url: () =>
        socketUrl(
          options.baseUrl ?? '',
          SOCKET_PATH,
          encodeSocketConnectParams({
            since: this.#position.get()?.lastSyncId ?? 0,
            clientId: this.clientId,
            userId: this.#options.userId,
            schemaHash: this.schemaHash,
            // v0.8: always named with partial loading, so the server acks (SPEC-011 §5.7).
            ...(this.#teams ? { teams: this.#teams.dialTeams() } : {}),
          }),
        ),
      factory: connection.socket ?? webSocketFactory,
      onMessage: (message) => this.#receive(message),
      onSubscription: (message) => {
        if (this.status === 'ready') this.#teams?.onAck(message);
      },
      onPresence: (message) => this.#presence.receive(message),
      onRevoked: () => options.onSessionRevoked?.(),
      onOpen: () => {
        this.#presence.connected();
        if (this.#resyncPending) this.#resyncFromServer();
      },
      ...(connection.timers ? { timers: connection.timers } : {}),
      ...(connection.random ? { random: connection.random } : {}),
      ...(online ? { online } : {}),
      ...(options.clock ? { clock: options.clock } : {}),
      probe: () => this.#serverAnswers(),
    });
    // SPEC-002 §3.6: queue while offline; send once connected on a usable replica.
    reaction(
      () => this.connection === 'online' && this.status === 'ready' && this.#mutations.get(),
      (queue) => {
        if (queue) queue.setOnline(true);
      },
    );
    reaction(
      () => this.connection === 'online',
      (online) => {
        if (!online) this.#mutations.get()?.setOnline(false);
      },
    );
  }

  /**
   * The id this tab sends mutations and connects under: its queue's, once a
   * start has claimed one (an adopted queue keeps its id). Observable.
   */
  get clientId(): string {
    return this.#mutations.get()?.clientId ?? this.#freshClientId;
  }

  /** Resolves references (`ENG`, `me`, a status name) against the replica (SPEC-003 §4). */
  get refs(): ClientRefResolver {
    return this.#refs;
  }

  /** Mutations not yet confirmed, in seq order, for the offline badge and inspector. Observable. */
  get pending(): readonly PendingView[] {
    return this.#mutations.get()?.pending ?? [];
  }

  /** The most recent rejections, newest last, for the inspector. Observable. */
  get rejections(): readonly Rejection[] {
    return this.#rejections;
  }

  /**
   * The store as it is right now, read-only: base plus every pending mutation. `inverse()` reads
   * its pre-state from it (SPEC-022 §4.3); the undo stack takes it once, before the first chunk of
   * an action is dispatched. Valid until the next dispatch or rebuild.
   */
  readView(): InverseRead {
    return this.#overlay.view();
  }

  /**
   * Run a mutation locally and queue it for the server (SPEC-002 §3.3). The
   * input is validated first (`InvalidInputError`, nothing queued); then its
   * `optimistic()` effect shows before this returns. An `optimistic()` that
   * throws `OptimisticRefusal` (the replica already shows the server would
   * refuse) makes this throw it, with nothing queued. The promise settles when
   * the server's change reaches the replica (`confirmed`) or the server
   * rejects it (`rejected`, effect rolled back). It stays pending if the store
   * closes first: the mutation stays queued and the next start sends it.
   *
   * A content mutation whose issue isn't paged in, and any dispatch behind one,
   * runs after the wait (SPEC-011 §5.3 step 6): what would throw then (a
   * refusal, `ContentUnavailableError`, `ContentLoadFailedError`) rejects the
   * promise instead, with nothing queued and no seq used.
   */
  dispatch<Op extends AnyOperation>(
    op: Op,
    input: InputOf<Op>,
    options?: DispatchOptions,
  ): Promise<MutationOutcome> {
    const recorded =
      options?.unrecorded === true || op.inverse === undefined
        ? undefined
        : this.#recorder?.begin(op, input, this.readView());
    if (recorded === undefined) return this.#dispatch(op, input, options);
    let outcome: Promise<MutationOutcome>;
    try {
      outcome = this.#dispatch(op, input, options);
    } catch (error) {
      recorded.settle(undefined);
      throw error;
    }
    void outcome.then(
      (result) => {
        recorded.settle(result);
      },
      () => {
        recorded.settle(undefined);
      },
    );
    return outcome;
  }

  /**
   * Tells `recorder` of every dispatch of an operation that declares `inverse`, before its
   * optimistic effect shows (SPEC-022 §4.3): the undo stack's way in. One recorder at a time.
   */
  /**
   * Changes or withdraws (`null`) a mutation that was never sent, by the `localKey` `onQueued`
   * gave (SPEC-022 §4.3). `refused` when it can't be, or there is no queue.
   */
  revise(localKey: string, input: unknown): Promise<ReviseResult> {
    return this.#mutations.get()?.revise(localKey, input) ?? Promise.resolve('refused');
  }

  setActionRecorder(recorder: ActionRecorder | undefined): void {
    this.#recorder = recorder;
  }

  #dispatch<Op extends AnyOperation>(
    op: Op,
    input: InputOf<Op>,
    options?: DispatchOptions,
  ): Promise<MutationOutcome> {
    const queue = this.#usableQueue();
    const parent = this.#contentParentOf(op, input);
    if (this.#chained === 0 && (parent === undefined || this.#content.readyFor(parent))) {
      return queue.dispatch(op, input, options);
    }
    // SPEC-011 §5.3 step 6: hydrate and page the issue in before `optimistic` runs and before the
    // seq is taken; later dispatches queue behind, so seqs keep the call order.
    this.#chained += 1;
    const run = this.#chain.then(async () => {
      if (parent !== undefined) {
        const result = await this.#content.ensure(parent);
        if (result === 'unavailable') throw new ContentUnavailableError();
        if (result === 'failed') throw new ContentLoadFailedError(this.#content.describe(parent));
      }
      return { outcome: this.#usableQueue().dispatch(op, input, options) };
    });
    const settled = run.finally(() => {
      this.#chained -= 1;
    });
    this.#chain = settled.catch(() => undefined);
    // Wrapped, so the chain waits for the seq, not for the server's answer.
    return settled.then(({ outcome }) => outcome);
  }

  /** The queue a dispatch goes to, or why there is none. */
  #usableQueue(): MutationQueue {
    const queue = this.#mutations.get();
    if (this.status === 'outdated') {
      throw new Error('Surface was updated. Reload the page to keep working.');
    }
    if (this.#lost) throw new Error(QUEUE_LOST);
    if (queue === undefined || queue.stopped) {
      throw new Error(
        'Changes cannot be saved yet. Wait for the workspace to load, then try again.',
      );
    }
    return queue;
  }

  /** The content parent a mutation names, from its validated input (`InvalidInputError` first). */
  #contentParentOf<Op extends AnyOperation>(
    op: Op,
    input: InputOf<Op>,
  ): ContentParentRef | undefined {
    if (op.kind !== 'mutation' || op.contentParent === undefined) return undefined;
    const parsed = op.input.safeParse(input);
    if (!parsed.success) throw new InvalidInputError(op.name, parsed.error.issues);
    return op.contentParent(parsed.data);
  }

  /** Who else is on a page, and announcing this tab's (SPEC-045 §5.2). `users` is observable. */
  get presence(): {
    open(subject: PresenceSubject): PresenceHandle;
    users(subject: PresenceSubject): readonly PresenceUser[];
  } {
    const presence = this.#presence;
    return {
      open: (subject) => presence.open(subject),
      users: (subject) => presence.users(subject),
    };
  }

  /** Whether the replica shows a presence subject's row, not deleted. */
  #holdsSubject(subject: PresenceSubject): boolean {
    const { kind, id } = splitParent(subject);
    const model = CONTENT_PARENT_MODELS[kind];
    if (!this.#options.models.some((def) => def.name === model)) return false;
    const row = this.#pool.get(model, id);
    return row !== undefined && !row['deletedAt'];
  }

  /** Per-issue content: open, read and watch it (SPEC-011 §5.3, §5.4). */
  get content(): ContentAccess {
    const content = this.#content;
    return {
      open: (issueId) => content.open(issueId),
      state: (issueId) => content.state(issueId),
      rows: (issueId) => content.rows(issueId),
      prefetch: (issueIds) => content.prefetch(issueIds),
      prefetchList: (slot, issueIds, limit) => this.#prefetch.list(slot, issueIds, limit),
      prefetchOnHover: (issueId) => this.#prefetch.hover(issueId),
      peek: (issueId) => content.peek(issueId),
    };
  }

  /** The models this store syncs, by name (for the inspector's row counts). */
  get modelNames(): readonly string[] {
    return this.#options.models.map((model) => model.name);
  }

  /** The replica, for views to read (ADR-0015). Reactive. */
  get pool(): ReadonlyPool {
    return this.#pool;
  }

  /** Observable. */
  get status(): SyncStatus {
    return this.#status.get();
  }

  /** Cold-start progress (rows / total), for the progress bar. Observable. */
  get progress(): BootstrapProgress | undefined {
    return this.#progress.get();
  }

  /** Observable. */
  get position(): ReplicaPosition | undefined {
    return this.#position.get();
  }

  /** False when changes won't survive a reload (E6). Observable. */
  get persistent(): boolean {
    return this.#persistence.get()?.persistent ?? false;
  }

  /** Why the replica isn't saved offline, for the warning banner. Observable. */
  get storageWarning(): string | undefined {
    return this.#persistence.get()?.warning;
  }

  /** Why the last start or resync failed, for the inspector (SPEC-002 §5.4). Observable. */
  get error(): string | undefined {
    return this.#error.get();
  }

  /**
   * Another tab took this tab's unsent changes over (lease mode): nothing this store dispatched
   * before will be answered here, and nothing more can be sent until a reload. Unlike a failed
   * resync, which retries, this stays. Observable.
   */
  get queueLost(): boolean {
    return this.status === 'failed' && this.error === QUEUE_LOST;
  }

  /** The live connection, for the offline indicator. Observable. */
  get connection(): ConnectionState {
    return this.#socket.state;
  }

  /** Epoch ms when `connection` last changed. Observable. */
  get connectionSince(): number {
    return this.#socket.since;
  }

  /**
   * Epoch ms since the connection has been trying to get back online;
   * `undefined` while online or stopped ("Reconnecting > 5 s"). Observable.
   */
  get reconnectingSince(): number | undefined {
    return this.#socket.reconnectingSince;
  }

  /**
   * The server answers plain HTTP but connection attempts keep failing
   * before they open, as when a proxy refuses WebSocket upgrades (SPEC-005
   * §8, sync-protocol.md §4.3). Observable.
   */
  get liveUpdatesUnavailable(): boolean {
    return this.#socket.liveUpdatesUnavailable;
  }

  /** The last applied delta packets, newest first, for the inspector. Observable. */
  get recentPackets(): readonly PacketView[] {
    return this.#packets;
  }

  /** This tab's latest confirmed mutation and its round trip, for the inspector. Observable. */
  get lastRoundTrip(): RoundTrip | undefined {
    return this.#roundTrip.get();
  }

  /**
   * The user opened a team's list or one of its issues (SPEC-011 §5.7): a public team they
   * aren't a member of is subscribed on demand, the least recently opened beyond 5 dropped.
   */
  openTeam(teamId: string): void {
    this.#teams?.openTeam(teamId);
  }

  /**
   * Whether a team's issues are in the replica (SPEC-011 §5.7, E34): `loading` until its partial
   * bootstrap is applied, `offline` when it can't be loaded now and never was. Observable.
   */
  teamLoadState(teamId: string): TeamLoadState {
    return this.#teams?.loadState(teamId) ?? (this.status === 'ready' ? 'ready' : 'loading');
  }

  /**
   * Resolves once `teamId` is loaded as far as it can be now: a followed team once acked and its
   * partial bootstrap (or reload, E35) applied; offline, with the state it has. `loading` if the
   * store closes first.
   */
  whenTeamLoaded(teamId: string): Promise<TeamLoadState> {
    return this.#teams?.whenLoaded(teamId) ?? Promise.resolve('ready');
  }

  /**
   * The teams whose deltas this tab receives: the user's private teams and the accepted public
   * ones (SPEC-011 §5.3 step 5: hydration needs the team's subscription). Observable.
   */
  get followedTeams(): ReadonlySet<string> {
    return this.#teams?.followedTeams ?? new Set();
  }

  /**
   * The stored bytes of `teamId`'s Issue rows and eager children (SPEC-021 §5.4 item 3), read from
   * the replica so another tab's writes count. Reported only for a stored team (one whose
   * `teamThrough` is saved, 0 when it has no rows): `undefined` for any other team, while a full
   * bootstrap runs, when the sizes are not built and when storage can't be read. A kept issue
   * of a removed team does not make it stored. The size is UTF-8 JSON, as `issue-size.test.ts`.
   *
   * It runs behind the store's write queue, so **never call it from a queued task or from the
   * subscription manager** (its removal, load and startup code runs in that queue): it would wait
   * for itself. Code there reads with `persistence.read((storage) => storage.readBytes())`.
   */
  async teamBytes(teamId: string): Promise<number | undefined> {
    return (await this.#readBytes())?.teamBytes[teamId];
  }

  /**
   * The replica's stored size: every team, the user's own rows and the other eager models. Same
   * rule as `teamBytes`: never call it from a queued task or the subscription manager; use
   * `persistence.read((storage) => storage.readBytes())` there.
   */
  async storedBytes(): Promise<number | undefined> {
    return (await this.#readBytes())?.storedBytes;
  }

  /**
   * The sizes, read behind the writes already queued (`#enqueue` runs storage writes in order), so
   * a caller never gets sizes older than a write it saw applied to the pool. A failed read is
   * `undefined` ("unknown") and doesn't mark storage lost. Don't call it from inside a queued task:
   * it would wait for itself.
   */
  #readBytes(): Promise<ReplicaBytes | undefined> {
    const persistence = this.#persistence.get();
    if (persistence === undefined) return Promise.resolve(undefined);
    return this.#enqueue(() => persistence.read((storage) => storage.readBytes()));
  }

  /**
   * Whether the sizes were built at the last start (`SubscriptionManager.prepare`). False when
   * the count failed: planning treats every stored non-member team as fixed.
   */
  get bytesBuilt(): boolean {
    return this.#teams?.bytesBuilt ?? false;
  }

  /**
   * Open the replica, then warm start from it or bootstrap from the server.
   * Resolves once the pool is usable; the live connection then opens with
   * `since = lastSyncId` (SPEC-002 §3.1 step 3, §3.2 step 3).
   */
  start(): Promise<'warm' | 'cold'> {
    return this.#serially(async (signal) => {
      // Already running: hydrating again would roll the pool back behind deltas
      // whose writes are still queued.
      if (this.#started !== undefined && this.status === 'ready') return this.#started;
      const result = await this.#start(signal);
      // Closed while finishing (e.g. as the replica lock was released): stay down.
      signal.throwIfAborted();
      await this.#teams?.prepare();
      signal.throwIfAborted();
      this.#started = result;
      this.#socket.start();
      return result;
    });
  }

  /**
   * Re-bootstrap (E7, E8), then reconnect from the new position. Overlays and
   * pending mutations are kept. No deltas apply while it runs: a connection
   * from before would carry deltas older than the new snapshot. If it fails,
   * the connection retries with backoff and the resync runs again once the
   * server is reachable.
   */
  resync(): Promise<void> {
    // The undo stack never outlives what the user could see (SPEC-022 §4.3).
    this.#recorder?.reset?.();
    this.#socket.stop();
    return this.#serially(async (signal) => {
      // A start queued before this resync may have connected in between.
      this.#socket.stop();
      this.#resyncPending = false;
      try {
        const persistence = await this.#openPersistence(signal);
        await this.#locked(persistence, 'exclusive', signal, () =>
          this.#bootstrap(persistence, signal),
        );
      } catch (error) {
        // Bad data (a row the client rejects) comes back the same on a retry:
        // fail and stay down until a reload, like a failed first start.
        const retry =
          !signal.aborted &&
          !(error instanceof ClientOutdatedError) &&
          !(error instanceof ProtocolError);
        if (retry) {
          this.#resyncPending = true;
          this.#socket.retryLater();
        }
        throw error;
      }
      signal.throwIfAborted();
      await this.#teams?.prepare();
      signal.throwIfAborted();
      this.#socket.start();
    });
  }

  /**
   * Stop any start or resync in progress, wait for it to settle, close
   * storage, and return to `idle`. The pool keeps its rows until the next
   * `start` replaces them. `start` may be called again.
   */
  close(): Promise<void> {
    this.#socket.stop();
    this.#resyncPending = false;
    this.#mutations.get()?.setOnline(false);
    this.#teams?.close();
    this.#prefetch.close();
    this.#content.close();
    this.#presence.close();
    this.#abort.abort();
    this.#abort = new AbortController();
    // Queued, so the running task settles first and a later `start` runs after.
    const run = this.#queue.then(async () => {
      this.#socket.stop(); // in case the task that just settled connected anyway
      this.#started = undefined;
      this.#rejected = undefined;
      this.#lost = false;
      // Queued mutations stay in storage; the next start (or another tab) sends them.
      await this.#mutations.get()?.stop();
      const persistence = this.#persistence.get();
      runInAction(() => {
        this.#mutations.set(undefined);
        this.#overlay.rebuild([]);
        this.#error.set(undefined);
        this.#persistence.set(undefined);
        this.#position.set(undefined);
        this.#progress.set(undefined);
        this.#status.set('idle');
      });
      await persistence?.storage.close();
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Explicit sign-out (SPEC-002 §3.7, SPEC-012 §3.12): close the socket and the storage worker,
   * then delete the replica database as a whole (rows, hydration marks, subscriptions, the
   * mutation queue and any store added later). The memory fallback holds nothing outside the
   * store, so it just drops. The store is finished afterwards: sign-in opens a new one. A session
   * expiry never calls this. The dead store's rows leave memory too. If the delete fails, the
   * rows are gone from memory and the caller retries the delete by name.
   */
  async destroy(): Promise<void> {
    await this.close();
    this.#pool.sweepBase(() => false);
    await (this.#options.deleteStorage ?? deleteReplicaDatabase)(this.#replica);
  }

  /**
   * Changes not yet sent, in every tab's queue of this replica: signing out deletes the whole
   * database, so it discards them all (SPEC-012 §3.12 item 2). This tab's own queue is counted
   * from memory, because its newest changes may not be stored yet; the others come from storage.
   * A change whose ack came (`acked`) is not counted: the server has it, only its result is
   * awaited, so deleting the replica loses nothing (SPEC-022 §6.2 item 4).
   */
  async countPending(): Promise<number> {
    const own = this.pending.filter((view) => view.state !== 'acked').length;
    const queue = this.#mutations.get();
    const persistence = this.#persistence.get();
    if (queue === undefined || persistence === undefined) return own;
    const snapshot = await persistence.write((storage) => storage.readQueue());
    const others =
      snapshot?.pending.filter(
        (record) =>
          record.clientId !== queue.clientId &&
          record.lastSyncId === undefined &&
          record.acked !== true,
      ).length ?? 0;
    return own + others;
  }

  async #start(signal: AbortSignal): Promise<'warm' | 'cold'> {
    const persistence = await this.#openPersistence(signal);
    await this.#claimQueue(persistence, signal);
    this.#setStatus('hydrating');
    const warm =
      (await this.#locked(persistence, 'shared', signal, () => this.#hydrate(persistence))) ??
      (await this.#locked(persistence, 'exclusive', signal, async () => {
        // Another tab may have bootstrapped while this one waited for the lock.
        const stored = await this.#hydrate(persistence);
        if (stored) return stored;
        // Nothing usable stored (missing, unfinished, or another schema): start clean.
        await persistence.write((storage) => storage.clear());
        await this.#bootstrap(persistence, signal);
        return undefined;
      }));
    if (warm === undefined) return 'cold';
    // Closed while the last read was in flight: never report ready after close.
    signal.throwIfAborted();
    const { lastSyncId, groups, generation } = warm.meta;
    this.#teams?.reset({ kind: 'warm', lastSyncId, teamThrough: warm.meta.teamThrough });
    this.#ready({
      lastSyncId,
      groups,
      generation: persistence.isCurrent(generation) ? generation : undefined,
    });
    return 'warm';
  }

  get #timers(): Timers {
    return this.#options.connection?.timers ?? globalTimers;
  }

  /** Adopt a queue left by a closed tab, or start one (SPEC-002 E5, `owner.ts`). */
  async #claimQueue(persistence: Persistence, signal: AbortSignal): Promise<void> {
    // A stopped queue (taken over) is replaced: a new start is like a reload.
    if (this.#mutations.get()?.stopped === false) return;
    const ownership = await claimQueue({
      persistence,
      replica: this.#replica,
      locks: this.#locks,
      fresh: this.#freshClientId,
      owner: this.#tab,
      clock: this.#options.clock ?? Date.now,
      timers: this.#timers,
      onLost: () => this.#queueLost(persistence),
      isIdle: () => this.#mutations.get()?.pending.length === 0,
      onAdopt: (adopted) => this.#adopt(adopted, persistence),
    });
    // A fresh id is used up once a queue has it: the next new queue needs another (review B1).
    if (ownership.clientId === this.#freshClientId) this.#freshClientId = randomUuid();
    const queue = this.#newQueue(ownership, persistence);
    runInAction(() => {
      this.#lost = false;
      this.#mutations.set(queue);
    });
    if (signal.aborted) {
      // `close` already ran its task or is about to; make sure the claim is let go.
      await queue.stop();
      runInAction(() => this.#mutations.set(undefined));
      signal.throwIfAborted();
    }
  }

  #newQueue(ownership: QueueOwnership, persistence: Persistence): MutationQueue {
    const queue: MutationQueue = new MutationQueue(ownership, persistence, {
      fetch: this.#options.fetch,
      baseUrl: this.#options.baseUrl ?? '',
      userId: this.#options.userId,
      schemaHash: this.schemaHash,
      registry: this.#options.operations ?? defaultRegistry,
      csrfToken: this.#options.csrfToken ?? browserCsrfToken,
      timers: this.#timers,
      random: this.#options.connection?.random ?? Math.random,
      clock: this.#options.clock ?? Date.now,
      replicaAt: () => (this.status === 'ready' ? this.#position.get()?.lastSyncId : undefined),
      onPush: (mutation) => this.#overlay.push(mutation),
      onRebuild: () => this.#overlay.rebuild(queue.mutations),
      onRejected: (rejection, report) => {
        runInAction(() => {
          this.#rejections.push(rejection);
          if (this.#rejections.length > RECENT_REJECTIONS) this.#rejections.shift();
        });
        // The caller shows it itself (`DispatchOptions.reportRejection`): no second report.
        if (!report) return;
        try {
          this.#options.onRejected?.(rejection);
        } catch {
          // The app's handler (a toast) must not break sync; it reports its own bugs.
        }
      },
      onOutdated: () => this.#outdated(),
      onUnauthenticated: () => this.#redial(),
      onFenced: () => this.#queueLost(persistence),
      onConfirmed: ({ op, seq, sentAt }) => {
        const ms = Math.max(0, (this.#options.clock ?? Date.now)() - sentAt);
        runInAction(() => this.#roundTrip.set({ op, seq, ms }));
      },
    });
    return queue;
  }

  /**
   * Lease mode: switch to a queue left with work by a tab that is gone, if
   * this tab's own queue is still empty and the replica is usable.
   */
  #adopt(ownership: QueueOwnership, persistence: Persistence): boolean {
    const current = this.#mutations.get();
    const position = this.#position.get();
    if (current === undefined || current.stopped || current.pending.length > 0) return false;
    if (this.status !== 'ready' || position === undefined) return false;
    // Not released: the lease now covers the adopted queue (`owner.ts`).
    void current.stop({ release: false });
    const queue = this.#newQueue(ownership, persistence);
    runInAction(() => {
      this.#mutations.set(queue);
      this.#confirm(position.lastSyncId, [], true);
    });
    this.#redial();
    return true;
  }

  /**
   * Another tab took this tab's queue over, or forgot it (lease mode). With
   * nothing of ours in it, carry on with a new queue; otherwise stop, and say
   * how to recover.
   */
  #queueLost(persistence: Persistence): void {
    const queue = this.#mutations.get();
    if (queue === undefined || queue.stopped) return;
    void queue.stop();
    if (queue.pending.length === 0) {
      runInAction(() => this.#mutations.set(undefined));
      const signal = this.#abort.signal;
      void this.#enqueue(async () => {
        await this.#claimQueue(persistence, signal);
        if (this.status === 'ready') this.#redial();
      }).catch(() => undefined);
      return;
    }
    this.#socket.stop();
    runInAction(() => {
      this.#lost = true;
      this.#status.set('failed');
      this.#error.set(QUEUE_LOST);
    });
  }

  /** Reconnect under the current `clientId`: acks are addressed to the connection's. */
  #redial(): void {
    const state = this.#socket.state;
    if (state === 'disconnected' || state === 'revoked') return;
    this.#socket.stop();
    this.#socket.start();
  }

  /** The server runs a newer build (E7): stop, and ask for a reload once. */
  #outdated(): void {
    this.#socket.stop();
    if (this.status === 'outdated') return;
    this.#setStatus('outdated');
    this.#options.onOutdated?.();
  }

  #hydrate(persistence: Persistence): Promise<HydrateResult | undefined> {
    return hydrate(this.#pool, persistence, this.schemaHash);
  }

  /** Run `task` after everything queued before it; a failure sets the status. */
  #serially<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = this.#abort.signal;
    return this.#enqueue(async () => {
      try {
        return await task(signal);
      } catch (error) {
        if (!signal.aborted && error instanceof ClientOutdatedError) {
          this.#outdated();
          throw error;
        }
        const status = signal.aborted ? 'idle' : 'failed';
        runInAction(() => {
          this.#status.set(status);
          if (status === 'failed') {
            this.#error.set(error instanceof Error ? error.message : String(error));
          }
        });
        throw error;
      }
    });
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** A server message for the replica (SPEC-002 §3.4, E1, E2, E7, E8). */
  #receive(message: DeltasMessage | ResyncMessage): Verdict {
    if (message.t === 'resync') {
      if (message.reason === 'schema') {
        this.#outdated();
        return 'pause';
      }
      this.#resyncFromServer();
      return 'pause';
    }
    // Deltas belong on top of a finished snapshot; while a start or resync
    // runs (or after one failed) they would mix two points in time.
    if (this.status !== 'ready') return 'pause';
    const position = this.#position.get();
    if (position === undefined) return 'pause'; // `ready` always has one; this narrows.
    let plan;
    try {
      plan = planDeltas(
        this.#pool,
        message,
        position.lastSyncId,
        this.#rules,
        this.#content.enabled ? this.#content.routing : undefined,
        this.#teams && ((teamId) => this.#teams?.loadPending(teamId) === true),
      );
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      // A row that does not match its model: drop the connection and retry.
      // Catch-up resends the same message, so after a few tries start over
      // from a snapshot; a snapshot with the same row fails the resync.
      const { lastSyncId } = position;
      const count = this.#rejected?.at === lastSyncId ? this.#rejected.count + 1 : 1;
      this.#rejected = { at: lastSyncId, count };
      if (count < REJECTED_MESSAGE_LIMIT) return 'reconnect';
      this.#rejected = undefined;
      this.#resyncFromServer();
      return 'pause';
    }
    switch (plan.kind) {
      case 'gap':
        return 'reconnect';
      case 'resync':
        // A `G` packet: sync groups changed. Until M7, start over.
        this.#resyncFromServer();
        return 'pause';
      case 'none':
        // A repeat, or acks for mutations whose rows this client cannot see.
        runInAction(() => this.#confirm(position.lastSyncId, message.ack, false));
        return 'ok';
      case 'apply': {
        this.#rejected = undefined;
        this.#rememberDeletes(plan.applied);
        runInAction(() => {
          this.#pool.applyBase(plan.base);
          this.#position.set({ ...position, lastSyncId: plan.lastSyncId });
          this.#recordPackets(plan.applied);
          const touched = plan.base.some((change) =>
            this.#overlay.dependsOn(
              change.model,
              change.kind === 'delete' ? change.id : change.row.id,
            ),
          );
          this.#confirm(plan.lastSyncId, message.ack, touched);
        });
        this.#teams?.afterDeltas(plan);
        this.#content.afterDeltas(plan);
        const persistence = this.#persistence.get();
        const { generation } = position;
        if (persistence && generation !== undefined) {
          // The teams this tab holds current, as of this batch: their `teamThrough` moves too.
          const teams = this.#teams?.currentTeams();
          void this.#enqueue(() =>
            persistence.writeReplica(generation, (storage) =>
              storage.applyChanges(generation, plan.stored, plan.lastSyncId, teams, plan.hydrated),
            ),
          );
        }
        return 'ok';
      }
    }
  }

  /**
   * Drop the mutations the replica now includes (sync-protocol.md §5.2 step 2)
   * and rebuild the overlay if that or the base change can alter it (step 3).
   */
  #confirm(
    lastSyncId: number,
    acks: readonly { clientId: string; seq: number }[],
    baseTouched: boolean,
  ): void {
    const queue = this.#mutations.get();
    if (queue === undefined) return;
    const confirmed = queue.confirm(lastSyncId, acks);
    if (confirmed || baseTouched) this.#overlay.rebuild(queue.mutations);
  }

  /**
   * Whether this session applied a `D` delta for the row (SPEC-010 E1): a status deleted while a
   * change naming it waited in the queue reads, on the server, like one that never existed, so
   * the client words the refusal itself. Only `REMEMBERED_DELETES` models; not kept across
   * reloads, and a re-bootstrap carries no `D`.
   */
  seenDeleted(model: string, id: string): DeletedRow | undefined {
    return this.#seenDeleted.get(model)?.get(id.toLowerCase());
  }

  /** Every row of `model` `seenDeleted` remembers, for a ref given by name. */
  seenDeletedRows(model: string): readonly DeletedRow[] {
    return [...(this.#seenDeleted.get(model)?.values() ?? [])];
  }

  /**
   * Before the batch is applied: the rows its `D` packets remove, as the replica held them, in
   * packet order. Any later packet that writes the row again forgets it: a `D` followed by a `U`
   * of the same row is a change of its groups, not a delete (sync-protocol §6).
   */
  #rememberDeletes(applied: readonly AppliedPacket[]): void {
    const remembered = this.#options.rememberDeletes ?? REMEMBERED_DELETES;
    for (const packet of applied) {
      if (!remembered.includes(packet.model)) continue;
      if (packet.action !== 'D') {
        this.#seenDeleted.get(packet.model)?.delete(packet.rowId.toLowerCase());
        continue;
      }
      const row = this.#pool.baseOf(packet.model, packet.rowId)?.row;
      const name = row?.['name'];
      const teamId = row?.['teamId'];
      const deleted = this.#seenDeleted.get(packet.model) ?? new Map<string, DeletedRow>();
      deleted.set(packet.rowId.toLowerCase(), {
        id: packet.rowId,
        ...(typeof name === 'string' ? { name } : {}),
        ...(typeof teamId === 'string' ? { teamId } : {}),
      });
      this.#seenDeleted.set(packet.model, deleted);
    }
  }

  #recordPackets(applied: readonly AppliedPacket[]): void {
    const appliedAt = (this.#options.clock ?? Date.now)();
    const views = applied.map((packet): PacketView => ({ ...packet, appliedAt })).reverse();
    this.#packets.unshift(...views);
    // The newest delta is kept whole: a page reads from it why a row left (SPEC-045 E-6).
    const kept = Math.max(RECENT_PACKETS, views.length);
    if (this.#packets.length > kept) this.#packets.length = kept;
  }

  /**
   * Whether the server answers plain HTTP: any status below 500 from
   * `GET /auth/session`. A server that is down, starting (`503`) or behind a
   * proxy that cannot reach it (`502`, `504`) does not (sync-protocol.md §4.3).
   */
  async #serverAnswers(): Promise<boolean> {
    const timers = this.#timers;
    const controller = new AbortController();
    const timeout = timers.setTimeout(() => controller.abort('timeout'), PROBE_TIMEOUT_MS);
    try {
      const base = (this.#options.baseUrl ?? '').replace(/\/$/, '');
      const response = await this.#options.fetch(`${base}${SESSION_PATH}`, {
        credentials: 'same-origin',
        signal: controller.signal,
      });
      await response.body?.cancel();
      return response.status < 500;
    } catch {
      return false;
    } finally {
      timers.clearTimeout(timeout);
    }
  }

  #resyncFromServer(): void {
    // `resync` reports its own failure through status and retries; nothing to add.
    this.resync().catch(() => undefined);
  }

  /** Run `task` holding the replica lock (E5). The memory fallback is never shared. */
  #locked<T>(
    persistence: Persistence,
    mode: LockMode,
    signal: AbortSignal,
    task: () => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    if (this.#locks === undefined || persistence.storage.kind === 'memory') return task();
    return this.#locks.request(replicaLockName(this.#replica), { mode, signal }, task);
  }

  async #openPersistence(signal: AbortSignal): Promise<Persistence> {
    const current = this.#persistence.get();
    if (current) return current;
    const names = this.#options.models.map((model) => model.name);
    const { storage, fallbackReason } = await openStorage(
      this.#replica,
      names,
      this.#options.connectStorage,
      contentModels(this.#options.models),
      this.#rules?.shape,
    );
    if (signal.aborted) {
      await storage.close();
      signal.throwIfAborted();
    }
    const persistence = new Persistence(storage, fallbackReason);
    runInAction(() => this.#persistence.set(persistence));
    return persistence;
  }

  async #bootstrap(persistence: Persistence, signal: AbortSignal): Promise<void> {
    this.#setStatus('bootstrapping');
    const result = await bootstrap({
      fetch: this.#options.fetch,
      baseUrl: this.#options.baseUrl ?? '',
      userId: this.#options.userId,
      schemaHash: this.schemaHash,
      pool: this.#pool,
      persistence,
      signal,
      timers: this.#timers,
      ...(this.#options.chunkSize === undefined ? {} : { chunkSize: this.#options.chunkSize }),
      onProgress: (progress) => {
        runInAction(() => this.#progress.set(progress));
      },
    });
    signal.throwIfAborted();
    this.#teams?.reset({ kind: 'cold', groups: result.groups });
    this.#ready({
      lastSyncId: result.lastSyncId,
      groups: result.groups,
      generation: result.generation,
    });
  }

  /** The subscription manager's view of this store (partial loading, SPEC-011 §5.7). */
  #subscriptions(rules: PartialRules): TeamSubscriptions {
    return new TeamSubscriptions({
      pool: this.#pool,
      userId: this.#options.userId,
      rules,
      replica: this.#replica,
      limit: this.#options.onDemandLimit ?? ON_DEMAND_LIMIT,
      timers: this.#timers,
      random: this.#options.connection?.random ?? Math.random,
      locks: () => (this.#sharedStorage() ? this.#locks : undefined),
      sharedStorage: () => this.#sharedStorage(),
      send: (message) => this.#socket.send(message),
      connection: () => this.#socket.state,
      appliedId: () => (this.status === 'ready' ? this.#position.get()?.lastSyncId : undefined),
      persistence: () => this.#persistence.get(),
      generation: () => this.#currentGeneration(),
      enqueue: (task) => {
        void this.#enqueue(task).catch(() => undefined);
      },
      applyBase: (changes) => this.#applyServerRows(changes),
      fetchPartial: (teams, signal) =>
        fetchPartial({
          fetch: this.#options.fetch,
          baseUrl: this.#options.baseUrl ?? '',
          userId: this.#options.userId,
          schemaHash: this.schemaHash,
          teams,
          pool: this.#pool,
          rules,
          signal,
          timers: this.#timers,
        }),
      outdated: () => this.#outdated(),
      forgetContent: (issues) => this.#content.forget(issues),
    });
  }

  /** Content hydration's view of this store (SPEC-011 §5.3, §5.4). */
  #contentHydration(): ContentHydration {
    const models = contentModels(this.#options.models);
    return new ContentHydration({
      pool: this.#pool,
      replica: this.#replica,
      cacheLimit: this.#options.contentCacheLimit ?? CONTENT_CACHE_LIMIT,
      locks: () => (this.#sharedStorage() ? this.#locks : undefined),
      sharedStorage: () => this.#sharedStorage(),
      models,
      rules: this.#rules,
      timers: this.#timers,
      random: this.#options.connection?.random ?? Math.random,
      clock: () => (this.#options.clock ?? Date.now)(),
      connection: () => this.#socket.state,
      ready: () => this.status === 'ready',
      followedTeams: () => this.followedTeams,
      openTeam: (teamId) => this.openTeam(teamId),
      whenTeamLoaded: (teamId) => this.whenTeamLoaded(teamId),
      resolveRef: (type, value) => {
        const found = this.#refs.resolve(type, value);
        return found.status === 'found' ? found.entity.id : undefined;
      },
      persistence: () => this.#persistence.get(),
      generation: () => this.#currentGeneration(),
      enqueue: (task) => this.#enqueue(task),
      applyBase: (changes) => this.#applyServerRows(changes, true),
      fetchContent: (parents, signal) =>
        fetchContent({
          fetch: this.#options.fetch,
          baseUrl: this.#options.baseUrl ?? '',
          userId: this.#options.userId,
          schemaHash: this.schemaHash,
          parents,
          pool: this.#pool,
          models,
          signal,
          timers: this.#timers,
        }),
      outdated: () => this.#outdated(),
    });
  }

  /** The generation storage writes go to: the position's, while it is still current. */
  #currentGeneration(): string | undefined {
    const generation = this.#position.get()?.generation;
    const persistence = this.#persistence.get();
    return generation !== undefined && persistence?.isCurrent(generation) ? generation : undefined;
  }

  /** IndexedDB is shared by the replica's tabs; the memory fallback is this tab's alone. */
  #sharedStorage(): boolean {
    return this.#persistence.get()?.storage.kind === 'indexeddb';
  }

  /**
   * Server rows outside a delta message (a partial answer, a removal, paged-in content): base,
   * then the overlay. `rebuild`: always rebuild it, as paging in must (SPEC-011 §5.4): a pending
   * mutation's `find` or `patch` saw nothing of these rows before.
   */
  #applyServerRows(changes: readonly BaseChange[], rebuild = false): void {
    if (changes.length === 0 && !rebuild) return;
    runInAction(() => {
      this.#pool.applyBase(changes);
      const touched =
        rebuild ||
        changes.some((change) =>
          this.#overlay.dependsOn(
            change.model,
            change.kind === 'delete' ? change.id : change.row.id,
          ),
        );
      const queue = this.#mutations.get();
      if (touched && queue !== undefined) this.#overlay.rebuild(queue.mutations);
    });
  }

  #ready(position: ReplicaPosition): void {
    // The queue was taken over meanwhile (review m5): stay failed until a new start.
    if (this.#lost) throw new QueueFencedError();
    runInAction(() => {
      this.#error.set(undefined);
      this.#position.set(position);
      // SPEC-002 §3.2 step 2: pending mutations show on top of the new base.
      this.#confirm(position.lastSyncId, [], true);
      this.#progress.set(undefined);
      this.#status.set('ready');
    });
    // SPEC-011 §5.3 step 7: the new base holds no content; open issues page in again.
    this.#content.reset();
  }

  #setStatus(status: SyncStatus): void {
    runInAction(() => this.#status.set(status));
  }
}
