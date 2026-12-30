/**
 * Presence (SPEC-045 §5.2): who has an issue, project or document page open, and who is editing
 * it. Kept in memory in this process only; never stored, never in `sync_log`.
 *
 * - A connection has one subject. Each message is admitted only after the database says the user
 *   can see the subject now; anything else is ignored without an answer, so an unknown, an
 *   invisible and a deleted subject look alike (§5.3). One check runs at a time per connection,
 *   and only the newest waiting message is kept. A user is present through at most 20
 *   connections.
 * - When a delivery changes a subject's groups or deletes it, everyone on it is checked again, in
 *   one query, before anything more is sent about it. One re-check runs and at most one waits.
 *   Edits that change neither can't change who sees it, so they start no check.
 * - A check that fails or takes over 5 s decides nothing: nobody joins by it, and after a change
 *   nothing is sent about the subject until a later check succeeds.
 * - At most 3 checks run at once in this process, each under a 2 s statement timeout, so presence
 *   can't take the pool from the API.
 * - A list holds everyone there but the receiver, a user once (`editing` wins), at most 50. A
 *   subject's lists go out at most once a second.
 */
import { userGroup, WORKSPACE_GROUP, teamGroup } from '@surface/domain';
import {
  CONTENT_PARENT_MODELS,
  contentParent,
  MAX_PRESENCE_USERS,
  PRESENCE_EXPIRY_MS,
  PRESENCE_LIST_INTERVAL_MS,
  splitParent,
  type ContentParent,
  type ContentParentKind,
  type PresenceListMessage,
  type PresenceMessage,
  type PresenceState,
  type PresenceUser,
} from '@surface/sync-protocol';
import type pg from 'pg';
import type { LogRow } from './delta-writer.js';
import type { SyncModel, SyncRegistry } from './registry.js';

/** Which of `userIds` can see `subject` now. */
export type PresenceAccess = (
  userIds: readonly string[],
  subject: ContentParent,
) => Promise<readonly string[]>;

/** Connections one user can be present through. */
export const MAX_PRESENCE_CONNECTIONS_PER_USER = 20;
/** A check still unanswered after this counts as failed. */
export const PRESENCE_CHECK_TIMEOUT_MS = 5000;
/** Checks running at once across the server; the pool holds 10 connections. */
export const MAX_PRESENCE_CHECKS = 3;
/** Postgres ends a check's query after this, which frees its connection and its slot. */
const STATEMENT_TIMEOUT_MS = 2000;
/** The first and the longest wait before a failed re-check is tried again. */
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;

/**
 * `PresenceAccess` over the database: the user is active, and the subject's row is not deleted and shares a group with
 * everything the user may see now (`workspace`, their own group, every public team and the
 * private teams they are a member of). A kind without a registered model is never visible.
 */
export function presenceAccess(db: pg.Pool, registry: SyncRegistry): PresenceAccess {
  const tables = new Map<string, SyncModel>(registry.models.map((model) => [model.name, model]));
  return async (userIds, subject) => {
    const { kind, id } = splitParent(subject);
    const model = tables.get(CONTENT_PARENT_MODELS[kind]);
    if (model === undefined) return [];
    const deleted = model.columns.get('deletedAt');
    const client = await db.connect();
    // A connection that can't roll back is thrown away rather than returned to the pool.
    let broken = false;
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
      const { rows } = await client.query<{ id: string }>(
        `SELECT u.id::text AS id FROM unnest($2::uuid[]) AS u(id)
           JOIN users v ON v.id = u.id AND v.active
           JOIN "${model.table}" r ON r.id = $1::uuid${
             deleted === undefined ? '' : ` AND r."${deleted}" IS NULL`
           }
          WHERE r.sync_groups && (ARRAY[$3::text, $4::text || u.id::text] || ARRAY(
            SELECT $5::text || t.id::text FROM teams t
             WHERE NOT t.private
                OR EXISTS (SELECT 1 FROM team_memberships m
                            WHERE m.team_id = t.id AND m.user_id = u.id)))`,
        [id, userIds, WORKSPACE_GROUP, userGroup(''), teamGroup('')],
      );
      await client.query('COMMIT');
      return rows.map((row) => row.id);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => (broken = true));
      throw error;
    } finally {
      client.release(broken);
    }
  };
}

export interface PresenceHost<C> {
  readonly access: PresenceAccess;
  userId(connection: C): string;
  send(connection: C, message: PresenceListMessage): void;
  /** How many subjects have someone on them. */
  onSubjects(count: number): void;
  onError(error: unknown): void;
}

interface Member {
  subject: ContentParent | undefined;
  state: PresenceState;
  expiry: NodeJS.Timeout | undefined;
  /** The newest message not handled yet. */
  waiting: PresenceMessage | undefined;
  /** A `left` was replaced while waiting: leave before handling what replaced it. */
  mustLeave: boolean;
  checking: boolean;
  /** The last list sent to this connection, so an unchanged one isn't sent again. */
  sent: string | undefined;
}

interface Subject<C> {
  readonly connections: Set<C>;
  timer: NodeJS.Timeout | undefined;
  sentAt: number;
  /** A re-check is running, or one is wanted after it, or the last one failed. */
  checking: boolean;
  pending: boolean;
  failed: boolean;
  retry: NodeJS.Timeout | undefined;
  attempts: number;
}

/** Whether nothing may be sent about the subject. */
const held = <C>(entry: Subject<C>) => entry.checking || entry.pending || entry.failed;

/** An admission check in flight; `stale` when the subject's row changed meanwhile. */
interface Check {
  readonly subject: ContentParent;
  stale: boolean;
}

const KINDS = new Map(
  Object.entries(CONTENT_PARENT_MODELS).map(([kind, model]) => [model as string, kind]),
);
const isKind = (kind: string | undefined): kind is ContentParentKind =>
  kind !== undefined && Object.hasOwn(CONTENT_PARENT_MODELS, kind);

export class PresenceRegistry<C> {
  readonly #host: PresenceHost<C>;
  readonly #members = new Map<C, Member>();
  readonly #subjects = new Map<ContentParent, Subject<C>>();
  readonly #checks = new Set<Check>();
  /** Access queries running, and the checks waiting for one of them to end. */
  #running = 0;
  readonly #queued: (() => void)[] = [];
  /** Per subject in use, the groups and deletion of its row as last delivered. */
  readonly #seen = new Map<ContentParent, string>();

  constructor(host: PresenceHost<C>) {
    this.#host = host;
  }

  receive(connection: C, message: PresenceMessage): void {
    let member = this.#members.get(connection);
    if (member === undefined) {
      member = {
        subject: undefined,
        state: 'viewing',
        expiry: undefined,
        waiting: undefined,
        mustLeave: false,
        checking: false,
        sent: undefined,
      };
      this.#members.set(connection, member);
    }
    const idle = member.subject === undefined && !member.checking;
    if (idle && message.state !== 'left' && this.#presentFor(connection)) return;
    // A page switched away and back while waiting: send its list again, the client dropped it.
    if (member.waiting !== undefined && member.waiting.subject !== message.subject) {
      member.sent = undefined;
    }
    if (member.waiting?.state === 'left') member.mustLeave = true;
    member.waiting = message;
    if (!member.checking) void this.#process(connection, member);
  }

  /** The connection closed, or must resync. */
  drop(connection: C): void {
    const member = this.#members.get(connection);
    if (member === undefined) return;
    this.#leave(connection, member);
    this.#members.delete(connection);
  }

  /** Whether this connection's user is already present through as many as allowed. */
  #presentFor(connection: C): boolean {
    const user = this.#host.userId(connection);
    let count = 0;
    for (const [other, member] of this.#members) {
      if (member.subject === undefined && !member.checking) continue;
      if (this.#host.userId(other) === user) count += 1;
    }
    return count >= MAX_PRESENCE_CONNECTIONS_PER_USER;
  }

  /** A delivery: everyone on a subject whose visibility it may change is checked again. */
  delivered(rows: readonly LogRow[]): void {
    const changed = new Set<ContentParent>();
    for (const row of rows) {
      const kind = KINDS.get(row.model);
      if (!isKind(kind)) continue;
      const subject = contentParent(kind, row.modelId);
      // Nobody to check again: what was seen of it no longer says anything.
      if (!this.#inUse(subject)) {
        this.#seen.delete(subject);
        continue;
      }
      const visibility =
        row.action === 'D'
          ? 'purged'
          : JSON.stringify([[...row.groups].sort(), row.data?.['deletedAt'] ?? null]);
      if (this.#seen.get(subject) === visibility) continue;
      this.#seen.set(subject, visibility);
      changed.add(subject);
    }
    if (changed.size === 0) return;
    for (const check of this.#checks) {
      if (changed.has(check.subject)) check.stale = true;
    }
    for (const subject of changed) {
      const entry = this.#subjects.get(subject);
      if (entry === undefined) continue;
      if (entry.checking) entry.pending = true;
      else void this.#recheck(subject, entry);
    }
  }

  #inUse(subject: ContentParent): boolean {
    return this.#subjects.has(subject) || [...this.#checks].some((c) => c.subject === subject);
  }

  /**
   * Drop what was seen of a subject nobody is on or being checked for. Kept, it would be out of
   * date by the next time somebody is, and a change back to it would start no check.
   */
  #forget(subject: ContentParent): void {
    if (!this.#inUse(subject)) this.#seen.delete(subject);
  }

  stop(): void {
    for (const connection of [...this.#members.keys()]) this.drop(connection);
    for (const subject of this.#subjects.values()) clearTimeout(subject.timer);
    this.#seen.clear();
  }

  async #process(connection: C, member: Member): Promise<void> {
    member.checking = true;
    while (this.#members.get(connection) === member && member.waiting !== undefined) {
      const message = member.waiting;
      member.waiting = undefined;
      if (member.mustLeave || message.state === 'left' || member.subject !== message.subject) {
        member.mustLeave = false;
        this.#leave(connection, member);
      }
      if (message.state === 'left') continue;
      const check: Check = { subject: message.subject, stale: false };
      this.#checks.add(check);
      const userId = this.#host.userId(connection);
      const allowed = await this.#ask([userId], message.subject);
      this.#checks.delete(check);
      if (this.#members.get(connection) !== member) {
        this.#forget(message.subject);
        return;
      }
      if (check.stale) {
        // Read before the change: ask again, unless a newer message is waiting anyway.
        member.waiting ??= message;
        // Asking about the same subject again keeps what was seen of it: forgotten, every write
        // would look like a change, and a busy subject would never admit a newcomer.
        const again = member.waiting.subject === message.subject && member.waiting.state !== 'left';
        if (!again) this.#forget(message.subject);
        continue;
      }
      // A failed check changes nothing; the client repeats its state.
      if (allowed?.has(userId)) {
        this.#join(connection, member, message.subject, message.state);
      } else if (allowed !== undefined) {
        this.#leave(connection, member);
      }
      this.#forget(message.subject);
    }
    member.checking = false;
  }

  /** The users of `userIds` who see `subject`, or `undefined` when the check failed. */
  async #ask(
    userIds: readonly string[],
    subject: ContentParent,
  ): Promise<ReadonlySet<string> | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('presence check timed out')),
        PRESENCE_CHECK_TIMEOUT_MS,
      );
      timer.unref();
    });
    let expired = false;
    const run = async () => {
      while (this.#running >= MAX_PRESENCE_CHECKS) {
        await new Promise<void>((resolve) => this.#queued.push(resolve));
        if (expired) break;
      }
      if (expired) {
        // Given up while queued: hand the free slot on.
        this.#queued.shift()?.();
        return [];
      }
      this.#running += 1;
      try {
        // The slot is held until the query ends, however long its caller waited.
        return await this.#host.access(userIds, subject);
      } finally {
        this.#running -= 1;
        this.#queued.shift()?.();
      }
    };
    try {
      return new Set(await Promise.race([run(), timeout]));
    } catch (error) {
      this.#host.onError(error);
      return undefined;
    } finally {
      expired = true;
      clearTimeout(timer);
    }
  }

  #join(connection: C, member: Member, subject: ContentParent, state: PresenceState): void {
    clearTimeout(member.expiry);
    member.expiry = setTimeout(() => this.#leave(connection, member), PRESENCE_EXPIRY_MS);
    member.expiry.unref();
    if (member.subject === subject) {
      if (member.state !== state) {
        member.state = state;
        this.#changed(subject);
      }
      const same = this.#subjects.get(subject);
      if (same && !held(same) && member.sent === undefined) this.#sendList(connection, subject);
      return;
    }
    let entry = this.#subjects.get(subject);
    if (entry === undefined) {
      entry = {
        connections: new Set(),
        timer: undefined,
        sentAt: -Infinity,
        checking: false,
        pending: false,
        failed: false,
        retry: undefined,
        attempts: 0,
      };
      this.#subjects.set(subject, entry);
      this.#host.onSubjects(this.#subjects.size);
    }
    entry.connections.add(connection);
    member.subject = subject;
    member.state = state;
    member.sent = undefined;
    this.#changed(subject);
    // A new one gets the list at once, whenever the others get theirs.
    if (!held(entry) && member.sent === undefined) this.#sendList(connection, subject);
  }

  #leave(connection: C, member: Member): void {
    clearTimeout(member.expiry);
    member.expiry = undefined;
    const { subject } = member;
    if (subject === undefined) return;
    member.subject = undefined;
    const entry = this.#subjects.get(subject);
    if (entry === undefined) return;
    entry.connections.delete(connection);
    if (entry.connections.size === 0) {
      clearTimeout(entry.timer);
      clearTimeout(entry.retry);
      this.#subjects.delete(subject);
      this.#forget(subject);
      this.#host.onSubjects(this.#subjects.size);
      return;
    }
    this.#changed(subject);
  }

  /** Send the subject's lists now, or as soon as a second has passed since the last ones. */
  #changed(subject: ContentParent): void {
    const entry = this.#subjects.get(subject);
    if (entry === undefined || held(entry) || entry.timer !== undefined) return;
    const broadcast = () => {
      entry.timer = undefined;
      entry.sentAt = Date.now();
      for (const connection of entry.connections) this.#sendList(connection, subject);
    };
    const wait = entry.sentAt + PRESENCE_LIST_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      broadcast();
      return;
    }
    entry.timer = setTimeout(broadcast, wait);
    entry.timer.unref();
  }

  #sendList(connection: C, subject: ContentParent): void {
    const member = this.#members.get(connection);
    const entry = this.#subjects.get(subject);
    if (member === undefined || entry === undefined) return;
    const own = this.#host.userId(connection);
    const users = new Map<string, PresenceState>();
    for (const other of entry.connections) {
      const id = this.#host.userId(other);
      const state = this.#members.get(other)?.state;
      if (id === own || state === undefined) continue;
      if (users.get(id) !== 'editing') users.set(id, state);
    }
    const list: PresenceUser[] = [...users]
      .map(([id, state]) => ({ id, state }))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, MAX_PRESENCE_USERS);
    const sent = JSON.stringify(list);
    if (member.sent === sent) return;
    member.sent = sent;
    this.#host.send(connection, { t: 'presence', subject, users: list });
  }

  async #recheck(subject: ContentParent, entry: Subject<C>): Promise<void> {
    entry.checking = true;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    clearTimeout(entry.retry);
    do {
      entry.pending = false;
      const asked = [...entry.connections];
      const users = [...new Set(asked.map((c) => this.#host.userId(c)))];
      const allowed = await this.#ask(users, subject);
      if (this.#subjects.get(subject) !== entry) return;
      entry.failed = allowed === undefined;
      if (allowed === undefined) break;
      entry.attempts = 0;
      for (const connection of asked) {
        const member = this.#members.get(connection);
        if (member?.subject !== subject || allowed.has(this.#host.userId(connection))) continue;
        this.#leave(connection, member);
      }
      if (this.#subjects.get(subject) !== entry) return;
    } while (entry.pending);
    entry.checking = false;
    if (!entry.failed) {
      this.#changed(subject);
      return;
    }
    // Nothing goes out about the subject until a check succeeds.
    entry.pending = false;
    const wait = Math.min(RETRY_MIN_MS * 2 ** entry.attempts, RETRY_MAX_MS);
    entry.attempts += 1;
    entry.retry = setTimeout(() => void this.#recheck(subject, entry), wait);
    entry.retry.unref();
  }
}
