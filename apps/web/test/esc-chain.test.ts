// PLAN-022 S27 (SPEC-022 §3.5, AC-42): `Esc` does one step per press, in order: an overlay, then
// peek, then the selection, then the page's own step. Fake steps over the real command registry.
import { describe, expect, it } from 'vitest';
import { CommandRegistry, type CommandLevel } from '../src/commands/registry.js';

function chain() {
  const registry = new CommandRegistry((error) => {
    throw error instanceof Error ? error : new Error('failed');
  });
  const steps: string[] = [];
  const open = { overlay: false, peek: false, selection: false };
  const add = (name: keyof typeof open, level: CommandLevel) =>
    registry.register(
      'ui:escape',
      {
        run: () => {
          open[name] = false;
          steps.push(name);
        },
        when: () => open[name],
      },
      level,
    );
  // The selection mounts last, as it does when peek is a child of the list.
  add('overlay', 'overlay');
  add('peek', 'page');
  add('selection', 'app');
  const page = () => {
    steps.push('page');
  };
  // Registered last, as a page's effect runs after its children's: it still comes last, by level.
  registry.register('ui:escape', { run: page }, 'fallback');
  return { registry, steps, open };
}

describe('the Esc chain', () => {
  it('closes an overlay, then peek, then clears the selection, one step per press', () => {
    const { registry, steps, open } = chain();
    Object.assign(open, { overlay: true, peek: true, selection: true });
    for (let press = 0; press < 3; press += 1) registry.run('ui:escape');
    expect(steps).toEqual(['overlay', 'peek', 'selection']);
  });

  it('closes peek before the selection even when the selection registered later', () => {
    const { registry, steps, open } = chain();
    Object.assign(open, { peek: true, selection: true });
    registry.run('ui:escape');
    expect(steps).toEqual(['peek']);
    expect(open.selection).toBe(true);
  });

  it('falls to the page step when nothing else is open', () => {
    const { registry, steps } = chain();
    registry.run('ui:escape');
    expect(steps).toEqual(['page']);
  });
});
