/**
 * Records what stays open (SPEC-023 §4.5; PLAN-023 S20): a page open for 1 s is recorded, one left
 * sooner is not (so `J`/`K` records only where the user stops, E40), and one target is recorded
 * at most once per 10 s per tab. Pure of React and of the store.
 */
export type OpenedTarget = { readonly issue: string } | { readonly user: string };

export const DWELL_MS = 1_000;
export const REPEAT_MS = 10_000;

export interface RecorderDeps {
  readonly record: (target: OpenedTarget) => void;
  readonly now: () => number;
  /** Runs `run` after `ms`; the answer cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
}

export function createRecorder(deps: RecorderDeps) {
  const last = new Map<string, number>();
  return {
    /** Call when the page opens; call the answer when it closes or shows something else. */
    opened(target: OpenedTarget): () => void {
      return deps.after(DWELL_MS, () => {
        const key = 'issue' in target ? `issue:${target.issue}` : `user:${target.user}`;
        const at = deps.now();
        const before = last.get(key);
        if (before !== undefined && at - before < REPEAT_MS) return;
        last.set(key, at);
        deps.record(target);
      });
    },
  };
}
