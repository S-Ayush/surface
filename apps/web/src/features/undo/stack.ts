// The undo stack (SPEC-022 §4.3, §3.6; PLAN-022 S22): per tab, in memory, at most 100 entries,
// cleared on reload, sign-out and resync. A new undoable action clears the redo side. Pure data:
// `controller.ts` runs the calls.
import type { AnyOperation, OperationCall } from '@surface/operations';
import type { Expected } from './changed-since.js';

export const UNDO_LIMIT = 100;

/** The whole action as it was dispatched, so redo can send it again and recompute its inverse. */
export interface ForwardAction {
  readonly op: AnyOperation;
  /** The parsed input of the whole action (every chunk). */
  readonly input: unknown;
  /** Set when the store can't work it out at redo time. */
  readonly inverse?: readonly OperationCall[];
}

export interface UndoEntry {
  readonly id: string;
  /** "set status of ENG-42 to Todo". */
  label: string;
  /** The route path without the query, for the "different page" question (D12, E43). */
  readonly page: string;
  forward: ForwardAction;
  /** Null: nothing can be taken back (a barrier); `barrier` says why. */
  inverse: readonly OperationCall[] | null;
  barrier?: string;
  /** What the forward set, per issue, for the "changed since" check (S23). */
  expect?: Expected;
  /** The server has not yet answered the forward (undo then queues after it, E10). */
  state: 'pending' | 'confirmed';
}

export class UndoStack {
  #undo: UndoEntry[] = [];
  #redo: UndoEntry[] = [];
  readonly #listeners = new Set<() => void>();

  /** A new undoable action: it goes on top of the undo side and empties the redo side. */
  push(entry: UndoEntry): void {
    this.#undo = [...this.#undo, entry].slice(-UNDO_LIMIT);
    this.#redo = [];
    this.#emit();
  }

  /** An entry whose forward was refused or never queued is removed wherever it is. */
  remove(id: string): void {
    this.#undo = this.#undo.filter((entry) => entry.id !== id);
    this.#redo = this.#redo.filter((entry) => entry.id !== id);
    this.#emit();
  }

  /** The entry with this id and the side it is on, to change it where it is. */
  find(id: string): { readonly entry: UndoEntry; readonly side: 'undo' | 'redo' } | undefined {
    const undo = this.#undo.find((entry) => entry.id === id);
    if (undo !== undefined) return { entry: undo, side: 'undo' };
    const redo = this.#redo.find((entry) => entry.id === id);
    return redo === undefined ? undefined : { entry: redo, side: 'redo' };
  }

  /** Takes the newest entry off the undo side. */
  popUndo(): UndoEntry | undefined {
    const entry = this.#undo.at(-1);
    if (entry === undefined) return undefined;
    this.#undo = this.#undo.slice(0, -1);
    this.#emit();
    return entry;
  }

  /** Takes the newest entry off the redo side. */
  popRedo(): UndoEntry | undefined {
    const entry = this.#redo.at(-1);
    if (entry === undefined) return undefined;
    this.#redo = this.#redo.slice(0, -1);
    this.#emit();
    return entry;
  }

  /** An undone entry becomes redoable. */
  pushRedo(entry: UndoEntry): void {
    this.#redo = [...this.#redo, entry].slice(-UNDO_LIMIT);
    this.#emit();
  }

  /** A redone entry returns to the undo side without touching the redo side. */
  pushUndo(entry: UndoEntry): void {
    this.#undo = [...this.#undo, entry].slice(-UNDO_LIMIT);
    this.#emit();
  }

  /** Takes one entry off the undo side wherever it is (the toast's Undo on an older entry, E41). */
  takeUndo(id: string): UndoEntry | undefined {
    const entry = this.#undo.find((candidate) => candidate.id === id);
    if (entry === undefined) return undefined;
    this.#undo = this.#undo.filter((candidate) => candidate.id !== id);
    this.#emit();
    return entry;
  }

  peekUndo = (): UndoEntry | undefined => this.#undo.at(-1);
  peekRedo = (): UndoEntry | undefined => this.#redo.at(-1);
  get size(): { readonly undo: number; readonly redo: number } {
    return { undo: this.#undo.length, redo: this.#redo.length };
  }

  clear(): void {
    if (this.#undo.length === 0 && this.#redo.length === 0) return;
    this.#undo = [];
    this.#redo = [];
    this.#emit();
  }

  /** A version number that changes with every change, for `useSyncExternalStore`. */
  #version = 0;
  version = (): number => this.#version;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #emit(): void {
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }
}
