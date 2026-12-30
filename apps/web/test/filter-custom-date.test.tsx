/**
 * @vitest-environment jsdom
 */
// SPEC-021 §3.2 item 5: the filter's date picker is named after its field, has nothing to clear
// and starts on the day the chip holds.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { FilterMenuBody } from '../src/features/filters/FilterMenu.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class NoResize {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoResize;

it('names the field and shows the chip’s day', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <FilterMenuBody
        ctx={{ lookups: { me: null, teams: [], statuses: [], labels: [], users: [] }, teamIds: [] }}
        editing={{
          property: 'createdAt',
          chip: {
            kind: 'date',
            field: 'createdAt',
            op: 'after',
            value: '2027-03-09T00:00:00.000Z',
          },
        }}
        onChip={() => undefined}
        onClose={() => undefined}
      />,
    );
    await Promise.resolve();
  });
  const custom = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.startsWith('Custom date'),
  );
  await act(async () => {
    custom?.click();
    await Promise.resolve();
  });
  expect(host.querySelector('input')?.getAttribute('aria-label')).toBe('Created date');
  expect(host.textContent).not.toContain('No due date');
  expect(host.textContent).toContain('March 2027');
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('9');
  act(() => {
    root.unmount();
  });
  host.remove();
});
