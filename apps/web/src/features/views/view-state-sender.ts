/**
 * Saves display changes (SPEC-021 §3.6, §9; PLAN-021 S16). One sender per store owns
 * `viewPreference.set`, the full state and the 500 ms debounce, with one timer per target, so a
 * change to one tab never drops or overwrites another tab's. A waiting state lives only here,
 * never in the sync store; once sent, the operation's `optimistic` overlay shows it.
 */
import type { ViewState } from '@surface/domain';
import type { MyIssuesTab } from '@surface/domain/model';
import {
  viewPreferenceReset,
  viewPreferenceSet,
  viewSetDefaultDisplay,
  type InputOf,
} from '@surface/operations';
import type { MutationOutcome, SyncStore } from '@surface/sync-client';
import { useCallback, useSyncExternalStore } from 'react';
import { useSyncStore } from '@surface/sync-react';

export type ViewStateTarget =
  | { readonly team: string; readonly tab: 'all' | 'active' | 'backlog' }
  | { readonly view: string }
  | { readonly myIssues: MyIssuesTab }
  | { readonly label: string };

export const VIEW_STATE_DEBOUNCE_MS = 500;

export function viewStateTargetKey(target: ViewStateTarget): string {
  if ('team' in target) return `team:${target.team}:${target.tab}`;
  if ('view' in target) return `view:${target.view}`;
  if ('myIssues' in target) return `myIssues:${target.myIssues}`;
  return `label:${target.label}`;
}

type SenderOp =
  typeof viewPreferenceSet | typeof viewPreferenceReset | typeof viewSetDefaultDisplay;

export interface SenderDeps {
  dispatch<Op extends SenderOp>(op: Op, input: InputOf<Op>): Promise<MutationOutcome>;
}

interface Waiting {
  readonly target: ViewStateTarget;
  readonly state: ViewState;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class ViewStateSender {
  readonly #deps: SenderDeps;
  readonly #waiting = new Map<string, Waiting>();
  readonly #listeners = new Set<() => void>();
  #disposed = false;

  constructor(deps: SenderDeps) {
    this.#deps = deps;
  }

  /** A store that can't take the change drops it, as the draft adapter does. */
  #send<Op extends SenderOp>(op: Op, input: InputOf<Op>): Promise<boolean> {
    try {
      return this.#deps.dispatch(op, input).then(
        (outcome) => outcome.status === 'confirmed',
        () => false,
      );
    } catch {
      return Promise.resolve(false);
    }
  }

  #drop(key: string): Waiting | undefined {
    const waiting = this.#waiting.get(key);
    if (waiting === undefined) return undefined;
    clearTimeout(waiting.timer);
    this.#waiting.delete(key);
    return waiting;
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  #flushOne(key: string): void {
    const waiting = this.#drop(key);
    if (waiting === undefined) return;
    void this.#send(viewPreferenceSet, { target: waiting.target, display: waiting.state });
    this.#notify();
  }

  /** The user changed the display: `state` is the full state, sent after the last change. */
  setViewState(target: ViewStateTarget, state: ViewState): void {
    if (this.#disposed) return;
    const key = viewStateTargetKey(target);
    this.#drop(key);
    const timer = setTimeout(() => {
      this.#flushOne(key);
    }, VIEW_STATE_DEBOUNCE_MS);
    this.#waiting.set(key, { target, state, timer });
    this.#notify();
  }

  /** The waiting change goes first, so an older one can never be sent after the reset. */
  resetViewState(target: ViewStateTarget): Promise<boolean> {
    this.#drop(viewStateTargetKey(target));
    const sent = this.#send(viewPreferenceReset, { target });
    this.#notify();
    return sent;
  }

  /** "Set display as default for everyone": a team tab or a custom view only. */
  setViewStateDefault(target: ViewStateTarget, state: ViewState): Promise<boolean> {
    if (!('team' in target) && !('view' in target)) return Promise.resolve(false);
    this.#drop(viewStateTargetKey(target));
    const sent = this.#send(viewSetDefaultDisplay, { target, display: state });
    this.#notify();
    return sent;
  }

  /** The state the screen shows while a change waits; undefined when none waits. */
  pendingViewState(target: ViewStateTarget): ViewState | undefined {
    return this.#waiting.get(viewStateTargetKey(target))?.state;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Navigation, or the page closing: every waiting change is sent now. */
  flush(): void {
    for (const key of [...this.#waiting.keys()]) this.#flushOne(key);
  }

  dispose(): void {
    this.flush();
    this.#disposed = true;
  }
}

const senders = new WeakMap<SyncStore, ViewStateSender>();

/** The store's one sender; a replaced store gets a new one. */
export function viewStateSenderFor(store: SyncStore): ViewStateSender {
  let sender = senders.get(store);
  if (sender === undefined) {
    sender = new ViewStateSender({ dispatch: (op, input) => store.dispatch(op, input) });
    senders.set(store, sender);
  }
  return sender;
}

/** What the screen shows: the waiting change of this target, else the resolved state. */
export function useViewState(target: ViewStateTarget, resolved: ViewState): ViewState {
  const store = useSyncStore();
  const sender = viewStateSenderFor(store);
  const subscribe = useCallback((listener: () => void) => sender.subscribe(listener), [sender]);
  const pending = useSyncExternalStore(subscribe, () => sender.pendingViewState(target));
  return pending ?? resolved;
}
