/**
 * @vitest-environment jsdom
 */
// PLAN-021 S13, SPEC-021 §3.2 item 9: a page whose filter can't be read shows the error state and
// the chip marked unreadable, never every issue. The chip can only arrive from a link or a saved
// view (S14, S16), so the bar's state is replaced here: the hook keeps its real behaviour and
// returns a date chip whose value no filter accepts. (Not run yet: tests paused until M2 ends.)
import { overlayManager } from '@surface/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDomShims } from './issue-fixtures.js';
import { IssueApp, issue, mountLists, type Mounted } from './issue-list-harness.js';
import type * as FilterStateModule from '../src/features/filters/filter-state.js';

vi.mock('../src/features/filters/filter-state.js', async (importOriginal) => {
  const real = await importOriginal<typeof FilterStateModule>();
  return {
    ...real,
    useFilterBar: (options: Parameters<typeof real.useFilterBar>[0]) => {
      const bar = real.useFilterBar(options);
      const chips = [
        { kind: 'date', field: 'dueDate', op: 'before', value: 'not-a-date' },
      ] as const;
      return {
        ...bar,
        chips,
        unreadable: new Set([0]),
        passes: { kind: 'error' } as const,
      };
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installDomShims();
Element.prototype.scrollIntoView = () => undefined;
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 600 });

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  overlayManager.clear();
});

describe('a page with an unreadable chip', () => {
  it('shows the error state and no issue row, whatever the replica holds', async () => {
    const app = new IssueApp([
      issue({ priority: 1 }),
      issue({ priority: 2 }),
      issue({ priority: 3 }),
    ]);
    mounted = await mountLists(app, '/team/ENG/issues');
    expect(mounted.host.textContent).toContain("This filter can't be read");
    expect(mounted.host.querySelectorAll('[role="row"], [data-issue-row]')).toHaveLength(0);
    expect(mounted.host.textContent).not.toContain('3 issues');
    expect(mounted.host.textContent).not.toContain('Issue 10');
  });

  it('marks the chip as unreadable, with words and an icon, so it can be removed', async () => {
    const app = new IssueApp([issue({ priority: 1 })]);
    mounted = await mountLists(app, '/team/ENG/issues');
    const chip = mounted.host.querySelector('[role="toolbar"] [role="group"]');
    expect(chip?.getAttribute('aria-label')).toMatch(/unreadable$/);
    expect(chip?.textContent).toContain('This filter can');
    expect(chip?.querySelector('svg')).not.toBeNull();
    expect(chip?.querySelector('button[aria-label^="Remove filter"]')).not.toBeNull();
  });
});
