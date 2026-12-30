/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.11 item 7: the filter builder's popover survives the command menu opening over it.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Popover, PopoverContent, PopoverTrigger } from '../src/components/Popover/Popover.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = '';
});

async function focusAfterOpening(stayUnderDialog: boolean, role: string) {
  const onOpenChange = vi.fn();
  const host = document.createElement('div');
  const other = document.createElement('div');
  other.setAttribute('role', role);
  other.innerHTML = '<input />';
  document.body.append(host, other);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <Popover open onOpenChange={onOpenChange}>
        <PopoverTrigger>
          <button type="button">Open</button>
        </PopoverTrigger>
        <PopoverContent aria-label="Builder" stayUnderDialog={stayUnderDialog}>
          <button type="button">Inside</button>
        </PopoverContent>
      </Popover>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    other.querySelector('input')?.focus();
    await Promise.resolve();
  });
  return onOpenChange;
}

describe('a popover that stays under a dialog', () => {
  it('stays open when focus moves into a dialog over it', async () => {
    expect(await focusAfterOpening(true, 'dialog')).not.toHaveBeenCalled();
  });

  it('closes as usual when focus moves elsewhere, or without the option', async () => {
    expect(await focusAfterOpening(true, 'group')).toHaveBeenCalledWith(false);
    document.body.innerHTML = '';
    expect(await focusAfterOpening(false, 'dialog')).toHaveBeenCalledWith(false);
  });
});
