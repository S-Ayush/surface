// PLAN-021 S16 (SPEC-021 §3.6, §9, AC-12): the display saver's debounce. NOT RUN (M2 test pause).
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VIEW_STATE_DEBOUNCE_MS,
  ViewStateSender,
  type SenderDeps,
} from '../src/features/views/view-state-sender.js';

const board = { ...DEFAULT_VIEW_STATE, layout: 'board' as const };
const all = { team: 'ENG', tab: 'all' as const };
const active = { team: 'ENG', tab: 'active' as const };

function make() {
  const sent: { op: string; input: unknown }[] = [];
  const deps: SenderDeps = {
    dispatch: (op, input) => {
      sent.push({ op: op.name, input });
      return Promise.resolve({ status: 'confirmed' } as Awaited<
        ReturnType<SenderDeps['dispatch']>
      >);
    },
  };
  return { sender: new ViewStateSender(deps), sent };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ViewStateSender', () => {
  it('sends one operation per target, each with its own last state', () => {
    const { sender, sent } = make();
    sender.setViewState(all, DEFAULT_VIEW_STATE);
    sender.setViewState(active, board);
    sender.setViewState(all, board);
    vi.advanceTimersByTime(VIEW_STATE_DEBOUNCE_MS);
    expect(sent).toEqual([
      { op: 'viewPreference.set', input: { target: active, display: board } },
      { op: 'viewPreference.set', input: { target: all, display: board } },
    ]);
  });

  it('never sends an older change after a reset', () => {
    const { sender, sent } = make();
    sender.setViewState(all, board);
    void sender.resetViewState(all);
    vi.advanceTimersByTime(VIEW_STATE_DEBOUNCE_MS * 2);
    expect(sent).toEqual([{ op: 'viewPreference.reset', input: { target: all } }]);
  });

  it('never sends an older change after "set as default"', () => {
    const { sender, sent } = make();
    sender.setViewState(all, DEFAULT_VIEW_STATE);
    void sender.setViewStateDefault(all, board);
    vi.advanceTimersByTime(VIEW_STATE_DEBOUNCE_MS * 2);
    expect(sent.map((s) => s.op)).toEqual(['view.setDefaultDisplay']);
  });

  it('shows the waiting state until it is sent, and sends it at once on flush', () => {
    const { sender, sent } = make();
    sender.setViewState(all, board);
    expect(sender.pendingViewState(all)).toEqual(board);
    sender.flush();
    expect(sender.pendingViewState(all)).toBeUndefined();
    expect(sent).toHaveLength(1);
  });
});
