// The issues a bulk change left out, for the toast's "Show all" (SPEC-022 §3.2 item 5, E29). A plain
// module store like `picker-request.ts`, so the sender needs no component; `BulkSkippedDialog`
// shows it.
export interface SkippedRow {
  /** `ENG-42`, or the reference the patch used when this device can't name it. */
  readonly name: string;
  readonly reason: string;
}

export interface SkippedList {
  /** The toast's sentence. */
  readonly message: string;
  readonly rows: readonly SkippedRow[];
  /** Takes back what did change (the toast has room for one action, so it is offered here). */
  readonly onUndo?: (() => void) | undefined;
}

let current: SkippedList | undefined;
const listeners = new Set<() => void>();

export const skippedList = {
  show(list: SkippedList | undefined): void {
    current = list;
    for (const listener of listeners) listener();
  },
  snapshot: (): SkippedList | undefined => current,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
