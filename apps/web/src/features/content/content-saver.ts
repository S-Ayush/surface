// The content save controller (SPEC-045 §4.1), shared by every kind of content through a
// `ContentAdapter`; it began as the description's (SPEC-012 §3.4 item 3, AC-12, E5, D31; SPEC-011 §3.3, D17;
// PLAN-012 S4b). Pure of React and of the store: the page feeds it what the user types, and it
// watches the replica's row and the store's queue itself (`ContentSource`), so it keeps
// working after the page closed, until what it holds is sent.
//
// - Saves after 2 s without typing, on blur, on `Mod+Enter` and when the page is hidden or closed,
//   only when the text differs from what it was based on (D17: a same-text save would only raise
//   the version).
// - One save in flight. A save asked for meanwhile waits and is sent after the first is
//   confirmed, from the version that save made (its `baseVersion` + 1: the server raises it by
//   exactly one).
// - **Never sends on a predicted version** (D31). While a change to this description that isn't
//   one of this saver's own saves (known by their `localKey`) is unconfirmed (an earlier
//   page's save still queued, or the issue's create), the replica's version is the overlay's
//   prediction: the saver keeps the text and sends nothing. Once it is confirmed or refused, the
//   replica holds the server's row: when its text is what the saver was building on, saves
//   continue from its version; with nothing unsaved the editor follows it (E5); otherwise the
//   banner shows (that save was refused, or someone saved after it).
// - On `CONFLICT` (someone saved in between) the user's text stays, a queued save is dropped, not
//   sent, and nothing more is saved until **Discard and reload** (D17: a second save on a stale
//   base could otherwise overwrite the other person's text).
// - A remote save while the user has unsaved text keeps the text (E5); the next save gets the
//   conflict. Without unsaved text the editor takes the remote text and version.
// - **Merging** (SPEC-045 §4.3), for an adapter with `valid`: the `CONFLICT` doesn't raise the
//   banner at once. The saver waits for the newer version and merges its text into it; a clean,
//   valid merge is shown (`onApply`) and saved against that version, at most 3 times without a
//   confirmation. Otherwise the banner: **Review and merge** (`resolve`), **Overwrite** or
//   **Discard mine** (`discardAndReload`). Nothing held in conflict is ever dropped: the saver stays
//   until it is answered, and `unsent` tells the page that closing the tab would lose it.
// - A save that referenced another issue's file is stored pointing at this issue's copy (SPEC-014
//   §4.3). Once the replica holds that save, the saver takes the copies' ids, in its base and in
//   the text typed since, so later saves send them and don't copy again (PLAN-014 S4b review).
import { mergeDocs, sameDocJson, type DocMergePart, type DocNodeJSON } from '@surface/domain';
import { fileSrcRenames, renameFileSrcs } from '@surface/editor/schema';

/** SPEC-012 §3.4 item 3: the idle time before a save. */
export const CONTENT_IDLE_MS = 2000;
/** Automatic merges in a row without a confirmed save before the banner shows (SPEC-045 §4.3). */
export const MAX_AUTO_MERGES = 3;

/** What differs from one kind of content to another (SPEC-045 §4.1). */
export interface ContentAdapter {
  /** The `CONFLICT` message of a stale `baseVersion`. */
  readonly staleMessage: string;
  /** A send that threw something without a message. */
  readonly failedMessage: string;
  notSaved(subject: string): string;
  /** The subject can't be opened any more: says no more for lost access than for a delete. */
  lost(subject: string): string;
  conflictAfterClose(subject: string): string;
  abandoned(subject: string): string;
  /** Whether a merged document may be saved. Without it, a conflict is never merged. */
  readonly valid?: (doc: DocNodeJSON) => boolean;
  /** Whether this app can hold `doc` in full. One it can't is never merged or written over. */
  readonly readable?: (doc: DocNodeJSON) => boolean;
}

/** The banner's message when the other version holds what this app can't. */
export const NEWER_VERSION_MESSAGE =
  'This was changed by a newer version of Surface. Reload the page to see it.';

/** The banner's message when the merged text can't be saved. */
export const MERGE_INVALID_MESSAGE = 'Both versions together are too long. Choose what to keep.';

/**
 * The places of a conflict, for the dialog. `base`: what both started from; without one that can
 * be trusted, the two documents are one place.
 */
export function reviewParts(
  base: DocNodeJSON | undefined,
  mine: DocNodeJSON,
  theirs: DocNodeJSON,
  valid?: (doc: DocNodeJSON) => boolean,
): readonly DocMergePart[] {
  const whole = (doc: DocNodeJSON) => doc.content ?? [];
  if (base === undefined) {
    return [{ kind: 'conflict', base: [], mine: whole(mine), theirs: whole(theirs) }];
  }
  const merged = mergeDocs(base, mine, theirs);
  // A merge that can't be saved leaves nothing to choose: offer one side or the other.
  if (merged.kind === 'clean' && valid?.(merged.doc) === false) {
    return [{ kind: 'conflict', base: whole(base), mine: whole(mine), theirs: whole(theirs) }];
  }
  return merged.kind === 'conflict'
    ? merged.parts
    : [{ kind: 'merged', blocks: whole(merged.doc) }];
}

/** A description and the version it has on the server. */
export interface SavedContent {
  readonly doc: DocNodeJSON;
  readonly version: number;
}

/** How one `issue.updateDescription` ended. */
export type ContentSendResult =
  | { readonly kind: 'confirmed' }
  /** A stale `baseVersion`: someone saved since (SPEC-011 §6.4). */
  | { readonly kind: 'conflict' }
  /** Any other refusal: the text stays, the next edit tries again. The shell reports it too once
   * the page is closed (`shown()`), so the saver reports it only while attached. */
  | { readonly kind: 'refused'; readonly message: string };

export interface ContentTimers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** One read of the replica's description and the store's queue, taken together. */
export interface ContentSnapshot {
  /** The replica's row; undefined when it holds none (the issue left the replica). */
  readonly saved: SavedContent | undefined;
  /**
   * The page's subject can't be edited any more here (deleted, archived, access lost). Without
   * it, a missing row says so.
   */
  readonly gone?: boolean;
  /**
   * The store is reloading (access changed, a resync): rows may be missing and nothing can be
   * sent, so the text waits.
   */
  readonly unready?: boolean;
  /**
   * The store the saver sends to is gone (the session changed, the store closed) or lost its
   * queue: a save in flight will never be answered, and nothing more can be sent.
   */
  readonly abandoned?: boolean;
  /** The `localKey` of each unconfirmed change to this description in the queue. */
  readonly changes: readonly string[];
  /** The store's recent refusals of changes to this description, by `localKey`. */
  readonly refusals: readonly { readonly key: string; readonly message: string }[];
}

/** The store as the saver watches it. */
export interface ContentSource {
  read(): ContentSnapshot;
  /** Calls `changed` after anything `read` reads may have changed; returns the stop. */
  watch(changed: () => void): () => void;
}

export interface ContentSaveDeps {
  /**
   * Sends one save. `shown()` says, when asked, whether the page is still attached and shows a
   * refusal itself (the banner or a toast); after it closed, the shell's toast should. `queued`
   * gets the mutation's `localKey` (`DispatchOptions.onQueued`). A send that throws never
   * reached the store, so the saver reports it whether attached or not.
   */
  send(
    input: { baseVersion: number; description: DocNodeJSON },
    shown: () => boolean,
    queued: (key: string) => void,
  ): Promise<ContentSendResult>;
  readonly adapter: ContentAdapter;
  readonly source: ContentSource;
  readonly timers: ContentTimers;
  /**
   * Runs a read after the store's changes settle (default: a microtask), so one read sees what a
   * sequence of actions did together (the queue and the overlay change in separate actions).
   */
  readonly schedule?: (run: () => void) => void;
  /**
   * The text in `doc` wasn't saved, or may not be: a toast that offers it, since it may be the only
   * copy.
   */
  onRefused?(message: string, doc: DocNodeJSON): void;
  /** The banner came up, or stayed up, with no page to show it (SPEC-045 §4.3 item 6). */
  onConflictAway?(): void;
  /** The issue as the user knows it, for those toasts ("ENG-42"). */
  readonly subject?: string;
  /** The saver stopped watching: the page closed and nothing is held (the registry forgets it). */
  onStopped?(): void;
}

export interface ContentSaveState {
  /** What the editor shows: the user's text, or the replica's when there is nothing unsaved. */
  readonly doc: DocNodeJSON;
  /** The banner is up (§3.4 item 3). */
  readonly conflict: boolean;
  /**
   * Why, when it isn't the stale base: an earlier save of this text was refused for another
   * reason (too long, the issue deleted), and its message says so.
   */
  readonly conflictMessage: string | undefined;
  /** The newer version holds what this app can't: nothing may be written over it. */
  readonly newer: boolean;
  /** The newer version, while the banner is up. */
  readonly theirs: SavedContent | undefined;
  /** What the text and `theirs` both started from; undefined when that can't be known. */
  readonly mergeBase: DocNodeJSON | undefined;
  /** A save is in flight. */
  readonly saving: boolean;
  /** The text differs from what it is based on. */
  readonly dirty: boolean;
}

export class ContentSaver {
  readonly #deps: ContentSaveDeps;
  /** What the user's text is based on: the last description loaded or confirmed. */
  #base: SavedContent;
  /** `#base` was read while another change to it was unconfirmed: its version is a prediction. */
  #predicted: boolean;
  /** The replica's latest description (it may be newer than `#base`, or predicted). */
  #remote: SavedContent;
  /** Unconfirmed changes to this description that aren't this saver's, by `localKey`. */
  #foreign: readonly string[];
  /** Every foreign change seen while predicted: a refusal among them explains a conflict. */
  readonly #seen = new Set<string>();
  /** This saver's own saves, by `localKey`, until they are answered. */
  readonly #own = new Set<string>();
  #refusals: ContentSnapshot['refusals'] = [];
  #doc: DocNodeJSON;
  #inFlight = false;
  #queued = false;
  #conflict = false;
  #conflictMessage: string | undefined = undefined;
  /** The base version of a refused stale save, until the newer version is here to merge with. */
  #stale: number | undefined = undefined;
  /** The base the conflicting text was built on can't be trusted. */
  #blind = false;
  /** An overwrite is on its way: if it is refused too, ask again rather than merge. */
  #manual = false;
  #merges = 0;
  /** The subject left while text was unsent: nothing can be saved, and the text was offered. */
  #gone = false;
  #unready = false;
  #sent: DocNodeJSON | undefined = undefined;
  readonly #appliers = new Set<(doc: DocNodeJSON) => void>();
  #attached = false;
  #timer: unknown = undefined;
  #stopWatching: (() => void) | undefined = undefined;
  #readScheduled = false;
  /** The store went away: a save in flight is abandoned, and nothing more happens. */
  #dead = false;
  /** The abandonment was reported (once is enough). */
  #deadReported = false;
  #state: ContentSaveState;
  readonly #listeners = new Set<() => void>();

  /** `fallback`: the row the page rendered, if the store's read has none. */
  constructor(fallback: SavedContent, deps: ContentSaveDeps) {
    this.#deps = deps;
    const snapshot = deps.source.read();
    const initial = snapshot.saved ?? fallback;
    this.#base = initial;
    this.#remote = initial;
    this.#foreign = snapshot.changes;
    this.#refusals = snapshot.refusals;
    this.#predicted = snapshot.changes.length > 0;
    for (const key of snapshot.changes) this.#seen.add(key);
    this.#doc = initial.doc;
    this.#state = this.#snapshot();
  }

  /** The current state; the same object until something changes (`useSyncExternalStore`). */
  readonly getState = (): ContentSaveState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /**
   * Called at once when the saver changes the text itself (a merge, a newer version followed), so
   * the editor holds it before the next keystroke.
   */
  readonly onApply = (apply: (doc: DocNodeJSON) => void): (() => void) => {
    this.#appliers.add(apply);
    return () => {
      this.#appliers.delete(apply);
    };
  };

  /** Text that is nowhere but here: closing the tab now would lose it. */
  get unsent(): boolean {
    if (this.#dead || this.#gone || !this.#dirty()) return false;
    if (this.#conflict || this.#stale !== undefined) return true;
    if (this.#inFlight) return this.#sent !== undefined && !sameDocJson(this.#doc, this.#sent);
    return this.#queued && (this.#blocked() || this.#unready);
  }

  /** **Overwrite**: the text is saved over the newer version, which is returned. */
  overwrite(): DocNodeJSON | undefined {
    if (!this.#conflict || this.#gone || !this.#readable()) return undefined;
    const theirs = this.#remote;
    this.#leaveConflict();
    this.#manual = true;
    this.#base = theirs;
    this.saveNow();
    this.#emit();
    return theirs.doc;
  }

  /**
   * **Save merged**: `doc` is saved over version `against`. False, and nothing changes, when a
   * newer one arrived since the dialog was drawn.
   */
  resolve(doc: DocNodeJSON, against: number): boolean {
    if (!this.#conflict || this.#gone || this.#remote.version !== against) return false;
    if (!this.#readable()) return false;
    this.#leaveConflict();
    this.#manual = false;
    this.#merges = 0;
    this.#base = this.#remote;
    this.#show(doc);
    this.saveNow();
    this.#emit();
    return true;
  }

  /** The user typed. In conflict nothing is saved until the banner is answered. */
  edit(doc: DocNodeJSON): void {
    this.#doc = doc;
    this.#emit();
    this.#clearTimer();
    if (this.#dead) {
      // Typing into a page whose store went away: nothing will save it, so say so once.
      if (this.#attached && this.#dirty()) this.#reportAbandoned();
      return;
    }
    if (this.#conflict || !this.#dirty()) return;
    this.#arm();
  }

  /** The editor lost focus: save now. */
  blur(): void {
    this.saveNow();
  }

  /** Blur, `Mod+Enter`, the idle timer, the page hidden or closed. */
  saveNow(): void {
    this.#clearTimer();
    if (this.#dead || this.#gone || !this.#dirty()) return;
    // Read now: a page that closes because its subject left may do so before the store's read.
    const now = this.#deps.source.read();
    this.#unready = now.unready === true;
    if (now.abandoned !== true && this.#unready) {
      this.#queued = true;
      return;
    }
    if (now.abandoned !== true && (now.gone ?? now.saved === undefined)) {
      this.#rowGone();
      if (this.#gone) return;
    }
    if (this.#conflict || this.#stale !== undefined) return;
    // One in flight; and nothing goes out on a predicted version: it waits for the confirmation.
    if (this.#inFlight || this.#blocked()) {
      this.#queued = true;
      return;
    }
    void this.#send();
  }

  /** **Discard and reload**: the replica's current description and version (AC-12). */
  discardAndReload(): void {
    this.#clearTimer();
    this.#leaveConflict();
    this.#manual = false;
    this.#merges = 0;
    this.#queued = false;
    this.#base = this.#remote;
    this.#predicted = this.#blocked();
    this.#show(this.#remote.doc);
    this.#emit();
    this.#stopWhenIdle();
  }

  /**
   * The page shows this description (an effect): the saver watches the store. The returned
   * detach is the page closing: what is unsaved is sent now, nothing waits on a timer, and the
   * saver keeps watching until what it holds is sent (a save in flight, one queued after it, or
   * one waiting for an earlier change's confirmation). React's StrictMode may detach and attach
   * again.
   */
  attach(): () => void {
    this.#attached = true;
    if (this.#dead) {
      return () => {
        this.#attached = false;
      };
    }
    this.#stopWatching ??= this.#deps.source.watch(() => {
      this.#scheduleRead();
    });
    // Anything that changed between the page's render and now.
    this.#scheduleRead();
    return () => {
      this.#attached = false;
      this.saveNow();
      this.#stopWhenIdle();
      // Next turn: React's StrictMode detaches and attaches again at once.
      queueMicrotask(() => {
        if (!this.#attached && this.#conflict && !this.#gone) this.#deps.onConflictAway?.();
      });
    };
  }

  /** Whether the saver still watches the store (for tests: it must not leak). */
  get watching(): boolean {
    return this.#stopWatching !== undefined;
  }

  /** A change to this description other than this saver's own saves is unconfirmed. */
  #blocked(): boolean {
    return this.#foreign.length > 0;
  }

  #scheduleRead(): void {
    if (this.#readScheduled) return;
    this.#readScheduled = true;
    const run = () => {
      this.#readScheduled = false;
      this.#read();
    };
    if (this.#deps.schedule) this.#deps.schedule(run);
    else queueMicrotask(run);
  }

  #read(): void {
    if (this.#stopWatching === undefined) return;
    const snapshot = this.#deps.source.read();
    if (snapshot.abandoned === true) {
      this.#abandon();
      return;
    }
    this.#unready = snapshot.unready === true;
    if (this.#unready) return;
    this.#refusals = snapshot.refusals;
    this.#foreign = snapshot.changes.filter((key) => !this.#own.has(key));
    for (const key of this.#foreign) this.#seen.add(key);
    // No row: the issue left the replica (the page goes read-only); keep what is held.
    const saved = snapshot.saved;
    // The same row read again stays the same object, so the banner doesn't redraw.
    if (
      saved !== undefined &&
      (saved.version !== this.#remote.version || !sameDocJson(saved.doc, this.#remote.doc))
    ) {
      this.#remote = saved;
    }
    if (snapshot.gone ?? saved === undefined) this.#rowGone();
    else if (this.#gone) {
      // It is back: saving goes on.
      this.#gone = false;
      if (!this.#conflict && this.#dirty()) this.#arm();
    }
    this.#settle(false);
  }

  async #send(): Promise<void> {
    if (this.#gone) return;
    const sent = this.#doc;
    const baseVersion = this.#base.version;
    this.#inFlight = true;
    this.#sent = sent;
    this.#emit();
    let result: ContentSendResult;
    let key: string | undefined;
    try {
      result = await this.#deps.send(
        { baseVersion, description: sent },
        () => this.#attached,
        (queuedKey) => {
          key = queuedKey;
          this.#own.add(queuedKey);
        },
      );
    } catch (error) {
      result = {
        kind: 'refused',
        message: error instanceof Error ? error.message : this.#deps.adapter.failedMessage,
      };
    }
    if (key !== undefined) this.#own.delete(key);
    if (this.#dead) return;
    this.#inFlight = false;
    // After the page closed, text typed after this save goes with it: the store reports this
    // save's refusal, and the saver says the later text wasn't saved either.
    const laterDropped = !this.#attached && !sameDocJson(this.#doc, sent);
    if (result.kind === 'conflict' && this.#deps.adapter.valid !== undefined) {
      // Text typed since stays: the merge takes what is here then.
      this.#queued = false;
      this.#clearTimer();
      this.#stale = baseVersion;
      this.#settle(false);
      return;
    }
    if (result.kind === 'conflict') {
      // D17: never send the queued save; its base is stale too.
      this.#enterConflict(undefined);
      if (laterDropped) this.#report(this.#deps.adapter.notSaved(this.#subject()));
      this.#stopWhenIdle();
      return;
    }
    if (result.kind === 'refused') {
      this.#queued = false;
      // With the text as it is now, which holds anything typed since the save.
      this.#report(result.message);
      this.#emit();
      this.#stopWhenIdle();
      return;
    }
    // The server raised the version by one from the base this save was sent with.
    this.#base = { doc: sent, version: baseVersion + 1 };
    this.#predicted = false;
    this.#manual = false;
    this.#merges = 0;
    this.#settle(true);
  }

  /**
   * After a confirmation or a read of the store: check a predicted base once nothing else is
   * unconfirmed, send what waited, follow the replica when nothing is unsaved. `confirmed`: this
   * saver's own save was just confirmed.
   */
  #settle(confirmed: boolean): void {
    if (this.#inFlight || this.#conflict) {
      this.#emit();
      this.#stopWhenIdle();
      return;
    }
    if (this.#stale !== undefined) {
      if (!this.#blocked() && this.#remote.version > this.#stale) this.#merge();
      else this.#emit();
      return;
    }
    if (this.#blocked()) {
      // The replica shows the unconfirmed change; with nothing unsaved, show it too, but never
      // save on its version.
      if (!this.#dirty()) {
        this.#base = this.#remote;
        this.#doc = this.#remote.doc;
        this.#predicted = true;
      }
      this.#emit();
      return;
    }
    if (this.#predicted) {
      // Nothing else is unconfirmed, so the replica holds the server's row.
      const server = this.#remote;
      this.#predicted = false;
      const dirty = this.#dirty();
      if (
        dirty &&
        !sameDocJson(server.doc, this.#base.doc) &&
        !sameDocJson(server.doc, this.#doc)
      ) {
        // The text this saver built on was refused, or overwritten since: D17's banner, with the
        // refusal's own reason when it wasn't the stale base. With no page to show it, a toast.
        const reason = this.#refusalReason();
        // The base was a prediction the server may never have had: never merge against it.
        this.#blind = true;
        this.#enterConflict(reason);
        if (!this.#attached && this.#deps.adapter.valid === undefined) {
          this.#report(
            reason === undefined
              ? this.#deps.adapter.conflictAfterClose(this.#subject())
              : this.#deps.adapter.notSaved(this.#subject()),
          );
        }
        this.#seen.clear();
        this.#stopWhenIdle();
        return;
      }
      // Building on the server's row; with nothing unsaved, showing it (E5).
      this.#base = server;
      if (!dirty) this.#doc = server.doc;
    }
    this.#seen.clear();
    this.#adoptFileRenames();
    if (this.#queued) {
      this.#queued = false;
      if (this.#dirty()) {
        void this.#send();
        return;
      }
    }
    this.#reconcile();
    // Unsaved text with nothing scheduled after a confirmation (typed back to the old base while
    // the save was in flight): the idle timer picks it up, or, once the page closed, a save now.
    if (confirmed && this.#dirty() && this.#timer === undefined) {
      if (this.#attached) this.#arm();
      else {
        this.saveNow();
        if (this.#inFlight) return;
      }
    }
    this.#emit();
    this.#stopWhenIdle();
  }

  /** A refusal of an earlier change that isn't the stale base: its message. */
  #refusalReason(): string | undefined {
    for (const { key, message } of this.#refusals) {
      if (this.#seen.has(key) && message !== this.#deps.adapter.staleMessage) return message;
    }
    return undefined;
  }

  /**
   * The replica holds the save this saver's text is based on, stored with its files renamed to
   * this issue's copies (§4.3) and otherwise as sent: take the stored ids. Only the srcs change,
   * so the editor updates those nodes in place (the cursor and later typing stay).
   */
  #adoptFileRenames(): void {
    const remote = this.#remote;
    if (remote.version !== this.#base.version || remote.doc === this.#base.doc) return;
    const renamed = fileSrcRenames(this.#base.doc, remote.doc);
    if (renamed === undefined || renamed.size === 0) return;
    this.#base = remote;
    this.#doc = renameFileSrcs(this.#doc, renamed);
  }

  /** Without unsaved text, follow the replica (E5's other half). */
  #reconcile(): void {
    if (this.#dirty()) return;
    const remote = this.#remote;
    // An older answer (the replica not caught up with this tab's confirmed save) is ignored.
    if (remote.version < this.#base.version) return;
    if (remote.version === this.#base.version && sameDocJson(remote.doc, this.#base.doc)) return;
    this.#base = remote;
    this.#show(remote.doc);
  }

  /** The newer version is here: merge into it, or ask (SPEC-045 §4.3 items 2 and 3). */
  #merge(): void {
    const theirs = this.#remote;
    this.#stale = undefined;
    if (!this.#readable()) {
      this.#enterConflict(undefined);
      this.#stopWhenIdle();
      return;
    }
    const merged = mergeDocs(this.#base.doc, this.#doc, theirs.doc);
    const fits = merged.kind === 'clean' && this.#deps.adapter.valid?.(merged.doc) === true;
    if (merged.kind === 'clean' && fits && !this.#manual && this.#merges < MAX_AUTO_MERGES) {
      this.#merges += 1;
      this.#base = theirs;
      this.#show(merged.doc);
      this.saveNow();
      this.#emit();
      this.#stopWhenIdle();
      return;
    }
    this.#enterConflict(merged.kind === 'clean' && !fits ? MERGE_INVALID_MESSAGE : undefined);
    this.#stopWhenIdle();
  }

  /** Whether this app can hold the newest version in full. */
  #readable(): boolean {
    return this.#deps.adapter.readable?.(this.#remote.doc) ?? true;
  }

  #show(doc: DocNodeJSON): void {
    if (sameDocJson(doc, this.#doc)) return;
    this.#doc = doc;
    for (const apply of this.#appliers) apply(doc);
  }

  #leaveConflict(): void {
    this.#conflict = false;
    this.#conflictMessage = undefined;
    this.#stale = undefined;
    this.#blind = false;
  }

  /**
   * The issue left the replica (deleted, archived, access lost) with text that is only here: say so
   * once, with the text to copy, and keep it in case the row returns (SPEC-045 E-6). A save in
   * flight with all of it reports its own refusal.
   */
  #rowGone(): void {
    if (this.#gone || this.#dead || !this.#dirty()) return;
    if (this.#inFlight && this.#sent !== undefined && sameDocJson(this.#doc, this.#sent)) return;
    this.#gone = true;
    this.#queued = false;
    this.#clearTimer();
    this.#report(this.#deps.adapter.lost(this.#subject()));
    this.#emit();
  }

  /** Once the page closed and nothing is in flight or waiting to be sent, stop watching. */
  #stopWhenIdle(): void {
    if (this.#attached || this.#stopWatching === undefined) return;
    const waiting = this.#queued && !this.#conflict && this.#dirty();
    // Held for a merge or the user's answer: the only copy.
    const held =
      this.#deps.adapter.valid !== undefined &&
      (this.#conflict || this.#stale !== undefined) &&
      this.#dirty();
    if (this.#inFlight || waiting || held) return;
    this.#stop();
  }

  #stop(): void {
    this.#clearTimer();
    this.#stopWatching?.();
    this.#stopWatching = undefined;
    this.#deps.onStopped?.();
  }

  /**
   * The store went away with a save in flight or text unsent (the session changed, the store
   * closed or lost its queue): the save will never be answered. Say so, and stop.
   */
  #abandon(): void {
    const kept = this.#deps.adapter.valid === undefined ? !this.#conflict : true;
    const held = this.#inFlight || (this.#dirty() && kept);
    this.#dead = true;
    this.#inFlight = false;
    this.#queued = false;
    if (held) this.#reportAbandoned();
    this.#emit();
    this.#stop();
  }

  #reportAbandoned(): void {
    if (this.#deadReported) return;
    this.#deadReported = true;
    this.#report(this.#deps.adapter.abandoned(this.#subject()));
  }

  #report(message: string): void {
    this.#deps.onRefused?.(message, this.#doc);
  }

  #subject(): string {
    return this.#deps.subject ?? 'issue';
  }

  #enterConflict(message: string | undefined): void {
    this.#conflict = true;
    this.#conflictMessage = message;
    this.#queued = false;
    this.#clearTimer();
    this.#emit();
    if (!this.#attached) this.#deps.onConflictAway?.();
  }

  #arm(): void {
    this.#timer = this.#deps.timers.setTimeout(() => {
      this.#timer = undefined;
      this.saveNow();
    }, CONTENT_IDLE_MS);
  }

  #dirty(): boolean {
    return !sameDocJson(this.#doc, this.#base.doc);
  }

  #clearTimer(): void {
    if (this.#timer === undefined) return;
    this.#deps.timers.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #snapshot(): ContentSaveState {
    return {
      doc: this.#doc,
      conflict: this.#conflict && !this.#gone,
      conflictMessage:
        this.#conflict && !this.#readable() ? NEWER_VERSION_MESSAGE : this.#conflictMessage,
      newer: this.#conflict && !this.#readable(),
      theirs: this.#conflict && !this.#gone ? this.#remote : undefined,
      mergeBase: this.#conflict && !this.#blind ? this.#base.doc : undefined,
      saving: this.#inFlight,
      dirty: this.#dirty(),
    };
  }

  #emit(): void {
    const next = this.#snapshot();
    const now = this.#state;
    if (
      next.doc === now.doc &&
      next.conflict === now.conflict &&
      next.conflictMessage === now.conflictMessage &&
      next.newer === now.newer &&
      next.theirs === now.theirs &&
      next.mergeBase === now.mergeBase &&
      next.saving === now.saving &&
      next.dirty === now.dirty
    ) {
      return;
    }
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }
}
