// Scope, started and completed over time (SPEC-032 §7, SPEC-033 §7). The numbers come from the
// server, so the panel says so when they can't be loaded.
import { ProgressBar } from '@surface/ui';
import type { AnyOperation, InputOf } from '@surface/operations';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import styles from './planning.module.css';

interface Amount {
  readonly count: number;
  readonly points: number;
}
interface Totals {
  readonly scope: Amount;
  readonly started: Amount;
  readonly completed: Amount;
}
export interface Progress {
  readonly totals: Totals;
  readonly series: readonly { readonly at: string; readonly totals: Totals }[];
}

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly progress: Progress }
  | { readonly kind: 'unavailable'; readonly message: string };

/** Reads a progress query again whenever `version` changes. */
export function useProgress<Op extends AnyOperation, Output extends z.ZodType>(
  op: Op & { readonly output: Output },
  input: InputOf<Op>,
  read: (result: z.output<Output>) => Progress,
  version: string,
): State {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const key = JSON.stringify(input);
  useEffect(() => {
    let current = true;
    const send = csrfFetch(
      (url, init) => window.fetch(url, init),
      () => document.cookie,
    );
    void postOperation(send, op, input).then((answer) => {
      if (!current) return;
      setState(
        answer.ok
          ? { kind: 'ready', progress: read(answer.result) }
          : {
              kind: 'unavailable',
              message:
                answer.code === 'UNREACHABLE' ? 'Progress is available online' : answer.message,
            },
      );
    });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `input`; `read` is pure.
  }, [op, key, version]);
  return state;
}

function points(progress: Progress, pick: keyof Totals): string {
  const max = Math.max(1, ...progress.series.map((p) => p.totals.scope.points));
  const last = Math.max(1, progress.series.length - 1);
  return progress.series
    .map(
      (p, i) => `${String((i / last) * 100)},${String(100 - (p.totals[pick].points / max) * 100)}`,
    )
    .join(' ');
}

export function ProgressPanel({ state }: { state: State }) {
  if (state.kind === 'loading') return null;
  if (state.kind === 'unavailable') return <p className={styles.muted}>{state.message}</p>;
  const { totals } = state.progress;
  const percent =
    totals.scope.points === 0
      ? 0
      : Math.round((totals.completed.points / totals.scope.points) * 100);
  return (
    <section className={styles.section} aria-label="Progress">
      <ProgressBar value={percent} aria-label="Completed" />
      <table>
        <caption className={styles.heading}>{`${String(percent)}% completed`}</caption>
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">Issues</th>
            <th scope="col">Points</th>
          </tr>
        </thead>
        <tbody>
          {(['scope', 'started', 'completed'] as const).map((row) => (
            <tr key={row}>
              <th scope="row">
                {row === 'scope' ? 'Scope' : row === 'started' ? 'Started' : 'Completed'}
              </th>
              <td>{totals[row].count}</td>
              <td>{totals[row].points}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {state.progress.series.length > 1 && (
        <svg
          className={styles.graph}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline className={styles.scope} points={points(state.progress, 'scope')} />
          <polyline className={styles.started} points={points(state.progress, 'started')} />
          <polyline className={styles.completed} points={points(state.progress, 'completed')} />
        </svg>
      )}
    </section>
  );
}
