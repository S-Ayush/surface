# ADR-0029: Bulk issue operations with per-issue outcomes

Status: **Accepted** (decided by the user, SPEC-022 D19, D20 and D22, 2026-11-25; recorded at the M2 acceptance gate) · Date: 2026-11-30 · Builds on [SPEC-003](../../06-specs/SPEC-003-operation-registry-executor.md) and [sync-protocol](../sync-protocol.md); no ADR is superseded.

## Context
M2 lets a person select many issues and change, delete or restore them together (SPEC-022), and lets a block of selected issues be dragged (SPEC-020). The registry and the sync protocol assumed one outcome per operation: a call either applies or fails. A selection mixes issues that can change and issues that can't (archived, deleted, a status the issue's team doesn't have, an issue another person purged). The user needs the rest to apply and the others reported. Full design: [SPEC-022 §4.2, §5, §6.2](../../06-specs/SPEC-022-selection-bulk-undo.md#42-bulk-edit-semantics).

## Options
1. **One `issue.update` per issue.** No new operation or protocol change. But the per-actor mutation bucket is 120 with a refill of 2 a second (SPEC-003 §9), so 250 updates take about 65 s, and every issue is a queue entry and an optimistic layer.
2. **One patch for every issue** (`{ids: [...], …fields}`, the illustrative shape in mcp-design). It can't express a per-issue change, which a selection drag needs (each issue's own source label, its own team's first status of a category, its own `position`).
3. **One operation per chunk of at most 250 issues, a patch per issue, with per-issue outcomes** (chosen).
A savepoint per element was also considered: it would need the repo's buffered `sync_log` rows to roll back with it, so checks before writes is simpler.

## Decision
Option 3, as decided by the user on 2026-11-25 (D19, D20, D22).

- **Operations.** `issue.bulkUpdate {updates: [{issue, …fields, position?}]}`, `issue.bulkDelete {issues}` and `issue.bulkRestore {issues}`, one operation per chunk of at most **250**. The client sums chunks into one toast and one undo entry. A bulk action takes at most 1,000 issues (D15).
- **Four phases in one transaction:** locks, then every check for every element with no write, then keys, then writes. A skipped element writes nothing (no row, history, `sync_log` entry or event); the others commit together. A database error or bug fails the whole call.
- **Lenient references, in three forms,** only where `LENIENT_REF_OPERATIONS` lists them (pinned by a lint test): `eachOrSkip` for arrays, `orAbsent` for a single ref (SPEC-020's `position` neighbours), and `elementFail` for references inside an array element. Everywhere else an unresolved reference fails the call as before.
- **Element-scoped references.** A status or label in an element resolves in **its own element's issue's team**, after that issue, one `{ok, refs | error}` result per element. A name is never resolved in a team the actor can't see.
- **Invisible is unknown.** An element naming an issue the actor can't see is skipped with the resolver's own `IssueRef` message, identical to an unknown id apart from the ref as given (rule 4; `bulk-leak.int.test.ts`).
- **A skipped element is never an anchor** for another element's `position` (SPEC-020 §4.3 item 2).
- **One typed skip channel.** An operation declares `skips`; the handler calls `ctx.skips.add`; the executor checks and bounds the list once (at most 250 entries, messages at most 240 UTF-8 bytes cut at a code point boundary) and uses it for both the `/api/ops` output and the sync result. An API answer that returns a result always has `skipped`, whatever `fields` asks for and in a `clientMutationId` replay too. An answer that leaves out the whole result leaves out `skipped` and its count too, never sending `[]` in its place. No M2 answer does this; a later spec may define one.
- **Sync protocol v0.9, additive.** An `ok` result may carry `skipped`, stored and kept on replay. For an operation that declares `skips`, an ack drops the optimistic layer but the queue keeps the entry and its promise until the result arrives, so the skips are never lost. The queue gains `localKey`, `revise`, the synchronous `onResult` hook and the `withdrawn` outcome (see [ADR-0030](0030-undo-redo-inverse-operations.md)).
- **Locks.** The lock-path table of SPEC-022 §5 (implicit foreign-key locks included) is the reference. Team-row locks that wait on key-share holders or issue rows become **`FOR NO KEY UPDATE`**.
- **The retry metric** `surface_executor_retries_total{cause}` (`serialization`, `deadlock`, `respace`) counts every detected failure, the final attempt included.

## The team-row lock cycle
SPEC-022 §5 describes a cycle between an issue edit and a label delete. It is **inferred from the code and migration `0013_issues.sql`, not reproduced.** An edit holds the issue `FOR UPDATE`, then inserts its `IssueHistory`, whose `team_id` foreign key needs `FOR KEY SHARE` on the team row. A `label.delete` holds the team row `FOR UPDATE`, then waits for the issue. `FOR UPDATE` conflicts with `FOR KEY SHARE`, so each waits for the other. The fix is `FOR NO KEY UPDATE`, and `bulk-real-server.int.test.ts` starts with the failing test (driven step by step on two connections). **Nothing was run when this ADR was written;** the argument that no cycle remains is by reading the lock order.

## Known limits
- INV-18 (a private team's assignee) is not checked on the server in M2 (SPEC-011 §4.1 puts it in M7), so the picker and the drop check are the only guard.
- A team **delete**, or a change of a team's unique key, would take `FOR UPDATE` implicitly and could still conflict with an edit's foreign-key check. M2 has no team delete, and such a path must take no issue lock after the team row.
- A stored result is kept for the client's last 100 results. If one is evicted before a replay, the replay carries no `skipped`; the toast then says "Updated. Some issues may not have changed." and the page reads again.
- Worst case a result is about 100 KB and a client's kept results about 10 MB; usually a few hundred bytes.

## Consequences
+ A selection of 250 issues is one queue entry and one request, and the user sees which issues were skipped and why.
+ API and MCP callers get the same operations and the same `skipped` list.
+ An invisible issue is skipped exactly like an unknown one (leak-tested). A bulk move can trigger a re-space, which gives the estimate accepted in [ADR-0027](0027-shared-manual-order.md).
− The registry, executor and queue each gain a concept (lenient references, element-scoped references, the skip channel, `revise`). SPEC-003 §4, §6 and §11, SPEC-002 §3 and sync-protocol §4.4, §5 and §11 change.
− Older clients ignore `skipped` and so can't report skips.
− The user granted an exception to the testing hold for the real-server suite `bulk-real-server.int.test.ts` (D24, 2026-11-26).
