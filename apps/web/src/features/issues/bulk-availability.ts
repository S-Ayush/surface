// Which bulk actions work offline (SPEC-022 D30, E45, E56; PLAN-022 S14). A row is **held** when
// the store holds the issue row at the moment of the action. An action that includes a row the
// device does not hold is available only online; a selection of held rows queues as usual.

export interface BulkAvailability {
  readonly available: boolean;
  /** Why not, in the words shown beside the disabled action. */
  readonly hint?: string;
  /** The issues that are not held, in the order given: sent without a prediction. */
  readonly unheld: readonly string[];
}

export const AVAILABLE_WHEN_ONLINE = 'Available when online';

export function bulkAvailability(
  ids: readonly string[],
  options: { readonly isHeld: (id: string) => boolean; readonly online: boolean },
): BulkAvailability {
  const unheld = ids.filter((id) => !options.isHeld(id));
  if (unheld.length > 0 && !options.online) {
    return { available: false, hint: AVAILABLE_WHEN_ONLINE, unheld };
  }
  return { available: true, unheld };
}
