// @vitest-environment jsdom
// The drag controller (SPEC-020 §3.6; AC-9), with a fake drop handler.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIssueDrag, type DragSubject } from '../src/features/views/useBoardDrag.js';

const escape = vi.hoisted(() => ({ run: (): void => undefined }));
vi.mock('../src/shortcuts/ShortcutProvider.js', () => ({
  useCommand: (_id: string, run: () => void) => {
    escape.run = run;
  },
}));

const subject: DragSubject = { issueId: 'a', identifier: 'ENG-1', title: 'One', rowKey: 'a' };
const item = { id: 'a', identifier: 'ENG-1', from: { columnKey: 'todo', laneKey: null } };
const hit = { to: { columnKey: 'done', laneKey: null }, rows: [], line: 0 };

const pointer = (type: string, x: number, buttons = 1): void => {
  const event = new MouseEvent(type, { clientX: x, clientY: 0, buttons, bubbles: true });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  act(() => {
    document.dispatchEvent(event);
  });
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;

function renderHook<T>(use: () => T) {
  const result = {} as { current: T };
  function Probe() {
    result.current = use();
    return null;
  }
  root = createRoot(document.createElement('div'));
  act(() => {
    root?.render(<Probe />);
  });
  return { result };
}

function start(itemsFor: () => (typeof item)[] = () => [item]) {
  const onDrop = vi.fn();
  const view = renderHook(() =>
    useIssueDrag({
      hitAt: () => hit as never,
      itemsFor,
      onDrop,
      scroller: () => null,
    }),
  );
  act(() => {
    view.result.current.start(
      {
        button: 0,
        pointerType: 'mouse',
        pointerId: 1,
        clientX: 0,
        clientY: 0,
        target: document.body,
      } as never,
      subject,
    );
  });
  return { view, onDrop };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  act(() => {
    root?.unmount();
  });
  vi.useRealTimers();
});

describe('dragging an issue', () => {
  it('is a click, not a drag, under 4 px', () => {
    const { view, onDrop } = start();
    pointer('pointermove', 3);
    pointer('pointerup', 3, 0);
    expect(onDrop).not.toHaveBeenCalled();
    expect(view.result.current.swallowClick()).toBe(false);
  });

  it('drops the items on what is under the pointer, and swallows the click', () => {
    const { view, onDrop } = start();
    pointer('pointermove', 10);
    expect(view.result.current.dragging?.identifier).toBe('ENG-1');
    pointer('pointerup', 10, 0);
    expect(onDrop).toHaveBeenCalledWith([item], hit, subject);
    expect(view.result.current.swallowClick()).toBe(true);
  });

  it('reads the items again at the drop, so one deleted on the way is left out (E20)', () => {
    let held = [item, { ...item, id: 'b', identifier: 'ENG-2' }];
    const { onDrop } = start(() => held);
    pointer('pointermove', 10);
    held = [item];
    pointer('pointerup', 10, 0);
    expect(onDrop).toHaveBeenCalledWith([item], hit, subject);
  });

  it('cancels on Esc, and the release that follows opens nothing', () => {
    const { view, onDrop } = start();
    pointer('pointermove', 10);
    act(() => {
      escape.run();
    });
    expect(view.result.current.dragging).toBeNull();
    pointer('pointerup', 10, 0);
    expect(onDrop).not.toHaveBeenCalled();
    expect(view.result.current.swallowClick()).toBe(true);
  });

  it('cancels when the button came up where the page could not hear it', () => {
    const { view, onDrop } = start();
    pointer('pointermove', 10);
    pointer('pointermove', 20, 0);
    expect(view.result.current.dragging).toBeNull();
    pointer('pointerup', 20, 0);
    expect(onDrop).not.toHaveBeenCalled();
  });
});
