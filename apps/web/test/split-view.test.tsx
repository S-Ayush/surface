/**
 * @vitest-environment jsdom
 */
// SPEC-040 §7 (PLAN-040 S5): the list, the divider and the detail column.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SPLIT_DEFAULT,
  SPLIT_MAX,
  SPLIT_MIN,
  SplitView,
  clampSplit,
} from '../src/shell/SplitView.js';
import { fakeViewport } from './directory-harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  window.localStorage.clear();
});

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <SplitView
        list={<p>The list</p>}
        detail={<p>The detail</p>}
        storageKey="split"
        listLabel="Notifications"
        detailLabel="Issue"
      />,
    ),
  );
  return host.querySelector<HTMLElement>('[role="separator"]');
}

const press = (on: HTMLElement | null, key: string) =>
  act(() => void on?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

describe('SplitView', () => {
  it('resizes from the keyboard within its bounds and keeps the width on the device', () => {
    fakeViewport(1280);
    const divider = mount();
    expect(divider?.getAttribute('aria-valuenow')).toBe(String(SPLIT_DEFAULT));

    press(divider, 'End');
    expect(divider?.getAttribute('aria-valuenow')).toBe(String(SPLIT_MAX));
    press(divider, 'ArrowRight');
    expect(divider?.getAttribute('aria-valuenow')).toBe(String(SPLIT_MAX));
    press(divider, 'Home');
    expect(window.localStorage.getItem('split')).toBe(String(SPLIT_MIN));
  });

  it('shows the list alone on a narrow screen', () => {
    fakeViewport(600);
    expect(mount()).toBeNull();
    expect(host.textContent).toBe('The list');
  });

  it('clamps a width out of range', () => {
    expect([clampSplit(1), clampSplit(9999)]).toEqual([SPLIT_MIN, SPLIT_MAX]);
  });
});
