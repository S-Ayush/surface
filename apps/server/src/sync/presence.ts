/**
 * Presence (SPEC-045 §5.2): who has an issue, project or document page open, and who is editing
 * it. Kept in memory in this process only; never stored, never in `sync_log`.
 *
 * - A connection has one subject. Each message is admitted only after the database says the user
 *   can see the subject now; anything else is ignored without an answer, so an unknown, an
 *   invisible and a deleted subject look alike (§5.3). One check runs at a time per connection,
 *   and only the newest waiting message is kept.
 * - When a delivery holds a row of a subject, everyone on it is checked again before anything
 *   more is sent about it.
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
import type { LogRow } from './delta-writer.js';
import type { TeamQueryable } from './groups.js';
import type { SyncModel, SyncRegistry } from './registry.js';

/** Whether `userId` can see `subject` now. */
export type PresenceAccess = (userId: string, subject: ContentParent) => Promise<boolean>;

/**
 * `PresenceAccess` over the database: the subject's row is not deleted and shares a group with
 * everything the user may see now (`workspace`, their own group, every public team and the
 * private teams they are a member of). A kind without a registered model is never visible.
 */
export function presenceAccess(db: TeamQueryable, registry: SyncRegistry): PresenceAccess {
  const tables = new Map<string, SyncModel>(registry.models.map((model) => [model.name, model]));
  return async (userId, subject) => {
    const { kind, id } = splitParent(subject);
    const model = tables.get(CONTENT_PARENT_MODELS[kind]);
    if (model === undefined) return false;
    const deleted = model.columns.get('deletedAt');
    const { rows } = await db.query(
      `SELECT 1 FROM "${model.table}" r
        WHERE r.id = $1::uuid${deleted === undefined ? '' : ` AND r."${deleted}" IS NULL`}
          AND r.sync_groups && (ARRAY[$3::text, $4::text] || ARRAY(
            SELECT $5::text || t.id::text FROM teams t
             WHERE NOT t.private
                OR EXISTS (SELECT 1 FROM team_memberships m
                            WHERE m.team_id = t.id AND m.user_id = $2::uuid)))`,
      [id, userId, WORKSPACE_GROUP, userGroup(userId), teamGroup('')],
    );
    return rows.length > 0;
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
  /** Access re-checks running: nothing is sent about the subject meanwhile. */
  rechecks: number;
}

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

  /** A delivery: everyone on a subject whose row is in it is checked again. */
  delivered(rows: readonly LogRow[]): void {
    const changed = new Set<ContentParent>();
    for (const row of rows) {
      const kind = KINDS.get(row.model);
      if (isKind(kind)) changed.add(contentParent(kind, row.modelId));
    }
    if (changed.size === 0) return;
    for (const check of this.#checks) {
      if (changed.has(check.subject)) check.stale = true;
    }
    for (const subject of changed) {
      const entry = this.#subjects.get(subject);
      if (entry !== undefined) void this.#recheck(subject, entry);
    }
  }

  stop(): void {
    for (const connection of [...this.#members.keys()]) this.drop(connection);
    for (const subject of this.#subjects.values()) clearTimeout(subject.timer);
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
      // A slow check mustn't let the entry it refreshes run out.
      member.expiry?.refresh();
      const check: Check = { subject: message.subject, stale: false };
      this.#checks.add(check);
      const allowed = await this.#allowed(this.#host.userId(connection), message.subject);
      this.#checks.delete(check);
      if (this.#members.get(connection) !== member) return;
      if (check.stale) {
        // Read before the change: ask again, unless a newer message is waiting anyway.
        member.waiting ??= message;
        continue;
      }
      if (allowed) this.#join(connection, member, message.subject, message.state);
      else this.#leave(connection, member);
    }
    member.checking = false;
  }

  #allowed(userId: string, subject: ContentParent): Promise<boolean> {
    return this.#host.access(userId, subject).catch((error: unknown) => {
      this.#host.onError(error);
      return false;
    });
  }

  #join(connection: C, member: Member, subject: ContentParent, state: PresenceState): void {
    clearTimeout(member.expiry);
    member.expiry = setTimeout(() => this.#leave(connection, member), PRESENCE_EXPIRY_MS);
    member.expiry.unref();
    if (member.subject === subject) {
      if (member.state === state) return;
      member.state = state;
      this.#changed(subject);
      return;
    }
    let entry = this.#subjects.get(subject);
    if (entry === undefined) {
      entry = { connections: new Set(), timer: undefined, sentAt: -Infinity, rechecks: 0 };
      this.#subjects.set(subject, entry);
      this.#host.onSubjects(this.#subjects.size);
    }
    entry.connections.add(connection);
    member.subject = subject;
    member.state = state;
    member.sent = undefined;
    this.#changed(subject);
    // A new one gets the list at once, whenever the others get theirs.
    if (entry.rechecks === 0 && member.sent === undefined) this.#sendList(connection, subject);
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
      this.#subjects.delete(subject);
      this.#host.onSubjects(this.#subjects.size);
      return;
    }
    this.#changed(subject);
  }

  /** Send the subject's lists now, or as soon as a second has passed since the last ones. */
  #changed(subject: ContentParent): void {
    const entry = this.#subjects.get(subject);
    if (entry === undefined || entry.rechecks > 0 || entry.timer !== undefined) return;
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
    entry.rechecks += 1;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    const users = new Set([...entry.connections].map((c) => this.#host.userId(c)));
    const asked = new Set(entry.connections);
    const denied = new Set<string>();
    await Promise.all(
      [...users].map(async (userId) => {
        if (!(await this.#allowed(userId, subject))) denied.add(userId);
      }),
    );
    entry.rechecks -= 1;
    if (this.#subjects.get(subject) !== entry) return;
    for (const connection of asked) {
      const member = this.#members.get(connection);
      if (member?.subject !== subject || !denied.has(this.#host.userId(connection))) continue;
      this.#leave(connection, member);
    }
    this.#changed(subject);
  }
}
