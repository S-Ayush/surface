// @vitest-environment jsdom
// A change from elsewhere never throws away half-typed name or summary text.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { InlineField } from '../src/features/planning/projects/InlineField.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

describe('InlineField', () => {
  it('follows a remote change while untouched, and keeps typed text through one', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const onSave = vi.fn();
    const render = (value: string) =>
      act(() => {
        root.render(
          <InlineField
            value={value}
            label="Name"
            maxLength={120}
            className={undefined}
            onSave={onSave}
          />,
        );
      });
    render('One');
    const input = host.querySelector('input') as HTMLInputElement;
    render('Two');
    expect(input.value).toBe('Two');
    input.focus();
    input.value = 'Half typ';
    render('Theirs');
    expect(input.value).toBe('Half typ');
    act(() => {
      input.blur();
    });
    expect(onSave).toHaveBeenCalledWith('Half typ');
    act(() => root.unmount());
    host.remove();
  });
});
