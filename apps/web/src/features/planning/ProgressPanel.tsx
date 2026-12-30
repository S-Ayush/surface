// Scope, started and completed over time (SPEC-032 §7, SPEC-033 §7). The numbers come from the
// server, so the panel says so when they can't be loaded.
import { ProgressBar, VisuallyHidden } from '@surface/ui';
import { formatDueDate } from '@surface/domain';
import type { AnyOperation, InputOf } from '@surface/operations';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import {
  LINES,
  burnUp,
  completedPercent,
  dateInZone,
  dayRows,
  type Line,
  type SeriesPoint,
  type Totals,
} from './cycle-model.js';
import shared from './planning.module.css';
import styles from './ProgressPanel.module.css';

export interface Progress {
  readonly totals: Totals;
  readonly series: readonly SeriesPoint[];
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

const NAMES: Readonly<Record<Line, string>> = {
  scope: 'Scope',
  started: 'Started',
  completed: 'Completed',
};

const BOX = { left: 36, right: 628, top: 12, bottom: 150 };

export function ProgressPanel({
  state,
  range,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
}: {
  state: State;
  /** The cycle's own dates, for the graph's time axis; without it the series' first and last day. */
  range?: { readonly startsAt: string; readonly endsAt: string };
  /** The team's zone, which the graph's days are read in; the viewer's without one. */
  timeZone?: string;
}) {
  const [now] = useState(() => Date.now());
  if (state.kind === 'loading') return null;
  if (state.kind === 'unavailable') return <p className={shared.muted}>{state.message}</p>;
  const { totals, series } = state.progress;
  const percent = completedPercent(totals);
  const today = dateInZone(new Date(now).toISOString(), timeZone);
  /** The app's short date ("Dec 30"), of an instant in the team's zone. */
  const label = (ms: number) =>
    formatDueDate(dateInZone(new Date(ms).toISOString(), timeZone), today);
  const chart = series.length > 1 ? burnUp(series, BOX, now, range) : undefined;
  return (
    <section className={styles.root} aria-label="Progress">
      <div className={styles.summary}>
        <ProgressBar value={percent} aria-label="Completed" />
        <table className={styles.totals}>
          <caption>{`${String(percent)}% completed`}</caption>
          <thead>
            <tr>
              <th scope="col">
                <VisuallyHidden>Line</VisuallyHidden>
              </th>
              <th scope="col">Issues</th>
              <th scope="col">Points</th>
            </tr>
          </thead>
          <tbody>
            {LINES.map((line) => (
              // The row headers are also the graph's legend.
              <tr key={line}>
                <th scope="row">
                  <span className={styles.swatch} data-line={line} aria-hidden="true" />
                  {NAMES[line]}
                </th>
                <td>{totals[line].count}</td>
                <td>{totals[line].points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {chart !== undefined && (
        <figure className={styles.figure}>
          <svg className={styles.graph} viewBox="0 0 640 176" aria-hidden="true">
            {[0, chart.max / 2, chart.max].map((value) => {
              const y = BOX.bottom - (value / chart.max) * (BOX.bottom - BOX.top);
              return (
                <g key={value}>
                  <line className={styles.grid} x1={BOX.left} x2={BOX.right} y1={y} y2={y} />
                  <text className={styles.label} x={BOX.left - 8} y={y + 4} textAnchor="end">
                    {value}
                  </text>
                </g>
              );
            })}
            <text className={styles.label} x={BOX.left} y={170}>
              {label(chart.start)}
            </text>
            <text className={styles.label} x={BOX.right} y={170} textAnchor="end">
              {label(chart.end - 1)}
            </text>
            {chart.today !== undefined && (
              <g>
                <line
                  className={styles.today}
                  x1={chart.today}
                  x2={chart.today}
                  y1={BOX.top}
                  y2={BOX.bottom}
                />
                <text className={styles.label} x={chart.today} y={170} textAnchor="middle">
                  {chart.today > BOX.left + 80 && chart.today < BOX.right - 80 ? 'Today' : ''}
                </text>
              </g>
            )}
            {LINES.map((line) => (
              <polyline
                key={line}
                className={styles.line}
                data-line={line}
                points={chart.lines[line]}
              />
            ))}
          </svg>
          <figcaption className={styles.caption}>
            {chart.unit === 'points' ? 'Points' : 'Issues'}
          </figcaption>
          <VisuallyHidden>
            <table>
              <caption>{`Scope, started and completed ${chart.unit === 'points' ? 'points' : 'issues'} by day`}</caption>
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  {LINES.map((line) => (
                    <th key={line} scope="col">
                      {NAMES[line]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dayRows(series, timeZone).map((row) => (
                  <tr key={row.day ?? 'start'}>
                    <th scope="row">
                      {row.day === null ? 'Start' : formatDueDate(row.day, today)}
                    </th>
                    {LINES.map((line) => (
                      <td key={line}>{row.totals[line][chart.unit]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </VisuallyHidden>
        </figure>
      )}
    </section>
  );
}
