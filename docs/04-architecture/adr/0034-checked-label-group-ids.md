# ADR-0034: Checked label group ids in view displays (exception to registry rule 4)

Status: **Accepted** (decided by the user on 2026-12-01, PLAN-021 S7a review: "Add a checked exception (Recommended)") · Date: 2026-12-01 · An exception to [SPEC-003 §11](../../06-specs/SPEC-003-operation-registry-executor.md#11-registry-lint-ci) rule 4; no ADR is superseded. It is a different exception from [ADR-0025](0025-opaque-draft-ids.md), which is not edited.

## Context
A view's display (`ViewState`, SPEC-020 §4.1) can group by a label group: `grouping` and `subGrouping` hold `{labelGroup: <uuid>}`. The shape is already stored and read, and it is a raw uuid, so registry lint rule 4 ("inputs name other entities with reference types") flags it in `view.create` and `view.update`. A `LabelRef` can't replace it: it sits inside a stored display that older clients and stored views already hold, and stored views stay as they are.

ADR-0025 skips resolution for ids the server never looks up (a draft's team, issue and choices). A label group id is the opposite: it names something a shared view must not point at unless the person can see it, so a handler **always** checks it (SPEC-021 §4.4, AC-9 and AC-11).

## Options
The three options below are the author's summary of the alternatives; the record doesn't show that the user was shown this list. What the user chose is quoted under Decision.

1. **Change the display to hold a `LabelRef`.** Changes a stored and released shape and every client.
2. **Add the two fields to `OPAQUE_ID_OPERATIONS`.** That exception says the id is never looked up, which is wrong here and would let a handler skip the check silently.
3. **A new, separate exception for checked ids, with a fixed list of operations and exact paths.**

## Decision
The user chose the checked exception on 2026-12-01 ("Add a checked exception (Recommended)"). That option read: "A new ADR would allow only the two label group fields (grouping and sub-grouping) in four operations: view.create, view.update, view.setDefaultDisplay and viewPreference.set. Each must check that the person can see the group, and a missing group gives the same answer as a hidden one. The automatic check would make sure the list matches the fields, and tests would cover the visibility check. Stored views stay the same. SPEC-003 would say this."

**Plan choices that carry out the decision (the author's, not the user's words):**
- A fixed list in `packages/operations/src/lint.ts`, `CHECKED_ID_OPERATIONS`, separate from `OPAQUE_ID_OPERATIONS` and from the `opaqueIds` field. Each entry is an operation with its exact input paths: `display.grouping.labelGroup` and `display.subGrouping.labelGroup`, as `rawUuidPaths` reports them (a path through a union keeps the field's own path).
- Rule 4 fails when a listed path is not a raw uuid in that operation, when a listed operation does not exist, when an operation is outside the four above or a path outside the two, when a path is listed twice or is also in `opaqueIds`, and, as before, when a raw uuid is not covered.
- Each slice adds its own entry when it registers its operation: `view.create` and `view.update` in PLAN-021 S7a, `view.setDefaultDisplay` in S8, `viewPreference.set` in S5. Any other operation or path needs a new ADR.
- Lint can't see what a handler does. Tests cover that both operations check both fields, that a missing, a deleted and a hidden group give the same `NOT_FOUND` (limited keys too), and that the id checked is the id saved.

## Consequences
+ Stored views and the display shape stay as they are, and rule 4 still guards every other field.
+ The check can't be dropped quietly: an entry whose field disappears, or a new raw id nobody listed, fails lint.
− A reviewer must check that each listed operation's handler runs the check; lint only keeps the list and the fields in step. The handler tests above are the guard.
− A label group id is not a key or a name, so API and MCP callers read the label's id first.
