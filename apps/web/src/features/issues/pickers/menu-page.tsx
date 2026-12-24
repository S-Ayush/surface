// The command-menu frame for a property picker (command-menu.md §3.5, PLAN-016 D-e): the same bound
// picker the popover shows, as the body of a menu sub-page. Only the frame differs.
import type { ReactNode } from 'react';
import type { PageHost } from '../../../command-menu/model.js';
import type { PickerKind } from '../issue-pickers.js';
import type { BulkPickerKind } from '../bulk-pickers.js';
import { LIST_PICKERS } from './BoundPickers.js';
import { BulkPicker } from './BulkPickers.js';

/** The due date is a calendar, not a list: it never has a menu page. */
export type MenuPickerKind = Exclude<PickerKind, 'dueDate'>;

export function pickerBody(kind: MenuPickerKind, issueId: string): (host: PageHost) => ReactNode {
  const Picker = LIST_PICKERS[kind];
  return (host) => (
    <Picker issueId={issueId} onClose={host.close} onBack={host.back} onQueryChange={host.query} />
  );
}

/** The same frame for a selection of issues (SPEC-022 §3.2): the bulk picker as a menu page. */
export function bulkPickerBody(
  kind: Exclude<BulkPickerKind, 'dueDate'>,
  issueIds: readonly string[],
): (host: PageHost) => ReactNode {
  return (host) => (
    <BulkPicker
      kind={kind}
      issueIds={issueIds}
      onClose={host.close}
      onBack={host.back}
      onQueryChange={host.query}
    />
  );
}
