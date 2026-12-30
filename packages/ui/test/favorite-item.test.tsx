/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.7 item 4 (PLAN-021 S19): a favorite's link, its remove button and its menu.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FavoriteItem } from '../src/components/FavoriteItem/FavoriteItem.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps the link, names the remove button after the target and removes on click', () => {
  const onRemove = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <FavoriteItem name="Open bugs" menu={[]} onRemove={onRemove}>
        <a href="/view/1">Open bugs</a>
      </FavoriteItem>,
    );
  });
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/view/1');
  const remove = host.querySelector<HTMLButtonElement>('button');
  expect(remove?.getAttribute('aria-label')).toBe('Remove Open bugs from favorites');
  act(() => {
    remove?.click();
  });
  expect(onRemove).toHaveBeenCalledOnce();
  act(() => {
    root.unmount();
  });
  host.remove();
});
