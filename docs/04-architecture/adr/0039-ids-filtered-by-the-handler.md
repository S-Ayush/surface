# ADR-0039: Ids the handler filters by visibility (exception to registry rule 4)

Status: **Accepted** · Date: 2026-12-30 · An exception to [SPEC-003 §11](../../06-specs/SPEC-003-operation-registry-executor.md#11-registry-lint-ci) rule 4; no ADR is superseded. It stands beside [ADR-0025](0025-opaque-draft-ids.md) and [ADR-0034](0034-checked-label-group-ids.md), which are not edited.

## Context
SPEC-040 §6 gives `issue.lookup` and the Inbox actions plain uuids. They need the opposite of a reference type: a reference that names nothing the caller may see is `NOT_FOUND` and fails the whole call, but `issue.lookup` must leave such an id out and say nothing (AC-16), and `notification.markRead` and `notification.delete` must skip ids already gone (§6). A notification has no human-readable form either.

## Options
1. **Lenient references.** The resolver answers for one element at a time, and a lenient mode is a reviewed exception of its own (rule 9) that changes every resolver it touches.
2. **`opaqueIds` (ADR-0025).** It says the server never looks the id up, which is wrong here.
3. **A third list of operations and exact paths whose handler filters the ids itself.**

## Decision
Option 3: `FILTERED_ID_OPERATIONS` in `packages/operations/src/lint.ts`, for the operations of SPEC-040 §6 only: `issue.lookup`, and the Inbox operations that take notification ids. Each handler selects by the id **and** what the caller may see (sync groups and an API key's teams for issues, the caller's own rows for notifications) in the same statement, so an invisible id and an unknown one are not rows. Rule 4 fails when a listed path is not a raw uuid of that operation. Another operation or path needs a new ADR.

## Consequences
+ Unknown, invisible and deleted ids answer identically by construction.
− Lint can't see what a handler does: tests cover each handler's filter.
