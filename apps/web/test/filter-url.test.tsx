/**
 * @vitest-environment jsdom
 */
// PLAN-021 S14 (SPEC-021 §3.3, AC-5, AC-20; E1, E15, E18): `?filter` as text, and the hooks that
// read it, write it and tick. (Not run yet: tests are paused until the end of M2.)
import { encodeFilterParam, type Filter } from '@surface/domain';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FILTER_PARAM_MAX_LENGTH,
  readFilterQuery,
  writeFilterQuery,
} from '../src/features/filters/filter-url.js';
import { useRelativeClock } from '../src/features/filters/use-filter-url.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import { installDomShims } from './issue-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();

const high: Filter = { field: 'priority', op: 'eq', value: 2 };

describe('the filter in a query string', () => {
  it('reads what it writes, a nested filter included', () => {
    const nested: Filter = {
      and: [high, { or: [high, { field: 'priority', op: 'eq', value: 1 }] }],
    };
    const { search } = writeFilterQuery('', nested);
    expect(readFilterQuery(search)).toEqual({ kind: 'ok', filter: nested });
  });

  it.each(['?filter=', '?filter=%7B%7D', '?filter=not json', '?filter'])(
    'reads %s as invalid',
    (search) => {
      expect(readFilterQuery(search)).toEqual({ kind: 'invalid' });
    },
  );

  it('has no filter without the parameter', () => {
    expect(readFilterQuery('')).toEqual({ kind: 'none' });
    expect(readFilterQuery('?filters=x&a=1')).toEqual({ kind: 'none' });
  });

  it('keeps every other parameter as it was written', () => {
    const { search } = writeFilterQuery('?a=1+2&filter=old&b=%2F', high);
    expect(search).toBe(`?a=1+2&b=%2F&filter=${encodeFilterParam(high)}`);
    expect(writeFilterQuery(search, undefined).search).toBe('?a=1+2&b=%2F');
  });

  it('leaves the parameter out past the limit and says so', () => {
    const long: Filter = {
      field: 'title',
      op: 'contains',
      value: 'x'.repeat(FILTER_PARAM_MAX_LENGTH),
    };
    expect(writeFilterQuery('?filter=old', long)).toEqual({ search: '', tooLong: true });
  });
});

describe('the team list and its address', () => {
  let mounted: Mounted | undefined;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = undefined;
  });

  const chips = () =>
    document.querySelectorAll('[role="toolbar"][aria-label="Filters"] [role="group"]');

  it('opens a link with its filter applied', async () => {
    const app = new IssueApp([
      issue({ title: 'zz-high', priority: 2 }),
      issue({ title: 'zz-none', priority: 0 }),
    ]);
    mounted = await mountLists(app, `/team/ENG/issues?filter=${encodeFilterParam(high)}`);
    expect(chips()).toHaveLength(1);
    expect(mounted.host.textContent).toContain('zz-high');
    expect(mounted.host.textContent).not.toContain('zz-none');
  });

  it('ignores a link it cannot read and shows the whole list', async () => {
    const app = new IssueApp([issue({ title: 'zz-none', priority: 0 })]);
    mounted = await mountLists(app, '/team/ENG/issues?filter=nonsense');
    expect(chips()).toHaveLength(0);
    expect(mounted.host.textContent).toContain('zz-none');
  });
});

describe('relative dates as time passes', () => {
  function mount(active: boolean, refresh: () => void) {
    function Probe() {
      useRelativeClock(active, refresh);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => {
      root.render(<Probe />);
    });
    return () => {
      act(() => {
        root.unmount();
      });
    };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes every minute and on focus, and stops when unmounted', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const unmount = mount(true, refresh);
    vi.advanceTimersByTime(59_999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(2);
    unmount();
    vi.advanceTimersByTime(120_000);
    window.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does nothing while nothing filters', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const unmount = mount(false, refresh);
    vi.advanceTimersByTime(120_000);
    expect(refresh).not.toHaveBeenCalled();
    unmount();
  });
});
