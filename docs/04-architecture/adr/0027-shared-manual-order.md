# ADR-0027: Shared manual order of issues

Status: **Accepted** (design chosen by the user, SPEC-020 D5, 2026-11-25; random gaps D14, 2026-11-26, corrected and accepted as an estimate by D19, 2026-11-30; two block-move exceptions, D20 and D21, 2026-11-30; recorded at the M2 acceptance gate) · Date: 2026-11-30 · Extends the sort key of [SPEC-011 §4.5](../../06-specs/SPEC-011-issues-core.md); no ADR is superseded.

## Context
Every issue has one global fractional key, `sortOrder`, read as `(sortOrder, id)` (SPEC-011 §4.5, domain-model §4.6). M1 only wrote it at create time. M2's board and list (SPEC-020) let a person drag or key-move an issue, and that order is **shared**: everyone who sees the issue sees the move, as in Linear.

That needs decisions the registry and the executor can't leave to a spec: the shape of the operation, how a key is computed when some neighbours are invisible to the actor, how keys stay short, and how a rewrite of many rows stays safe next to concurrent moves and creates. Full design: [SPEC-020 §4.3](../../06-specs/SPEC-020-display-options-board.md#43-manual-order-position-on-issueupdate).

## Options
1. **A separate `issue.move` operation.** Clean name, but a drop that also changes a property (a board column) becomes two operations and two undo steps.
2. **`position` on `issue.update`** (and per patch of `issue.bulkUpdate`). One drop is one operation and one undo step.
3. **Key length:** no limit; a nightly re-key; or a **limit with neighbourhood re-spacing** when a key passes it.
4. **Re-space gaps:** even spacing (rejected: a non-member could count hidden rows from the gap size); uniform random gaps (a sorted random sample); heavy-tailed (log-uniform) gaps (tried in simulation, not chosen, D19).
5. **Retry:** a handler retry (forbidden by `.claude/rules/operations.md`), a lock upgrade (two upgraders deadlock), or an executor-level rerun that starts exclusive.

## Decision
Options 2, a limit with re-spacing, **uniform random gaps**, and an executor-level rerun. In short:

- **One global `sortOrder`, moved by `issue.update {position: {after?, before?}}`** and per patch of `issue.bulkUpdate`. The neighbours are `IssueRef`s declared **absent when unresolved** (`orAbsent`, SPEC-003 §4), only on those two fields (pinned by `LENIENT_REF_OPERATIONS`). An unknown, purged, invisible or key-narrowed neighbour is treated as absent, the same way in every case.
- **Bounds are computed over the issues the actor can see**, so a **normal** move's key never depends on an invisible issue.
- **The order advisory lock** (`LOCKS.issueOrder`) comes first: `issue.create` and moves take it shared, a re-space takes it exclusive. It stops a move from reading keys that an uncommitted re-space has already rewritten.
- **A position-only change writes no history, emits no `issue.updated` event and doesn't touch `updatedAt`** (D10).
- **Key limit: 128 characters**, an executor dependency (`orderKeyMaxLength`), not configuration, so tests inject 12.
- **Re-spacing.** When a key would pass the limit, the handler throws `RespaceNeeded` before any write. The **executor** reruns the call once in a fresh transaction, on both `execute` and `executeSynced`, with no backoff and outside the 40001/40P01 retry budget, in re-space mode (exclusive lock from the start). It is never a handler retry. The run (up to 50 rows each side of an insertion point, grown by doubling) is planned with unlocked reads, then locked once in ascending id, and written through `repo.updateEach` (one `U` per row, only `sortOrder`, no history or `updatedAt`). New keys are a **uniform random sorted sample** of the key range.
- **Caps and fallbacks.** At most **1,000 run rows per call**. If a gap still doesn't fit, the server uses the shortest key that fits, **over the limit**, and logs one `warn`. A placement that a skip moves out of its planned gap gets the same fallback. So 128 characters is not an absolute bound.
- **Undo** is the inverse of an action as runs of moved issues in ascending order. "Changed since" compares recorded **neighbours**, never keys, because a re-space rewrites keys without changing the order (SPEC-020 §4.3 item 11; [ADR-0030](0030-undo-redo-inverse-operations.md)).

## What a re-space reveals (accepted exception)
D14 first said random gaps mean a gap **never counts** invisible issues. **That was wrong** (D19). For `n` sorted uniform keys, the gap across `k` hidden rows is about `(k + 1) / (n + 1)` of the key range. In the coordinator's simulation (2026-11-30) with 101 keys and 40 hidden issues the gap averaged about 40% of the range (±5%).

So a re-space lets someone outside a private team **estimate how many of its issues sit between two issues they can see, in a re-spaced stretch**. They can also see that a re-space happened, which of their own rows it rewrote, and so roughly how big the run was. The call rewrites up to 1,000 surrounding rows as well as its own issues (up to 1,250 rows in one bulk call), private ones included. Nothing else about an invisible issue is sent: no id, title or other field, and each row's `U` goes only to that row's own groups (AC-25, `order-respace-leak.int.test.ts`).

**The user accepted this on 2026-11-30 ("Accept the estimate", D19)** and kept uniform random gaps. This ADR claims no other purpose for them. It is recorded in [permissions.md §5](../../03-domain/permissions.md#5-leak-checklist-must-be-covered-by-tests) beside SPEC-001 D2's team-key exception. Log-uniform gaps over eight decades still told 0 hidden rows from 5 about 87% of the time in the same simulation, so they were not chosen.

## Known limits
- **Accepted by the user (D20, 2026-11-30):** when more than 250 issues are moved into an empty column sorted manually (or to an end with no `down` and no `up`) and the server skips the very first issue `S1`, the issues stay in order within two groups, but the groups can be the wrong way round. Nothing is lost, the message names the skipped issue, and no server rule is added. D20 covers that case only.
- **Accepted by the user (D21, 2026-11-30):** in a manually sorted block move of more than 250 issues (SPEC-020 §3.6 item 6), an anchor (`down`, `up`, or the first issue `S1` in an empty column) can stop resolving before every chunk has run, because it was purged or the user lost access to it. The first issue of each chunk left without a usable position then keeps its old key, so part of the block can stay near its old place and the parts can be out of order. Nothing is lost or duplicated.
- The insertion point in re-space mode can lie after hidden rows between the visible neighbours. The order seen by anyone who sees both neighbours and the issue is still correct.
- A re-space is rare but costs a double run and holds the order lock exclusive until commit.
- An undo of a block move restores each moved issue by its recorded neighbours. If an earlier inverse chunk is rejected, the rest still lands, in order, next to their anchors (SPEC-020 §4.3 item 11).

## Consequences
+ A drop that changes a property and the position is one operation, one history entry, one undo step.
+ The normal move reveals nothing about invisible issues, and an invisible neighbour is answered and stored exactly like an unknown one in both modes (AC-14, `order-position-leak.int.test.ts`).
+ Keys stay short without a background job, and concurrent moves, creates and re-spaces serialize safely.
− The estimate above. It is a real, accepted leak, not a proof of nothing.
− A re-space writes many `U` rows, and every client holding one of them receives it. A move and a re-space never interleave.
− The executor, `repo` and the registry each gain a concept (`RespaceNeeded`, `updateEach`, `orAbsent`). [SPEC-003](../../06-specs/SPEC-003-operation-registry-executor.md), and SPEC-011 §4.8 are updated with this ADR; `.claude/rules/database.md` gets the new retry cause once the user approves that edit (SPEC-020 §12).
− The user granted exceptions to the testing hold for the real-server tests (D15, 2026-11-26): `order-respace.int.test.ts` (AC-15).
