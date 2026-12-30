/**
 * @vitest-environment jsdom
 */
// SPEC-021 E4 (PLAN-021 S18): an edit of the open view made elsewhere reaches its bar, unless the
// bar holds changes of its own.
import type { Filter } from '@surface/domain';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { useFilterBar, type FilterBarState } from '../src/features/filters/filter-state.js';
import type { FilterLookups } from '../src/features/filters/filter-values.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookups: FilterLookups = { me: null, teams: [], statuses: [], labels: [], users: [] };
const TEAMS: readonly string[] = [];
const priority = (value: number): Filter => ({ field: 'priority', op: 'eq', value });

it('follows the saved filter while clean and keeps the user’s own chips', () => {
  let bar: FilterBarState | undefined;
  function Probe({ saved }: { saved: Filter }) {
    bar = useFilterBar({ me: null, saved, lookups, teamIds: TEAMS });
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const render = (saved: Filter) => {
    act(() => {
      root.render(<Probe saved={saved} />);
    });
  };
  render(priority(1));
  const first = bar?.chips;
  render(priority(2));
  expect(bar?.chips).not.toEqual(first);
  expect(bar?.chips).toHaveLength(1);
  const followed = bar?.chips;

  act(() => {
    bar?.add({ kind: 'title', value: 'mine' });
  });
  render(priority(3));
  expect(bar?.chips[0]).toEqual(followed?.[0]);
  expect(bar?.chips).toHaveLength(2);
  act(() => {
    root.unmount();
  });
});
