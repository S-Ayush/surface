// The commands of a group header, a column or a lane (SPEC-022 §3.11; PLAN-022 S30). The surface
// passes what it can do; an action it lacks is left out. Use with `useRowTarget('group', …)`.
import type { RowAction } from './row-commands.js';

export interface GroupActions {
  readonly create?: (() => void) | undefined;
  readonly selectAll?: (() => void) | undefined;
  readonly collapsed?: boolean;
  readonly toggle?: (() => void) | undefined;
  /** Whether any group is open, so `toggleAll` collapses. */
  readonly anyOpen?: boolean;
  readonly toggleAll?: (() => void) | undefined;
  readonly hide?: (() => void) | undefined;
  readonly show?: (() => void) | undefined;
}

export function groupActions(actions: GroupActions): RowAction[] {
  const entry = (
    id: string,
    title: string,
    run: (() => void) | undefined,
    shortcut?: string,
  ): RowAction[] =>
    run === undefined ? [] : [{ id, title, run, ...(shortcut === undefined ? {} : { shortcut }) }];
  return [
    ...entry('group:create-issue', 'Create issue in this group', actions.create),
    ...entry('group:select-all', 'Select all in group', actions.selectAll, 'Mod+Alt+A'),
    ...entry(
      'group:toggle',
      actions.collapsed === true ? 'Expand group' : 'Collapse group',
      actions.toggle,
      'T',
    ),
    ...entry(
      'group:toggle-all',
      actions.anyOpen === false ? 'Expand all groups' : 'Collapse all groups',
      actions.toggleAll,
      'Alt+T',
    ),
    ...entry('group:hide-column', 'Hide column', actions.hide),
    ...entry('group:show-column', 'Show column', actions.show),
  ];
}
