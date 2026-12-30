# ADR-0042: `audit.list` keeps its own page shape and a raw target id

Status: **Accepted** · Date: 2026-12-30 · Two exceptions to [SPEC-003 §11](../../06-specs/SPEC-003-operation-registry-executor.md#11-registry-lint-ci) (rules 4 and 6); no ADR is superseded. It stands beside [ADR-0025](0025-opaque-draft-ids.md), which is not edited. (0039 to 0041 are taken by other branches.)

## Context
SPEC-071 §6 gives `audit.list` the input `{actions, actor, actorKind, from, to, ip, target, cursor, limit ≤ 100, default 50}` and the output `{entries, nextCursor}`, newest first. Rule 6 wants every `*.list` to take `filter`, `orderBy` and `includeArchived` and answer a connection, none of which an append-only log has a use for. `target.id` names a record that may be purged, so a reference type, which fails on an unknown id, can't take it (rule 4).

## Decision
- Rule 4: `audit.list` is added to `OPAQUE_ID_OPERATIONS`, for `target.id`. The id is only compared with the stored column, never resolved, and a hidden entry never matches it (SPEC-071 §5).
- Rule 6: a list `OWN_PAGE_SHAPE_OPERATIONS` in `packages/operations/src/lint.ts`, holding `audit.list` only. Another operation needs a new ADR.

## Consequences
+ The operation is what its spec says, and the page needs no filter tree.
− A generic list client (or an AI reading the catalog) can't page `audit.list` like the other lists; its description says how.
