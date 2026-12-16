// PLAN-020 S22 (AC-20, the sub-page commands). NOT RUN (M2 test pause).
import { DEFAULT_VIEW_STATE, type ViewState } from '@surface/domain';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { displaySource } from '../src/command-menu/sources/display.js';
import { registerDisplay } from '../src/features/views/active-display.js';
import { displayControls } from '../src/features/views/display-options-model.js';

const ctx: CommandContext = {
  route: '/team/ENG/all',
  target: { kind: 'global' },
  actor: null,
  store: null,
  teams: () => [],
};
const offered = () =>
  displaySource(ctx)
    .filter((command) => command.when?.(ctx) ?? true)
    .map((command) => command.title);

let unregister: (() => void) | undefined;
afterEach(() => {
  unregister?.();
  unregister = undefined;
});

describe('display commands', () => {
  it('are offered nowhere but on a page with display options', () => {
    expect(offered()).toEqual([]);
  });

  it('offer what the page’s Display button offers', () => {
    unregister = registerDisplay(() =>
      displayControls(DEFAULT_VIEW_STATE, 'active', [], () => undefined),
    );
    expect(offered()).toEqual([
      'Show or hide property…',
      'Group by…',
      'Sub-group by…',
      'Order by…',
    ]);
  });

  it('change the view state when a choice is run', () => {
    const changes: ViewState[] = [];
    unregister = registerDisplay(() =>
      displayControls(DEFAULT_VIEW_STATE, 'all', [], (next) => changes.push(next)),
    );
    const command = displaySource(ctx).find((c) => c.id === 'display:order-by');
    const item = command
      ?.page?.(ctx)
      .items()
      .find((i) => i.id === 'title');
    void item?.run();
    expect(changes.map((state) => state.ordering.field)).toEqual(['title']);
  });
});
