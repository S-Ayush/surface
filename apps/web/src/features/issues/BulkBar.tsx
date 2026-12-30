// The bulk action bar of a list (SPEC-022 §3.3; PLAN-022 S17): shown while issues are selected, with
// the actions of `bulk-bar-model.ts`. Each picker action opens S15's bulk picker anchored to its
// button; Delete runs the `issue:delete` command, which routes by the selection (S16).
import { Button, BulkActionBar, type BulkAction } from '@surface/ui';
import { useApp, useObserved } from '../../app/context.js';
import { openContextMenuAt } from '../../command-menu/context-targets.js';
import { issueMenuProps } from '../context-menu/issue-menu.js';
import { shortcutsFor } from '../../command-menu/sources/shortcuts.js';
import { useCommandRegistry } from '../../shortcuts/ShortcutProvider.js';
import { bulkPickerSpec, isBulkKind } from './bulk-pickers.js';
import {
  BAR_COMMANDS,
  BAR_LABELS,
  barActions,
  barLabel,
  barSummary,
  type BulkBarActionId,
} from './bulk-bar-model.js';
import { readComposerWorld } from './composer-world.js';
import { readIssueFacts } from './issue-pickers.js';
import { openPicker } from './pickers/picker-request.js';
import { useCallback } from 'react';

export interface BulkBarProps {
  /** The selected issues, in view order. */
  readonly issueIds: readonly string[];
  readonly onClear: () => void;
  /** A server-paged list with results not loaded yet (SPEC-022 §3.7): the bar says so. */
  readonly moreNotLoaded?: boolean;
  /** Called once a picker or the delete dialog has closed: the list takes focus back. */
  readonly onOverlayClosed?: () => void;
}

/** The first of a command's keys, as the bar's hint ("S", "Mod+Backspace"); chords only. */
function hintFor(command: string): string | undefined {
  const [first] = shortcutsFor(command);
  return typeof first === 'string' ? first : undefined;
}

export function BulkBar({
  issueIds,
  onClear,
  onOverlayClosed,
  moreNotLoaded = false,
}: BulkBarProps) {
  const app = useApp();
  const commands = useCommandRegistry();
  const read = useCallback(() => {
    const store = app.readyStore;
    const me = app.session?.userId;
    if (store === null || me === undefined) return { estimate: false };
    const facts = issueIds.flatMap((id) => {
      const one = readIssueFacts(store.pool, id);
      return one === undefined ? [] : [one];
    });
    const world = readComposerWorld(store.pool, me, null, []);
    return { estimate: bulkPickerSpec('estimate', world, facts).kind !== 'unavailable' };
  }, [app, issueIds]);
  const { estimate } = useObserved(read);
  const count = issueIds.length;
  const onAction = (id: BulkBarActionId) => (anchor: HTMLElement) => {
    const first = issueIds[0];
    if (id === 'delete') {
      void commands.invoke(BAR_COMMANDS.delete);
      return;
    }
    if (first === undefined || !isBulkKind(id)) return;
    openPicker({
      kind: id,
      issueId: first,
      issueIds,
      anchor,
      ...(onOverlayClosed === undefined ? {} : { onClosed: onOverlayClosed }),
    });
  };
  const actions: BulkAction[] = barActions({ count, estimate }).map((id) => {
    const shortcut = hintFor(BAR_COMMANDS[id]);
    return {
      id,
      label: BAR_LABELS[id],
      ...(shortcut === undefined ? {} : { shortcut }),
      destructive: id === 'delete',
      onAction: onAction(id),
    };
  });
  /** "More…": the selection's full context menu (SPEC-022 §3.3), opened at the button. */
  const more = (button: HTMLElement) => {
    const first = issueIds[0];
    if (first === undefined) return;
    for (const [name, value] of Object.entries(issueMenuProps(first))) {
      button.setAttribute(name, value);
    }
    const box = button.getBoundingClientRect();
    openContextMenuAt(button, { x: box.left, y: box.top });
  };
  return (
    <BulkActionBar
      label={barLabel(count)}
      summary={barSummary({ count, moreNotLoaded })}
      actions={actions}
      onClear={onClear}
      // Outside the actions, so it stays below 768 px where they are hidden.
      trailing={
        <Button
          variant="ghost"
          size="sm"
          onClick={(event) => {
            more(event.currentTarget);
          }}
        >
          More…
        </Button>
      }
    />
  );
}
