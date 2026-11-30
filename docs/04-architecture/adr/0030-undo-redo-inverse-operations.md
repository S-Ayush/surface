# ADR-0030: Undo and redo as inverse operations

Status: **Accepted** (decided by the user, SPEC-022 D10, D13, D18, D21, D26 and D27, 2026-11-25 and 2026-11-26; recorded at the M2 acceptance gate) · Date: 2026-11-30 · Elaborates [sync-protocol §5.5](../sync-protocol.md) without changing it; no ADR is superseded.

## Context
M1 shipped one undo: `Mod+Z` restores the last deleted issue (SPEC-015). M2 makes `Mod+Z` general, as in Linear: any issue change, a bulk change, a drag and an attachment removal can be undone and redone (SPEC-022). SPEC-003's `inverse` hook returned one call and was never implemented, and the sync protocol already says the undo stack is a client memory structure that is cleared on `resync`. Full design: [SPEC-022 §4.3](../../06-specs/SPEC-022-selection-bulk-undo.md#43-undo-entries-and-inverses).

## Options
1. **A server-side undo log.** Shared across tabs and devices, but a new synced model and a new side channel. Rejected: the stack is per tab, memory only (D21).
2. **A precondition on the server** (an `expect` input on `issue.update`), so an undo fails if the field changed since. Not added in M2 (D13). Offline undos rely on last-writer-wins.
3. **Inverses are registry operations, built on the client and dispatched like any other** (chosen). No side channel (architecture rule 1).

## Decision
Option 3.
- **`inverse(input, read) → OperationCall[] | null`** on the operation definition, built at dispatch from the **pre-dispatch** store view `read` (`read.get(model, id)`, and `read.neighbour(...)` for the manual order). New ids an inverse needs (for example a re-created attachment) are placeholders that the stack fills with fresh client ids when it dispatches.
- **`UNDOABLE_OPERATIONS`** is exactly: `issue.update`, `issue.bulkUpdate`, `issue.delete`, `issue.bulkDelete`, `issue.restore`, `issue.bulkRestore`, `attachment.delete`. A lint rule requires each listed mutation to declare `inverse`, and no other mutation may. SPEC-021's operations (`view.*`, `viewPreference.*`, `favorite.*`, `user.updatePreferences`) and SPEC-023's `recent.*` stay off the stack (D27, SPEC-021 D24, SPEC-023 D26).
- **A per-tab memory stack of 100 entries**, cleared on reload, sign-out, store replacement and `resync` (D21). An entry records its forward calls, the inverse, what the forward set (`expect`), the moved issues' pre-dispatch runs, its queue `localKey`s, and its **page as a path**, without the query (D26).
- **"Changed since" is a client check against the store** (D13). A field changed by someone else after the forward is left as it is and named in the toast. The manual order is compared by **recorded neighbours**, never keys (SPEC-020 §4.3 item 11): the entry records, for each moved issue, the held issues just before and after it that were not moved, and the order is unchanged while the issue is still between them. The inverse of a block move is built as **runs in ascending order** and dispatched in that order, in chunks of 250.
- **Revising unsent inverses.** If a forward is rejected or partly skipped after its inverse was queued, the stack hears of it **synchronously** through the queue's `onResult` hook, recomputes the inverse for what really applied, and calls `MutationQueue.revise(localKey, input | null)` for each inverse call that was never sent. `revise` holds the queue, writes the new records in one storage transaction before any send, and refuses when an entry might have been sent. Calls that were ever sent can't be recalled; last-writer-wins settles them.
- **A toast's Undo on an older entry** undoes only that entry and removes it from the stack (D26).
- **Barriers.** If the pre-state of an issue isn't known (neither the store nor a displayed `IssueSummary` has it), the inverse is `null` and the entry is a barrier. No extra server read is made to build an inverse.
- **Redo** dispatches the forward again for the issues the undo restored, recomputing the inverse from the store. Redo of a delete runs without the dialog (D10 in SPEC-022).

## Consequences
+ Every undo is validated, permission-checked and logged like any other operation. Its visibility checks are the same too. An undo that moves issues can trigger a re-space, which gives the estimate accepted in [ADR-0027](0027-shared-manual-order.md).
+ One user action is one entry, whatever number of mutations it sent.
− **Limits.** An undo can't recall an inverse that was already sent. Status side effects (`startedAt`, `completedAt`, `canceledAt`) are recomputed by the server, not restored. A restore of an **archived** issue has no inverse (there is no user archive operation). For issues the replica doesn't hold, "changed since" compares only values read after the forward was confirmed, and when none were read the inverse is sent without comparing. An unheld issue's order part is never compared. A stack never survives a reload, a second tab or another device.
− The queue gains `localKey`, `revise`, `onResult` and the `withdrawn` outcome, and the description saver (SPEC-012) tracks its entry by `localKey` instead of `clientId:seq`.
− Every later operation that changes an issue property (M3's project, cycle, parent, team move) must declare `inverse` and a bulk field, or its spec says why it can't.
