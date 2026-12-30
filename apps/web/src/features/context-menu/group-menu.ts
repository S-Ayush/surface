// The right-click menu of a group header, a column or a lane (SPEC-022 §3.11; PLAN-022 S30). The
// surface passes what it can do; an action it lacks is left out. Use with `ContextMenuItem`.
import type { MenuEntry } from '@surface/ui';

export interface GroupMenuActions {
  readonly create?: (() => void) | undefined;
  readonly selectAll?: (() => void) | undefined;
  readonly collapsed?: boolean;
  readonly toggle?: (() => void) | undefined;
  readonly toggleAll?: (() => void) | undefined;
  readonly hide?: (() => void) | undefined;
}

export function groupMenu(actions: GroupMenuActions): MenuEntry[] {
  const entry = (
    label: string,
    onSelect: (() => void) | undefined,
    shortcut?: string,
  ): MenuEntry[] =>
    onSelect === undefined
      ? []
      : [{ type: 'item', label, onSelect, ...(shortcut === undefined ? {} : { shortcut }) }];
  return [
    ...entry('Create issue in this group', actions.create),
    ...entry('Select all in group', actions.selectAll, 'Mod+Alt+A'),
    ...entry(actions.collapsed === true ? 'Expand group' : 'Collapse group', actions.toggle, 'T'),
    ...entry('Collapse or expand all groups', actions.toggleAll, 'Alt+T'),
    ...entry('Hide column', actions.hide),
  ];
}
