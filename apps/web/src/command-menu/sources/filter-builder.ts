// The Advanced filter builder's Mod+K commands (SPEC-021 §3.11 item 7), offered while it is open.
import { activeBuilder, type BuilderActions } from '../../features/filters/active-builder.js';
import type { Command, CommandSource } from '../model.js';

const command = (
  id: string,
  title: string,
  pick: (actions: BuilderActions) => (() => void) | undefined,
): Command => ({
  id: `filter-builder:${id}`,
  title,
  section: 'settings',
  keywords: ['advanced filter'],
  when: () => {
    const actions = activeBuilder();
    return actions !== null && pick(actions) !== undefined;
  },
  run: () => {
    const actions = activeBuilder();
    if (actions !== null) pick(actions)?.();
  },
});

export const filterBuilderSource: CommandSource = () => {
  const other = activeBuilder()?.other;
  if (other === undefined) return [];
  return [
    command('add-condition', 'Add condition', (actions) => actions.addCondition),
    command('add-group', 'Add group', (actions) => actions.addGroup),
    command('switch-logic', `Switch to ${other}`, (actions) => actions.switchLogic),
    command('apply', 'Apply filter', (actions) => actions.apply),
  ];
};
