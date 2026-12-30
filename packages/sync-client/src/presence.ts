/**
 * Presence, the client half (SPEC-045 §5.2): tells the server which page this tab shows and keeps
 * the list of who else is on it. Nothing is stored.
 *
 * The server holds one subject per connection, so the page opened last is the one announced;
 * closing it goes back to the one before. `editing` lasts until 10 s after the last change. A
 * hidden tab leaves, and returns when it shows again. The state is repeated every 30 s and after
 * each reconnect, because the server ends an entry it stops hearing from. When the replica stops
 * holding the announced subject, the tab leaves and announces it again: whoever can still see it
 * (it was archived, say) gets a new list, and the server answers nobody else.
 */
import {
  PRESENCE_EDITING_IDLE_MS,
  PRESENCE_REPEAT_MS,
  type ClientMessage,
  type ContentParent,
  type PresenceListMessage,
  type PresenceState,
  type PresenceUser,
} from '@surface/sync-protocol';
import { observable, reaction, runInAction } from 'mobx';
import type { Timers } from './socket.js';

export type { PresenceState, PresenceUser };
/** An issue, project or document: `issue:<uuid>`, `project:<uuid>`, `document:<uuid>`. */
export type PresenceSubject = ContentParent;

/** One open page (`store.presence.open`). */
export interface PresenceHandle {
  /** The user changed something: `editing` until 10 s after the last call. */
  changed(): void;
  /** The page closed. Repeated calls do nothing. */
  close(): void;
}

/** Whether the tab is hidden, and when that changes. */
export interface VisibilitySource {
  hidden(): boolean;
  subscribe(listener: () => void): () => void;
}

export function documentVisibility(): VisibilitySource | undefined {
  if (typeof document === 'undefined') return undefined;
  return {
    hidden: () => document.visibilityState === 'hidden',
    subscribe(listener) {
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
  };
}

export interface PresenceHost {
  /** False when no connection is open. */
  send(message: ClientMessage): boolean;
  /** Observable: the connection is open. */
  online(): boolean;
  /** Observable: the replica holds the subject's row and it isn't deleted. */
  holds(subject: PresenceSubject): boolean;
  readonly timers: Timers;
  readonly visibility?: VisibilitySource | undefined;
}

interface Page {
  readonly subject: PresenceSubject;
  state: PresenceState;
  idle: unknown;
  /** Stops watching the subject's row. */
  unwatch(): void;
}

const NOBODY: readonly PresenceUser[] = [];

export class PresenceClient {
  readonly #host: PresenceHost;
  /** Open pages, the announced one last. */
  readonly #pages: Page[] = [];
  readonly #lists = observable.map<string, readonly PresenceUser[]>({}, { deep: false });
  /** What the server was last told, on this connection. */
  #told: { subject: PresenceSubject; state: PresenceState } | undefined;
  #repeat: unknown;
  #stopVisibility: (() => void) | undefined;

  constructor(host: PresenceHost) {
    this.#host = host;
  }

  /** Who else is on `subject`, while it is the announced page. Observable. */
  users(subject: PresenceSubject): readonly PresenceUser[] {
    const list = this.#lists.get(subject.toLowerCase()) ?? NOBODY;
    return this.#host.online() ? list : NOBODY;
  }

  open(subject: PresenceSubject): PresenceHandle {
    const page: Page = {
      subject: subject.toLowerCase() as PresenceSubject,
      state: 'viewing',
      idle: undefined,
      unwatch: reaction(
        () => this.#host.holds(subject),
        (holds) => {
          if (!holds) this.#rejoin(page.subject);
        },
      ),
    };
    this.#pages.push(page);
    this.#stopVisibility ??= this.#host.visibility?.subscribe(() => this.#announce(false));
    this.#announce(false);
    return {
      changed: () => {
        if (!this.#pages.includes(page)) return;
        this.#host.timers.clearTimeout(page.idle);
        page.idle = this.#host.timers.setTimeout(() => {
          page.state = 'viewing';
          this.#announce(false);
        }, PRESENCE_EDITING_IDLE_MS);
        page.state = 'editing';
        this.#announce(false);
      },
      close: () => {
        const at = this.#pages.indexOf(page);
        if (at === -1) return;
        this.#host.timers.clearTimeout(page.idle);
        page.unwatch();
        this.#pages.splice(at, 1);
        this.#announce(false);
        if (this.#pages.length === 0) this.#unwatch();
      },
    };
  }

  /** A list from the server; one for a page no longer announced is dropped. */
  receive(message: PresenceListMessage): void {
    if (this.#told?.subject !== message.subject) return;
    runInAction(() => this.#lists.set(message.subject, message.users));
  }

  /** A new connection: it knows nothing of this tab, and this tab's lists are old. */
  connected(): void {
    this.#told = undefined;
    runInAction(() => this.#lists.clear());
    this.#announce(false);
  }

  close(): void {
    for (const page of this.#pages.splice(0)) {
      this.#host.timers.clearTimeout(page.idle);
      page.unwatch();
    }
    this.#unwatch();
    this.#host.timers.clearTimeout(this.#repeat);
    this.#told = undefined;
    runInAction(() => this.#lists.clear());
  }

  /** Leave `subject` if it is the announced one, and announce it again. */
  #rejoin(subject: PresenceSubject): void {
    runInAction(() => this.#lists.delete(subject));
    if (this.#told?.subject !== subject) return;
    this.#host.send({ t: 'presence', subject, state: 'left' });
    this.#told = undefined;
    this.#announce(false);
  }

  #unwatch(): void {
    this.#stopVisibility?.();
    this.#stopVisibility = undefined;
  }

  /** Tell the server what changed, or the same again (`repeat`). */
  #announce(repeat: boolean): void {
    const page = this.#host.visibility?.hidden() === true ? undefined : this.#pages.at(-1);
    const told = this.#told;
    if (page === undefined) {
      this.#host.timers.clearTimeout(this.#repeat);
      if (told === undefined) return;
      this.#host.send({ t: 'presence', subject: told.subject, state: 'left' });
      this.#told = undefined;
      runInAction(() => this.#lists.delete(told.subject));
      return;
    }
    if (!repeat && told?.subject === page.subject && told.state === page.state) return;
    this.#host.timers.clearTimeout(this.#repeat);
    if (!this.#host.send({ t: 'presence', subject: page.subject, state: page.state })) return;
    if (told !== undefined && told.subject !== page.subject) {
      runInAction(() => this.#lists.delete(told.subject));
    }
    this.#told = { subject: page.subject, state: page.state };
    this.#repeat = this.#host.timers.setTimeout(() => this.#announce(true), PRESENCE_REPEAT_MS);
  }
}
