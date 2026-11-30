# PLAN-022: Multi-select, bulk edit, undo and redo, context menus, peek

Implements: [SPEC-022](../06-specs/SPEC-022-selection-bulk-undo.md) · Status: **Draft** (the coordinator sets Ready; no slice starts until the user says so) · Order: **M2, the widest plan**: the server foundations (S1 to S5) and the queue (S6 to S8) start first and in parallel; the client slices follow them · Depends on: the slice-level "Cross-plan dependencies" table in §2 (PLAN-020 for the order foundations and the board, PLAN-021 for views, favorites and `IssueSummary`, PLAN-023 for members and profiles), and on M1 (PLAN-002 queue, PLAN-003 executor, PLAN-005 shell and command menu, PLAN-010 labels and statuses, PLAN-011 issues, PLAN-012 list, PLAN-013 comments, PLAN-014 attachments, PLAN-015 lifecycle)

> **Foundations this plan owns** (other plans name them as dependencies):
> - **Executor and registry:** `eachOrSkip`, `elementFail` and element-scoped references (`ctx.refs.elements`); `skips` on an operation, `ctx.skips`, sync protocol **v0.9**, and `skipped` in API answers; `issue.bulkUpdate`, `issue.bulkDelete`, `issue.bulkRestore`; `FOR NO KEY UPDATE` on every team-row writer the specs name, **with the failing deadlock test first**; the `surface_executor_retries_total{cause}` counter; the registry's `inverse` hook, `UNDOABLE_OPERATIONS` and its lint rule; the new `UI_CONTEXTS`.
> - **Queue (`packages/sync-client`):** `localKey`, `revise`, `onResult`, `withdrawn`, `acked` and kept entries, the inspector change, and the description saver's move to `localKey`.
> - **Web:** selection, the bulk action bar and block moves across chunks; the undo stack and position inverses; context menus (the target registry, every menu of SPEC-022 §3.11 and every missing command in its "Gaps" list); peek.
>
> **Not owned here (named as dependencies):** from PLAN-020, the view-state types and pure functions (`dropPatch`, `positionFor`, `blockPositions`, `preOrderRuns`, `positionInverses`, `placedNeighbours`), `position` on `issue.update`, `orAbsent` and the first `LENIENT_REF_OPERATIONS` list with its lint test (S4 extends it), `LOCKS.issueOrder`, `ctx.order`, `RespaceNeeded` and its rerun, `repo.updateEach`, re-spacing, display options, the board and its drag and drop; from PLAN-021, filters, views, favorites, team pinning, label pages and their own command definitions; from PLAN-023, `rateBucket`, `logFields`, URL log redaction, `issue.search`, recents, the Search page, members and profiles.
>
> **Branches:** `p022-s<n>-<topic>`, for example `p022-s1-team-lock`.
>
> **Testing hold ([plans README §6](README.md#6-testing-hold-e2e-smoke-and-integration)):** no new e2e, perf, smoke or Postgres tests, **except** (a) `bulk-real-server.int.test.ts` (the user's exception of 2026-11-26, D24; AC-8, AC-9, AC-14; **it starts in S1**), (b) the private-team leak tests (`bulk-leak.int.test.ts`, `context-menu-leak.int.test.ts`) and (c) the sync property suite. Rows that need a browser or a running stack are marked ⏸ and checked by hand in S34; their unit parts are written now. Leak and permission properties use `propertyParameters(…, { full: true })` and run every case in every tier. Story tests need Chromium and are the local Definition of Done of the UI slices, outside `pnpm check`.
>
> **Migrations:** none in this plan. A skipped list is stored in the existing `client_mutations.last_results` jsonb column. The latest migration is `0017_attachments.sql`; no slice here needs the next number. If one turns out to, it is marked "Migration" in its slice and the number is assigned then. Other M2 plans do add migrations; see §5 for what that means for going back.
>
> **`BUILD_MILESTONE` stays `M1`** (`apps/web/src/shortcuts/milestone.ts`) until PLAN-023 S27, the M2 close-out, changes it. This plan's key bindings are registered but not live before then; a by-hand check sets it locally and never commits it.
>
> **M6 and the coordination file.** If PLAN-060 S1 is on `main` when an operation slice (S9, S11) starts or rebases, that slice follows its key-permission rules for the new operations. S5 and PLAN-061 S1 change the same part of `execute.ts`: see S5. The order of merges is in `sessions/m2-coordination.md` (the coordinator writes it); M6's drafts are not copied here.
>
> **Linear is checked in Chrome by the coordinator or with the user, never with the Linear connector.** A difference found is a dated change to SPEC-022 that the user approves; a slice never changes behaviour on its own.
>
> **`.claude/rules/` changes are not slice work.** The user is deciding them separately (SPEC-022 §12's last rows).

---

## 1. Slices

Sizes: S ≤ 1 day, M 2 to 3 days, L 4 to 5 days. Every slice is one branch and one PR, independently mergeable with a green `pnpm check`. Test paths use these short names: `server/test/` is `apps/server/test/`, `web/test/` is `apps/web/test/`, `sync-client/test/` is `packages/sync-client/test/`, `ops/` is `packages/operations/src/ops/`, `sim/test/` is `tests/sync-sim/test/`.

### S1: The team-row lock cycle: failing test, then `FOR NO KEY UPDATE` · M
Fixes today's code, so it does not wait for the bulk work. The cycle is **inferred, not reproduced** (SPEC-022 §5, ADR-0029): an edit holds issue X `FOR UPDATE`, then inserts its `IssueHistory` row, whose `team_id` foreign key needs `FOR KEY SHARE` on the team row; a `label.delete` holds the team row `FOR UPDATE` (`labels/access.ts`) and waits for X (`issues/cascade.ts`).
- **First commit, the test, before any lock changes.** `sim/test/bulk-real-server.int.test.ts` is created here (the file the bulk suite adds to in S12; it sits with the other `*-real-server.int.test.ts` files that `sim:deep` picks up once they hold a property). The first test drives the cycle **step by step on two connections, no sleeps**: connection A takes issue X `FOR UPDATE` (as `lockIssueForWrite` does) and stops; connection B runs the label delete (through an executor built with `retries: 0`, so a `40P01` surfaces as `CONFLICT` instead of being retried away, or the same statements as raw SQL) until `pg_stat_activity` shows it waiting on a lock, polled with a deadline; then A inserts its `IssueHistory` row. The database gets a short `deadlock_timeout`, and a `lock_timeout` only as a guard so a hang fails the test instead of blocking the run. **A lock timeout alone does not prove a deadlock and is not accepted as the failing result.** On today's code the test must either end in `40P01`, or show **both waits at once** (`pg_stat_activity` or `pg_blocking_pids` show B waiting for A's issue lock and A's history insert waiting for B's team-row lock) before any lock changes; after the fix, both finish.
- **The stop rule.** If the test can neither end in `40P01` nor show both waits on today's code, **the slice stops and reports that to the coordinator before any lock is changed.** The output of the failing run (or of the failed attempt to fail) goes in "As built".
- **Second commit, the fix.** `.for('update')` becomes `.for('no key update')` on the team row in `handlers/labels/access.ts` (`lockTeam`), `handlers/statuses/access.ts` (`lockTeam`), `handlers/teams/set-estimates.ts` and `handlers/teams/update-automations.ts` (`update-automations.ts` is the correct file. The spec's name `teams/automations.ts` is a description error, in SPEC-020 §12's row "apps/server `handlers/labels/access.ts` `lockTeam`, `handlers/statuses/access.ts` `lockTeam`, `handlers/teams/set-estimates.ts`, `handlers/teams/automations.ts` (code, recorded here)" and in PLAN-020's mention of it: change `handlers/teams/automations.ts` to `handlers/teams/update-automations.ts` there. `automations.ts` holds only the `LockTeam` interface and a comment, which this slice corrects too). `label.moveToWorkspace` takes the same `lockTeam` helper, so it is covered. `FOR SHARE` readers (`issues/access.ts`, `auto-access.ts`) stay. Comments that say "team row `FOR UPDATE`" are corrected: `labels/core.ts`, `statuses/core.ts`, `teams/estimates.ts`, `teams/automations.ts`, `issues/auto-core.ts`, `issues/cascade.ts`.
- **The lock models.** `server/test/issue-label-lock.test.ts` models `label.delete` and `status.delete` with the team row `FOR UPDATE` and an edit with no foreign-key lock, which is why it never saw the cycle. It gains the implicit `FOR KEY SHARE` on the team row (and on the status and the assignee user) in the edit's history insert and the new mode on the writers, and still fails a run on any wait-for cycle. `server/test/issue-lock-order.test.ts` keeps its order check.
- **A unit test** `server/test/team-row-lock-mode.test.ts` runs each of the five writers (label delete and move, status writers, `team.updateAutomations`, `team.setEstimates`) against a recording transaction and asserts the team-row lock is `FOR NO KEY UPDATE`; it does not forbid `FOR UPDATE` on a team row elsewhere: a path that changes a unique key may use it (SPEC-022 §5's named gap).
- **`apps/server/src/db/README.md`:** a short "Row locks" note: the global order of SPEC-011 §4.8 (workspace → team → statuses → labels → issues → thread root; the order lock first when PLAN-020 lands), team-row locks are `FOR NO KEY UPDATE` unless a unique key changes, the foreign-key `†` locks, and the named gap (a team delete or a unique-key change takes `FOR UPDATE` implicitly and must take no issue lock after the team row).
- Migration: none. Operations: none.
- Depends on: nothing.
- **Tests:** `sim/test/bulk-real-server.int.test.ts` (the cycle; fails before the fix), `server/test/team-row-lock-mode.test.ts`, `server/test/issue-label-lock.test.ts` (updated model), `server/test/issue-lock-order.test.ts`. The existing `status-delete-*`, `label-delete-cascade.test.ts` and `label-leak.int.test.ts` still pass.
- **Done when:** the cycle test passes with the fix and was shown on today's code ending in `40P01` or showing both waits (or the slice stopped and reported); the unit test pins the mode; `pnpm test:int` passes on `bulk-real-server.int.test.ts`, `label-leak.int.test.ts`, `status-leak.int.test.ts`, `issue-leak.int.test.ts`.
- **Covers:** AC-14 (first test and the unit assertion; the concurrency half is S12).
- **Docs:** remove the "not built yet" notes in SPEC-010 §4.4 (and its D30 row) and SPEC-011 §4.8; the db README note above; "As built".

### S2: The executor retry counter · S
- `surface_executor_retries_total{cause}` in `apps/server/src/executor/metrics.ts` (a `Counter`, `cause` = `serialization`, `deadlock`, `respace`), registered with the other metrics when `/metrics` is enabled; `noMetrics`-style no-op otherwise.
- `inTransaction` (`executor/transaction.ts`) gains an `onRetryCause(cause)` option called on **every detected failure of that cause, including the final attempt that ends as `CONFLICT`** (the counter reads "a deadlock that exhausts the budget counts once more than its reruns"). `execute.ts` passes it from `createExecutor`; `transactionRunner` (auth routes) does not count. `respace` is declared and exposed as a function the executor's rerun calls: **the rerun itself is PLAN-020's**, which calls this counter; here a test calls it directly.
- Migration: none. Operations: none.
- Depends on: nothing. **S2 owns the counter and merges before PLAN-020 S5**, which adds only the `respace` cause on top and calls it from the rerun; S12 reads it, and so does PLAN-020 S12's "no deadlock" assertion.
- **Tests:** `server/test/executor-retries.test.ts` (a fake client that fails with `40001`, `40P01` and then succeeds, and one that exhausts the budget: counts are reruns plus the final attempt; `respace` counts once per call; the metric is on `/metrics` when enabled and absent when not), `server/test/metrics.test.ts` (extended).
- **Done when:** the counter appears on `/metrics` with the three causes and counts as above.
- **Covers:** AC-14 (the counter half), SPEC-022 §6.2 item 5.
- **Docs:** SPEC-004 §metrics "not built yet" note removed; SPEC-003 §6 "Reruns" note.

### S3: New command contexts in `UI_CONTEXTS` · S
An early, small slice: PLAN-021's commands need these contexts.
- `packages/operations/src/ui.ts`: `UI_CONTEXTS` gains `list`, `view`, `favorite`, `teamTab`, `group`, `draft`, `status`, `label`, `member` (additive; `UiTarget.kind` follows). `apps/web/src/command-menu/context.ts` and `model.ts`: `CommandContext.target` and `CommandTarget.kind` accept them. The registry lint (`lint.ts`) checks every `ui.contexts` value is in the list. `docs`: the context list in command-menu §3.3 is already merged at the gate; here the code catches up.
- No operation changes its contexts here: later slices (and PLAN-021) attach them. A fixture operation in the test proves a `ui` entry with each new context passes the lint.
- Migration: none. Operations: none (contexts only).
- Depends on: nothing.
- **Tests:** `ops/ui-contexts.test.ts` (the nine are in `UI_CONTEXTS`; a `ui` entry with each lints; an unknown one fails), `web/test/command-target.test.ts` (extended: each new kind makes a target and a chip).
- **Done when:** both lists have the nine; `pnpm registry:lint` passes; PLAN-021 can import them.
- **Covers:** AC-35 (the contexts half).
- **Docs:** SPEC-003 §3.1 "not built yet" marker for `ui.contexts` if present; "As built".

### S4: Element-scoped references and the lenient forms · L
`eachOrSkip`, `elementFail` and element-scoped references (SPEC-022 §6.2 items 1 and 2, SPEC-003 §4 as changed at the gate). No operation uses them yet except a test fixture; S9 and S11 declare the real ones.
- `apps/server/src/executor/refs/plan.ts`: `RefLocation` gains a path pattern (`['updates', '*', 'status']`), a sibling scope (`['updates', '*', 'issue']`) and a `mode` (`eachOrSkip`, `orAbsent`, `elementFail`). `collect` stops refusing references inside arrays of objects for these locations; elsewhere it still refuses. The mode comes from the operation's declaration, not from the input schema, and the operation must be in `LENIENT_REF_OPERATIONS`.
- `refs/resolve.ts` and `refs/sources.ts`: resolve each element's scoped references **after** that element's scope, **never** when the scope did not resolve; the result is one `{ok: true, refs} | {ok: false, error: {code, message, path}}` per element, with `path` relative to the element. **Any** failure of any reference of an element (not found, ambiguous, a deactivated assignee, outside an API key's `teamIds`, a name that exists only in an invisible team) is that element's error and nothing of it resolves alone. An unknown issue gets the resolver's own `refNotFound` message (`Issue "ENG-99" not found. Use an issue identifier like ENG-123, or an issue id.`), so invisible and unknown are byte-identical apart from the ref as given. The invisible team is never searched.
- `executor/key-scope.ts`: the API-key backstop (`refOutsideKeyTeams`) runs **per element**; an element-scoped ref in a team outside the key's `teamIds` is that element's `NOT_FOUND` (absent for an `orAbsent` ref).
- `executor/context.ts`: `ctx.refs.elements('updates')` returns the per-element array, aligned with the input.
- `packages/operations/src/lint.ts`: **extends** `LENIENT_REF_OPERATIONS` (PLAN-020 creates it with `issue.update`'s `position.after` and `position.before`) with the bulk entries of §6.2 item 1: `issue.bulkUpdate`: `updates[].issue` (`eachOrSkip`), `updates[].status`, `updates[].assignee`, `updates[].addLabels[]`, `updates[].removeLabels[]` (`elementFail`), `updates[].position.after` and `.before` (`orAbsent`); `issue.bulkDelete` and `issue.bulkRestore`: `issues[]` (`eachOrSkip`). The lint test fails when any other field declares a lenient mode. SPEC-003 §11 rule 9 text.
- Migration: none. Operations: none registered (a test-only operation exercises the plan).
- Depends on: **PLAN-020 S7** (`orAbsent` and the first `LENIENT_REF_OPERATIONS` list with its lint test).
- **Tests:** `server/test/ref-plan.test.ts` (extended: patterns, sibling scope, mode, still refused elsewhere), `server/test/ref-elements.test.ts` (per-element results; scope fails so nothing else resolves; any single failure fails the element; the key backstop per element; messages identical for unknown and invisible), `server/test/ref-elements.leak.prop.test.ts` (property, `propertyParameters(…, { full: true })`: a status or label name that exists only in a private team the actor cannot see gives exactly the answer an unknown name gives, for every mix of members and non-members), `ops/lenient-refs.test.ts` (the lint pins the list; everything else still fails whole).
- **Done when:** a fixture bulk operation resolves a mixed input with the right per-element results, and the lint rejects an unlisted declaration.
- **Covers:** AC-13; the reference half of AC-8, AC-10, AC-11 and E54.
- **Docs:** SPEC-003 §4 and §11 "not built yet" notes removed; "As built".

### S5: The skip channel, `skipped` in API answers, sync protocol v0.9 · L
One typed channel feeds both the `POST /api/ops` answer and the `/sync/mutate` result (SPEC-022 §6.2 item 4).
- `packages/operations/src/define.ts`: an optional `skips: {inputKey: 'updates' | 'issues'}`; the published output schema (`schema.ts`, OpenAPI) includes `skipped` for such an operation.
- `apps/server/src/executor/context.ts`: `ctx.skips.add(index, error, path?)` and `list()`. New `apps/server/src/executor/skips.ts`: **checks** the list once (each `index` in range and named at most once, `path` segments field names or integers, at most 6, each at most 32 bytes; otherwise `INTERNAL`) and **bounds** it (at most 250 entries; each `message` made well-formed with `toWellFormed()`, then cut at a **code point boundary** to at most 240 UTF-8 bytes, with "…" when cut). The same checked list is used twice: `execute` adds `skipped: [{index, issue: <ref as given>, code, message, path?}]` (the ref echoed from the input at `index`), `executeSynced` stores `skipped: [{index, code, message, path?}]` in the result (no id echoed).
- **The `skipped` rule (SPEC-022 §6.2 item 4, AC-12). It is settled and on `main`.** It lives in one module, `apps/server/src/executor/skipped.ts`, with **one function per step**, because `execute.ts` stores the output **inside** the transaction (`record(… storedOutput(def, applied.output) …)`) before `shapeOutput` applies `fields`, so one step cannot do both jobs:
  - **(a) `attachSkipped(output, list)`**: after the handler, the executor checks and bounds `ctx.skips.list()` (above) and adds `skipped` (`[]` when nothing was skipped) to the **full** output, inside `apply`, **before `storedOutput` and `record`**, so the stored replay carries the whole list. The output schema declares `skipped`, so `storedOutput` keeps it.
  - **(b) `restoreSkipped(shaped, full)`**: after `shapeOutput` projects the answer, **for a new call and for a replay alike**, copy `skipped` back from the **full** output, **only when there is a result**. An answer that leaves out the whole result leaves out `skipped` and its count too, and never sends `skipped: []` in its place. No M2 answer leaves out a whole result, so today the "no result" branch is reached only by a unit test.
  - A replay uses the stored full output, **never `ctx.skips`** (the handler does not run), with its own `fields`. An operation without `skips` is unchanged.
- **Shared code with M6.** PLAN-061 S1 changes the replay checks in the same part of `execute.ts`. Either slice may merge first, but **neither starts while the other is changing that code**. Whichever merges second rebases on the other, reruns both sets of tests, and adds (1) a test that an answer with no result never gets `skipped`, and (2) a test that an answer with a result always has the full list, replays with different `fields` included.
- `packages/sync-protocol/src/mutate.ts`: `mutationOkSchema` gains the optional `skipped` (bounds above). **Without it `claimSeq`'s `mutationResultSchema.safeParse` strips the key on replay** (`sync/client-mutations.ts`); `recordResult` stores it. Older clients ignore it. `decodeMutateResponse` accepts results with and without it.
- Migration: none (jsonb). Operations: none registered (a fixture operation with `skips` and a fake handler exercises it).
- Depends on: nothing. **Used by:** S6, S9, S11. **Merge order with PLAN-061 S1** as above.
- **Tests:** `server/test/skips.test.ts` (check and bound: index range and duplicates, path limits, an emoji and a lone surrogate at the cut give well-formed storable text, a 320-character ref in a status message is cut, 250 maximal entries serialize under 100 KB), `server/test/skipped-output.test.ts` (**the stored output has the whole list**; `fields` absent, naming `skipped`, or naming other fields: whole `skipped`; a replay with the same or different `fields` returns the same `skipped` without running the handler; `[]` when nothing was skipped; **no result gives no `skipped`**; an operation without `skips` is unchanged), `server/test/mutate-skipped.test.ts` (`/sync/mutate`: the result has `skipped` without the ref; replay of a seq returns it unchanged; an older decoder ignores it), `packages/sync-protocol/test/mutate-skipped.test.ts` (codec with and without), `server/test/client-mutations.test.ts` (extended: `recordResult` stores 250 entries as jsonb; `claimSeq` keeps the field).
- **Done when:** the three entry points (API, sync, replay) agree, the two steps are the only code that adds or restores `skipped`, and the merge-order rule with PLAN-061 S1 is met (the two extra tests exist if S5 is the second to merge).
- **Covers:** AC-12 (server and codec halves).
- **Docs:** sync-protocol §4.4 and §5.1 "not built yet" notes (the queue half closes in S6); SPEC-003 §6 skip channel note; "As built".

### S6: Queue: results that carry `skipped`, kept entries, `acked`, `onResult` · L
Queue change 1 of 3: nothing is lost when the ack beats the response (SPEC-022 §6.2 item 4, E50 to E52). **Property tests for every order of ack, response, crash and reload.**
- `packages/sync-client/src/queue.ts` (790 lines): `MutationOutcome` `confirmed` carries `skipped`; `PendingRecord` (`storage/types.ts`, all three storage backends and the worker RPC) gains `skipped` and `acked`; `DispatchOptions` gains `onResult(result)`, called **once, synchronously inside `#apply`, before `#flush` and before the overlay is rebuilt**, with `{status: 'ok', skipped}` or `{status: 'rejected', error}`, whether the result came from a response or from a replay after a reload.
- For an operation that declares `skips` the queue **keeps the entry and its promise until the result has arrived**: *result first:* the record gets `lastSyncId` and `skipped` and is stored; the promise settles `confirmed` with `skipped` when the replica reaches `lastSyncId`. *Ack first* (`#apply`'s "already confirmed by an ack that beat the response"): `confirm()` drops the optimistic layer (the replica holds the commit) and stores `acked: true`, **keeps** the entry and promise; the response or a replay settles it and removes it. After a crash the entry is stored with `acked: true` and no result, so it is **sent again**, and the server answers from `claimSeq`; the mutation is not applied twice. An evicted result (more than `KEPT_RESULTS` = 100 later results) replays without `skipped`: the outcome is `confirmed` with a flag the web turns into "Updated. Some issues may not have changed." and a re-read of the page's server part (E52).
- Operations that declare no `skips` behave exactly as today (a test pins it).
- Migration: none (records gain optional fields; old records load without them). Operations: none. **Slice check:** the code shows `isPendingRecord` (`storage/indexeddb.ts`) tests only the old fields, so an older client loads a record that has the new ones; what an older queue does with an `acked` record was not read and is **unverified**: the slice checks it and records the answer.
- Depends on: S5 (the codec). Can start against a fixture codec.
- **Tests:** `sync-client/test/queue-skipped.test.ts` (result first, ack first, a reload between ack and response, an evicted result, a rejected result, `onResult` once per mutation and before the next flush, an operation without `skips` unchanged), `sync-client/test/queue-skipped.prop.test.ts` (property: any interleaving of send, ack, response, loss, crash and reload settles each promise `confirmed` with `skipped` **exactly once**, applies no mutation twice and loses no skip), `sync-client/test/storage.contract.test.ts` (extended: `skipped` and `acked` round-trip in memory and fake-indexeddb), `sync-client/test/queue.prop.test.ts` (still green).
- **Done when:** every interleaving above ends with the right outcome and a stored result is never needed twice.
- **Covers:** AC-12 (client half); E50, E51, E52.
- **Docs:** sync-protocol §5.1 and SPEC-002 §3.5, §5.4 notes ("not built yet" removed for these parts); "As built".

### S7: Queue: `localKey`, the inspector and the description saver · M
Queue change 2 of 3: a key that survives renumbering (SPEC-022 §4.3).
- Every queue entry gets a `localKey` (a UUIDv7 made at dispatch, stored in its `PendingRecord`, kept across `#renumber`, `SEQ_GAP` and adoption; records stored before this slice get one on load). `onQueued` gives `{clientId, seq, localKey}`. `PendingView` (`queue.ts`) carries `localKey` and `acked`.
- **Inspector:** `packages/sync-react/src/SyncInspector.tsx` shows each pending entry's `localKey` and whether it is `acked` (SPEC-002 §5.4; a withdrawn call is not listed, which S8 makes true).
- **The description saver** (`apps/web/src/features/issues/description-save.ts`, 582 lines; `description-savers.ts`; used by `IssueDescription.tsx`) tracks its own saves and "other unconfirmed changes to this description" by `localKey` instead of `clientId:seq` (SPEC-012 row of §12, SPEC-022 §4.3). Behaviour is unchanged; the existing saver tests are rewritten to the new key and a new one renumbers under it.
- Migration: none (optional field; IndexedDB version unchanged unless the open code needs a bump, decided in the slice and noted in "As built"). Operations: none.
- Depends on: S6 (`acked`).
- **Tests:** `sync-client/test/queue-local-key.test.ts` (the key is stable across `#renumber`, a `SEQ_GAP`, a reload and adoption; an old record gets one), `sync-client/test/inspect.test.ts` (extended), `web/test/issue-description-save.test.ts` (the saver survives a renumbering; a tracked save is found by `localKey`), `web/test/issue-description.test.tsx`, `sync-react/test` (inspector rows show key and `acked`).
- **Done when:** nothing in `apps/web` or `packages/sync-react` reads `clientId:seq` to track a pending mutation.
- **Covers:** AC-39 (the `localKey` half: "the description saver's key stays valid"); SPEC-012 saver row of §12.
- **Docs:** SPEC-002 §3 and §5.4 notes; SPEC-012 saver note "not built yet" removed; "As built".

### S8: Queue: `revise`, `withdrawn` and the structural lock · L
Queue change 3 of 3: the undo stack can fix inverse calls that were never sent. **Property tests, fake transport and fake storage.**
- `MutationQueue.revise(localKey, input | null)` → `'ok' | 'refused'` (SPEC-022 §4.3). **Eligible** only if the entry was dispatched by this queue instance (not adopted), `sentAt` is `undefined` (not `sent`: `#refused` and `#renumber` reset `sent` and keep `sentAt`), it is not in the batch in flight and not acked, **and every later entry meets the same test**. Otherwise `'refused'`.
- **Atomic and before any send.** `revise` sets the queue's `revising` hold in its first synchronous statement (so `#flush` sends nothing); parses the new input with the operation's schema and the `dispatch` size limit (`'refused'` on failure); then in **one storage transaction** removes the old seqs, writes the new records (new input and seqs, same `localKey`s) and `nextSeq` (new transaction method on the storage interface, implemented for memory, IndexedDB and the worker RPC). In-memory entries and the overlay change only after the write commits; the hold is released and the queue flushed after it. A failed write or a fenced tab changes nothing and answers `'refused'`. **A withdrawal** (`null`) gives the freed seq to the next never-sent entry and renumbers the later ones down by one, so seqs stay consecutive.
- **A structural lock** makes `revise` and `#renumber` run one at a time. A withdrawn call's promise settles `{status: 'withdrawn'}` (`MutationOutcome`), the overlay is rebuilt without it, and it is not listed by the inspector.
- Migration: none. Operations: none.
- Depends on: S7 (`localKey`), S6 (`onResult` is how the stack learns, used from S23).
- **Tests:** `sync-client/test/queue-revise.test.ts` (eligibility: created by this instance, `sentAt` undefined, not in flight, not acked, later entries eligible; `sent` alone, a `#refused`/`#renumber`-reset entry and an adopted entry are refused; revalidation and size limit; **crash before and after the storage write** (reload sees all-old or all-new records, never a mix, nothing sent under an unstored seq); a lost response; a batch split by `#batchLimit`; `SEQ_GAP` and `#renumber` during a revision; two withdrawals in a row (E53); a failed or fenced write; the promise settles `withdrawn`; a rejection with a later unsent inverse: no send between the result and the revision, via `onResult`), `sync-client/test/queue-revise.prop.test.ts` (property: any sequence of dispatch, send, response, ack, crash, reload, revise and withdraw keeps the seqs sent consecutive and applies no mutation twice), `sync-client/test/storage.contract.test.ts` and `storage.failure.test.ts` (extended).
- **Done when:** the properties hold for memory and fake-indexeddb storage.
- **Covers:** AC-39; E53; E12 (the queue half).
- **Docs:** SPEC-002 §3, E5 and sync-protocol §5, §5.5, §10 (test obligation 9) notes; "As built".

### S9: `issue.bulkUpdate` without `position` · L
The operation, its handler, its prediction and its leak tests (SPEC-022 §4.2, §5, §6.1).
- `packages/operations/src/ops/issue.ts` (or a new `ops/issue-bulk.ts`): `issueBulkUpdate` = `{updates: [{issue, status?, priority?, assignee?, estimate?, dueDate?, addLabels?, removeLabels?}] (1 to 250 elements, each at least one change, each issue named once; a label in both lists of one element is `INVALID_INPUT`)}` → `{updated: {id, identifier}[], skipped: […]}`; `skips: {inputKey: 'updates'}`; `p.any()`, not destructive; summary, description, ≥ 2 keywords and examples that run against the seed fixture (SPEC-003 §11, `pnpm registry:lint`); `ui`: none (the property commands gain the `issues` target in S15). Textual duplicates (trimmed, case-folded) fail `INVALID_INPUT` "Each issue can be named once."; "Name 1 to 250 issues." and "Give each issue at least one change." are the other Zod messages (§6.3).
- **The prediction is one shared function** (`ops/issue.ts`: extract `predictIssueUpdate` from `issue.update`'s `optimistic`; `issueBulkUpdate.optimistic` calls it per patch whose issue it holds, in input order), so a bulk change and N single changes predict the same rows. A patch whose issue the store does not hold predicts nothing.
- **The handler** `apps/server/src/handlers/issues/bulk-update.ts` composes `updateIssue`'s internal functions (`handlers/issues/core.ts`) in the **four phases of §4.2 in one transaction**: (1) **locks** in the §5 order: the status and label key locks of every patch (`FOR KEY SHARE`, statuses ascending then labels ascending), then the chunk's issues `FOR UPDATE` in **one ascending-id statement** through `lockIssueForWrite` (`edit` or `lifecycle` mode); (2) **checks for every element in input order with no write at all** (lifecycle rule under the lock, the re-read of status and labels, INV-07 and the label limit, estimate scale; INV-18 is **not** checked on the server in M2, E4); an element that fails a check goes to `ctx.skips` with the code and message `issue.update` would have given; an element naming the same visible issue as another (by identifier and by UUID) fails the **whole call** `INVALID_INPUT` and writes nothing, while unresolved refs are compared only as given; (3) keys (nothing here; S10 adds them, through PLAN-020 S11's `placeIssues`); (4) **writes in input order, only for elements that passed**, through the repo exactly as `issue.update` does (one `U` per changed issue; `D` then `U` when an assignee change moves a public issue's `user:` groups), history and one `issue.updated` event per changed issue. A skipped element writes nothing: no row, history, `sync_log` entry or event. A database error or bug fails the whole operation.
- The log line carries `updated` and `skipped` counts, never skipped ids (SPEC-022 §10).
- Declares its lenient references in `LENIENT_REF_OPERATIONS` (S4's list).
- Migration: none. Operations: **`issue.bulkUpdate`** (new).
- Depends on: S4, S5.
- **Tests:** `ops/issue-bulk-update.test.ts` (schema, messages, examples), `ops/issue-bulk-update.prop.test.ts` (**property:** for any replica state and list of patches, the bulk optimistic equals `issue.update`'s optimistic applied to each patch in order), `server/test/bulk-update-handler.test.ts` (a handler with a **fake repo that records its calls**: a skipped element makes none; archived and deleted skipped with `CONFLICT`; status not in the issue's team; label rules; estimate scale; unknown; history and events per changed issue; an injected database error writes nothing; two elements naming one visible issue fail the call; E54 cases skip whole with a path relative to the element), `server/test/issue-lock-order.test.ts` (the new writer joins the classified list and takes no lock out of order), `server/test/bulk-leak.int.test.ts` (**not held, Postgres, `propertyParameters(…, { full: true })`:** a mix of visible issues, a private team's issue the actor is not in, an issue outside an API key's `teamIds` and an unknown id applies only the visible ones; the invisible and unknown entries are identical apart from the ref as given, over `POST /api/ops` and `/sync/mutate`; nothing is written, logged or delivered for them; an Admin outside the private team gets the same; one invisible issue named by identifier and by UUID gives the same two skips as one unknown id named twice; identical text twice is the same `INVALID_INPUT` for visible, invisible and unknown refs; a status or label named in a patch resolves only in its element's issue's team and an invisible issue's names are never looked up; a stored `skipped` result replays identically).
- **Done when:** the unit and leak suites pass and `pnpm registry:lint` accepts the operation.
- **Covers:** AC-7 (fields), AC-8 (unit half, fields), AC-10, AC-11, AC-12 (the handler uses the channel); E2, E3, E4, E5 (server half), E54, E55.
- **Docs:** SPEC-011 §6.1 note, SPEC-015 §4.3 row note, domain-model §7, mcp-design §4, permissions §5 (the leak-checklist item) and events.md are already merged at the gate; "not built yet" notes removed where they exist; "As built".

### S10: `issue.bulkUpdate` with `position`: block placement and skipped anchors · M
- Each element accepts `position?: {after?: IssueRef | null, before?: IssueRef | null}` (`orAbsent` neighbours). The handler takes the **order lock shared** first when any patch has a `position` (PLAN-020 S5's `ctx.order`). **Phase 3** calls PLAN-020 S11's placement engine `placeIssues(ctx, placements, {skipped})` with the applied elements of the chunk, in input order: it computes all keys in memory, throws `RespaceNeeded` **before any write** when a key is over the limit under the shared lock, and lays out the gaps in re-space mode (SPEC-020 §4.3 item 6). **A skipped element is never an anchor:** the handler applies PLAN-020 S3's `resolveSkippedAnchors` so a `position.after` (or `before`) that names a skipped element of the same chunk is replaced by that element's own `after` (or `before`) along the chain; a loop or an unresolved end is absent. An element that names **itself** (`ENG-42` and its UUID) is skipped with `INVALID_INPUT` "An issue can't be placed next to itself." and never fails the call. A position-only patch is written with `repo.updateWhere(…, {touchUpdatedAt: false})`, an element with other fields with `repo.update` (SPEC-020 §12's `updateEach` note: bulk does **not** use `repo.updateEach`). An invisible neighbour is absent, exactly like an unknown one.
- The optimistic function takes `position` from PLAN-020's `issue.update` prediction (`keyBetween` and `jitterFromId`, no `updatedAt`).
- Migration: none. Operations: none new (`issue.bulkUpdate` gains `position`).
- Depends on: S9; **PLAN-020 S3** (`resolveSkippedAnchors`), **S9** (`position` on `issue.update`, the order lock, `ctx.order`), **S10** (the optimistic `position`) and **S11** (re-spacing and `placeIssues`); S5 and S6 of PLAN-020 and S7 arrive through S9.
- **Tests:** `server/test/bulk-update-position.test.ts` (**block placement with skips**, SPEC-020 AC-11: in a four-issue block, skipping the first, a middle and the last issue each leaves the remaining issues in order and together; an invisible skipped element gives the same placements as an unknown one; the self-naming element is skipped with `INVALID_INPUT`; the placements are identical whatever the reason an element was skipped; a re-space plan with a skipped element, SPEC-020 AC-34), `ops/issue-bulk-update.prop.test.ts` (extended: `position` included), `server/test/bulk-leak.int.test.ts` (extended: an invisible neighbour is absent and the key does not depend on it).
- **Done when:** the block cases above pass and the optimistic property includes `position`.
- **Covers:** AC-7 (position), AC-8 (block placement); E54, E55 (position cases); SPEC-020 AC-11 and AC-34 as the slice that proves them.
- **Docs:** SPEC-020 §4.3 "built by PLAN-022 S10" note; "As built".

### S11: `issue.bulkDelete` and `issue.bulkRestore` · M
- `ops/issue-lifecycle.ts`: `issueBulkDelete` `{issues: IssueRef[] (1 to 250)}` → `{deleted: {id, identifier, purgeAfter}[], skipped}` (**destructive**, so an API key needs `allowDestructive`; `optimistic` removes each held issue as `issue.delete` does); `issueBulkRestore` → `{restored: {id, identifier}[], skipped}` (no `optimistic`, as `issue.restore`). Both `skips: {inputKey: 'issues'}`, `p.any()`, `eachOrSkip` entries in the S4 list, examples and keywords; `ui`: none (the existing `issue:delete` and `issue:restore` commands route, S16).
- Handlers `handlers/issues/bulk-delete.ts` and `bulk-restore.ts` compose `deleteIssue` and `restoreIssue` (`lifecycle-core.ts`) per issue in the §4.2 phases (locks, every check, writes), through `lockIssueForWrite` in `lifecycle` mode, ascending id; lifecycle refusals become skips with the single forms' messages (SPEC-015); an archived-and-deleted mix restores both.
- Migration: none. Operations: **`issue.bulkDelete`, `issue.bulkRestore`** (new).
- Depends on: S9 (shared bulk helpers and the leak file), S4, S5.
- **Tests:** `ops/issue-lifecycle.test.ts` (extended: schema, destructive flag, optimistic removal), `server/test/bulk-delete-restore.test.ts` (fake repo: skipped elements write nothing; per-issue purge dates; mixed lifecycle states), `server/test/issue-lifecycle-table.test.ts` (**the lifecycle rule table rows exist and are tested per row** for `issue.bulkUpdate`, `issue.bulkDelete`, `issue.bulkRestore`, SPEC-015 §4.3 and AC-1 there), `server/test/issue-lock-order.test.ts` (both join the classified list), `server/test/bulk-leak.int.test.ts` (extended: the AC-10 and AC-11 cases for delete and restore, including an invisible issue named in two forms and a stored result replay).
- **Done when:** the table test has a row per operation and the leak cases pass.
- **Covers:** AC-10, AC-11 (delete and restore); the server half of AC-15; E2.
- **Docs:** SPEC-015 §4.3 and §3.1 item 4 notes (already merged; "not built yet" removed); "As built".

### S12: The bulk real-server suite: concurrency, retries and integration · M
Grows `sim/test/bulk-real-server.int.test.ts` (created in S1). Real executor and Postgres (the user's exception, D24); it is the only real-Postgres file this slice adds.
- **AC-14, the concurrency half.** A bulk edit (with and without positions) and concurrent single edits, moves, re-spaces, label deletes, status changes, auto-archive and auto-close on overlapping issues never end in `CONFLICT` after the executor's retries and end in a state equal to some serial order. The test reads `surface_executor_retries_total{cause="deadlock"}` before and after and **fails when any deadlock was detected, including one the retry recovered and one that ended as `CONFLICT`** (count 0). The S1 cycle test stays first.
- **AC-8, the integration half:** the same checks as `bulk-update-handler.test.ts` over real Postgres: a skipped element writes nothing (no row, history, `sync_log` entry or event), an injected database error writes nothing, block placement with skips, the four-issue cases, the self-naming element.
- The file gains `fc.assert(` properties, so `sim:deep` lists it (`realFiles()`); S26 adds the convergence property to it.
- Migration: none. Operations: none.
- Depends on: S1, S2, S10, S11; **PLAN-020 S12** (re-space integration, so re-spaces run, and its harness if the two files share one).
- **Tests:** `sim/test/bulk-real-server.int.test.ts` (as above).
- **Done when:** `pnpm test:int` is green on the file and the deadlock counter reads 0 across the property.
- **Covers:** AC-14, AC-8 (integration).
- **Docs:** SPEC-011 §4.8 (a note that the table was verified); "As built" with the run's seed.

### S13: Selection model, keys, gutter checkbox and the selection step of `Esc` · L
Pure model first, then its wiring on the list (SPEC-022 §3.1, §4.1, §7.3).
- `apps/web/src/features/issues/selection.ts`: `toggle`, `extendTo`, `rangeTo`, `selectAll`, `selectGroup`, `clear`, `retain`; state `{ids: ordered set, anchor: rowKey | null}`; `viewRows` is the view's `{rowKey, issueId}` sequence, ranges run over row keys and add **issue ids**, so an issue shown in several groups counts once (E44). Pure, no React.
- Bindings (in `shortcuts/registry.ts` with commands in `commands/catalog.ts`): `X`, `Shift+X`, `Shift+↓`/`Shift+↑` (and `Shift+J`/`Shift+K`), `Mod+A` and `Mod+Alt+A` (**`whileTyping: false`**, matched on `KeyA` for the Alt chord), the selection step of `ui:escape` (after overlays, editor popover and the text field; peek joins in S27), shift-click, the hover/checked gutter checkbox, `Mod`-click opening the issue in a new tab and leaving selection and focus alone (E31). Ranges skip group headers and collapsed rows; `Mod+A` does not skip collapsed groups (E18, and the collapsed header shows how many of its rows are selected). `X` on a group header does nothing; `Mod+Alt+A` on a header selects its group.
- `packages/ui`: `SelectionCheckbox` (`--bg-selected`, 1 px `--accent` ring, checked box; never colour alone), with a story and axe. `IssueList.tsx` (693 lines) and `list-model.ts` render the selected state, `aria-multiselectable="true"` on the `treegrid` and `aria-selected` on every issue row (SPEC-012 §7.4's deferred part); a duplicate row of the same issue carries the same `aria-selected`.
- Selection lives per route and tab in memory, survives re-sorts, a list/board switch (tested with a fake layout; the board's own render is S19) and the issue-page round trip (`focus-model.ts`'s `FocusMemory` gains the selection), clears on `Esc` and on leaving the route, and drops ids that leave the view (`retain`) with one polite announcement per batch ("3 issues left the selection", through `announcer.ts`). Rows the replica does not hold (server-paged lists) are selectable from their `IssueSummary`; `Mod+A` selects the loaded rows and the bar text is "N selected · more not loaded" (the bar is S17).
- Migration: none. Operations: none.
- Depends on: **PLAN-020 S14** (the list on view state: keyed rows (group path, issue id), sub-groups and columns).
- **Tests:** `web/test/selection.test.ts` (each function, anchors, headers, collapsed rows, `Mod+A` including collapsed groups), `web/test/selection.prop.test.ts` (**property:** for any sequence of selection actions and view changes — rows added, removed, re-sorted, groups collapsed, an issue in several groups — the selection is a subset of the view's ids, in view order, with no duplicates, a range over copies selects once, `retain` drops exactly the ids that left), `web/test/selection-keys.test.tsx` (keys, shift-click, checkbox, `Mod`-click, `whileTyping: false`, E19), `web/test/selection-route.test.tsx` (survives re-sort, a layout switch with a fake layout and the issue-page round trip; clears on `Esc` and on leaving; per tab), `web/test/selection-a11y.test.tsx` (`aria-multiselectable`, `aria-selected`, the announcements "ENG-42 selected", "12 issues selected", "Selection cleared", "3 issues left the selection"), `web/test/selection-scale.test.ts` (**gate part of AC-29:** `Mod+A` over 10,000 rows is linear and allocation-light; the timing budget is ⏸ held, `selection.perf.test.ts`), `web/test/m2-shortcut-map.test.ts` (the §3.10 keys that this slice owns: registered with commands, in `?`, conflict and reserved-key tests, no key bound twice, `Shift+F10` unbound), story `SelectionCheckbox.stories.tsx` (axe, light and dark).
- **Linear check, Q18 and D23 (SPEC-022 §3.1 item 6):** in Chrome, with the coordinator or the user, re-check whether `Esc` clears the selection after `Mod+A` in Linear's web app (on 2026-11-25 it did not; it may have been a focus artefact). Result and date go in "As built". A difference is a dated change to SPEC-022 that the user approves; **the slice keeps `Esc` clearing until then (D23).**
- Keys are registered with `BUILD_MILESTONE` still `M1`, so they are not live in the app until PLAN-023 S27 raises it; tests pass the milestone explicitly. A by-hand check sets it locally and does not commit it.
- **Done when:** the list selects, extends, clears and announces by keyboard and mouse, with the model property green.
- **Covers:** AC-1, AC-2, AC-3, AC-26 (list half), AC-27 (this slice's keys), AC-29 (gate part), AC-41 (selecting unheld rows); E1, E5 (client half), E18, E19, E31, E44.
- **Docs:** SPEC-012 §3.6, §3.11, §4.2, §7.4 and shortcuts.md §3.3, §3.9 notes (the reserved keys leave the list: `X`, `Shift+X`, `Mod+A`, `Mod+Alt+A`, `Esc` clear selection); design-system §4 selection note; glossary (Selection, Anchor); "As built".

### S14: Bulk dispatch: chunks, the outcome toast, blind rows and offline · L
- New `apps/web/src/features/issues/bulk-dispatch.ts`: a selection of N issues is split, **in view order**, into ⌈N/250⌉ operations dispatched in that order with consecutive seqs; **over 1,000 is refused before anything is sent** with "Select at most 1,000 issues to change them together." (E17). A function takes a patch per issue so that S15 (same fields) and S19 (each issue's own) share it. Every chunk is optimistic (paints at once; works offline for held issues).
- **Outcome aggregator** `bulk-outcome.ts` and toast (`apps/web/src/shell` toast host, `packages/ui` Toast): one toast and one undo-entry payload for all chunks, from each chunk's `skipped` (the queue's `onResult`, S6): "Updated 12 issues" with **Undo**; "Updated 9 of 12 issues. 3 weren't changed: ENG-4 was deleted, ENG-7 is archived, and 1 more." with **Undo** and **Show all** (a dialog listing each skipped issue with its reason); "None of the 3 issues were changed: …" with no undo entry (E29). A wholly refused chunk uses SPEC-012's rejection toast (E24: the toast says which part changed and the entry holds only the confirmed chunks); a `429` is resent by the queue after `Retry-After` and never shows as a refusal (E25 for the queue). "Updating 12 issues…" shows after 1 s while a blind change waits. With the ack before the response the toast still reports skips (E50). An evicted result gives "Updated. Some issues may not have changed." and one re-read of the page's server part (E52).
- **Rows the replica does not hold (D30):** the picker opens from metadata and `IssueSummary` rows; online, a bulk change over them is **sent blind** (no prediction for those rows; held rows are predicted), the page's server part is read **once** when the user's own change is confirmed, never an `issue.get` per issue; **offline, any action that includes an unheld issue is unavailable** ("Available when online") however many held issues are selected too, and a selection of only held issues queues as usual (E45, E56). A single change on one such row loads its team on demand first (SPEC-021 §5.4 item 10). Changes already sent before the drop finish and report.
- A bulk change in flight when the user leaves the route: the selection clears, the change continues and the toast shows wherever the user is (E26).
- Migration: none. Operations: none new.
- Depends on: S9, S11 (the operations), S6 (`skipped` on results and `onResult`), S13 (selection ids). **S14 owns `refreshServerPart` and the bulk availability helper** (the "Available when online" rule for unheld rows, D30). A page registers its `refreshServerPart` callback and the aggregator calls it once after the user's own change is confirmed. The archive page (PLAN-015) registers first; **PLAN-021 S22 connects a view's server part** to it. S14 depends on no PLAN-021 slice.
- **Tests:** `web/test/bulk-chunks.test.ts` and `bulk-chunks.prop.test.ts` (**property:** chunks cover each id exactly once and, joined in view order, give the selection; ≤ 250 each; > 1,000 refused), `web/test/bulk-outcome.test.ts` (the wordings, partial, none, wholly refused chunk, `429` not shown, offline report after reconnect, ack before response), `web/test/bulk-toast.test.tsx` (Undo and Show all, "Updating…" after 1 s), `web/test/bulk-unheld.test.ts` (**AC-41:** a fake store and fake dispatcher: unheld rows selectable; sent blind online with no prediction and one refresh; offline unavailable for any unheld issue with the hint; held-only selection queues; no `issue.get` per issue), `web/test/bulk-optimistic-scale.test.ts` (gate part of AC-29: 250 patches predicted on a 10,000-issue store without a quadratic step; the budget is ⏸ held).
- **Linear check, D16 (SPEC-022 §3.2 item 5):** in Chrome, with the coordinator or the user, check whether Linear's web app shows any toast after a bulk property change (not observed on 2026-11-25; "Updated N issues" with Undo is the user's decision). Result in "As built"; a difference is a dated spec change the user approves.
- **Done when:** a fake selection of 600 issues dispatches three chunks and reports one outcome, and the unheld rules hold.
- **Covers:** AC-6 (chunk half), AC-16, AC-29 (gate part), AC-41; E17, E24, E25, E26, E29, E45, E50, E52, E56.
- **Docs:** design-system §1 principle 5 and §5.1 Toast, command-menu §3.2 and §3.4 (already merged); "As built".

### S15: Bulk pickers and property commands on a selection · L
- The property keys (`S`, `P`, `A`, `I`, `L`, `Shift+E`, `Shift+D`, `Mod+Shift+D`), `Mod+K`'s property commands (`command-menu/sources/properties.ts`, defined in `features/issues/useIssueCommands.ts` and `commands.ts`) and the pickers (`features/issues/pickers/`, `issue-pickers.ts`, `picker-options.ts`) act on **the selection when there is one, else the focused row**: the `issues` target comes from the list selection (`command-menu/context.ts`: a `selection`-level target, chip "12 selected issues"; titles "Change status of 12 issues…").
- **From the keyboard** the picker opens in the command-menu shell with the chip "12 selected issues"; `Enter` or a number key dispatches `issue.bulkUpdate` through S14 with the same fields in every patch; focus returns to the focused row; a **mixed** value shows **no check**. From the mouse the anchored picker's trigger reads **"Mixed"**. Rules: status, one team = that team's statuses, several teams = statuses whose **name and category** exist in every team (sent by name; none shared shows "These issues are in teams with no status in common. Select issues of one team to change their status."; Triage and Duplicate excluded); assignee = "No assignee", **Me**, then the users assignable to **every** selected issue (a private team's issue only to its members; the server does not check, E4); labels = workspace labels plus a team's labels only for a one-team selection, tri-state, toggling applies all as **one `issue.bulkUpdate` per chunk on close** (INV-07 replacement for an exclusive group); estimate only for one shared scale ("These issues' teams use different estimate scales. Select issues of one team to set an estimate."); due date as SPEC-012; **Assign to me** (`I`) leaves an issue already assigned unchanged; **`Shift+R`** with more than one selected shows "Rename works on one issue at a time."
- `packages/ui`: the picker's "Mixed" trigger, the Menu's checkbox-item **mixed** state and the "N selected issues" chip, with stories.
- On a manually ordered board grouped by the changed property, each patch also carries a `position` (block to the top): that composition is S19; here no `position` is sent.
- Migration: none. Operations: none new.
- Depends on: S14, S13, S9; S3 not required.
- **Tests:** `web/test/bulk-keys.test.tsx` and `bulk-commands.test.ts` (**AC-4:** a fake dispatcher; with a selection each key, bar-less command and `Mod+K` property command dispatches `issue.bulkUpdate` with the right fields in every patch; without one it acts on the focused row as in M1; `Shift+R` refuses), `web/test/bulk-pickers.test.ts` and `bulk-picker-options.test.ts` (**AC-5:** the cross-team status rule and its hint, assignees assignable to all, labels tri-state and one update on close, the estimate scale rule, "Mixed", no check on mixed), `web/test/command-target.test.ts` (the `issues` target and chip), stories `PropertyPicker.stories.tsx` (axe).
- **Done when:** the whole M1 property key map works on a selection in both frames.
- **Covers:** AC-4, AC-5; E3 (client wording via `status-gone`), E4 (client half).
- **Docs:** SPEC-012 §3.8 note and command-menu §3.5 (already merged); "As built".

### S16: Bulk delete and restore flows · M
- `Mod+Backspace` stays `issue.delete` → command `issue:delete` and `#` stays `issue.restore` → `issue:restore` (`shortcuts/registry.ts`); the **command routes by target kind**: `issue` runs the single operation as in M1, `issues` runs the bulk one. No second binding. `Mod+K`'s titles read **Delete 12 issues…** and **Restore 12 issues**.
- `features/issues/delete-flow.ts`, `DeleteIssueDialog.tsx` and `IssueDeleteHost.tsx`: the dialog reads `Delete 12 issues?` with SPEC-012 §3.11's body, **Cancel** and **Delete**, and sends `issue.bulkDelete` (through S14's chunking) only on **Delete**; held issues leave the list optimistically. After any delete the toast reads "Deleted ENG-42" ("Deleted 12 issues") with "You can restore deleted issues from the archive" and a **View recently deleted** action to the team's archive Deleted tab, and **no Undo button** (D7). On the archive page (PLAN-015's `features/archive`) **Restore** (`#`) on a selection sends `issue.bulkRestore`; an archived-and-deleted mix restores both; no dialog.
- This slice does **not** remove the M1 last-delete slot or `Mod+Z`'s old binding: S22 does, so `Mod+Z` keeps working between the two merges.
- Migration: none. Operations: none new.
- Depends on: S11, S14, S13.
- **Tests:** `web/test/bulk-delete-dialog.test.tsx` (the dialog, confirm and cancel), `web/test/bulk-delete-routing.test.ts` (routing by target kind; one binding each; titles), `web/test/bulk-restore.test.tsx` (archive page, mixed), `web/test/delete-toast.test.ts` (wording, no Undo button, View recently deleted), `web/test/delete-issue-dialog.test.tsx` (extended).
- **Linear check (not asked, noted):** the bulk delete toast wording "Deleted 12 issues" was not observed (SPEC-022 §3.2 item 6). Check it at the same time as D16 and record it.
- **Done when:** a selection is deleted with one dialog and restored from the archive page with one key.
- **Covers:** AC-15; part of AC-22 (the delete toast).
- **Docs:** SPEC-015 §3.1 item 4 and SPEC-012 §3.11 notes (merged); "As built".

### S17: The bulk action bar · M
- `packages/ui`: `BulkActionBar` (`toolbar`, labelled "Bulk actions for 12 issues", bottom centre, `--bg-elevated`, `--radius-lg`, `--shadow-e2`, no backdrop; at < 768 px it collapses to "12 selected", **Edit** (the context menu) and clear), with a story and axe in both themes. `apps/web/src/features/issues/BulkBar.tsx` fills it: "12 selected" (or "50 selected · more not loaded") with the clear button (`Esc`), then **Status**, **Priority**, **Assignee**, **Labels**, **Estimate** (when §3.2 allows), **Due date**, **Delete**, **More** (opens the selection's context menu, S29), each opening S15's picker anchored to it with its key hint. On the archive page the bar holds **Restore** and **Delete** for archived issues only.
- It follows the list in `Tab` order (`Tab` from the focused row reaches it, `Shift+Tab` returns) and has no key of its own.
- Migration: none. Operations: none.
- Depends on: S15, S16, S13.
- **Tests:** `web/test/bulk-bar.test.tsx` (shown only with a selection; the actions and hints; archive variant; `Tab` order; collapse below 768 px; the count wording), `web/test/selection-a11y.test.tsx` (toolbar name), story `BulkActionBar.stories.tsx` (axe).
- **Done when:** every action of §3.3 works from the bar.
- **Covers:** AC-17, AC-26 (bar name).
- **Docs:** design-system §5 component inventory (`BulkActionBar`, `SelectionCheckbox`); glossary (Bulk action bar); "As built".

### S18: Copy actions on a selection · S
- `features/issues/copy-actions.ts` (95 lines) builds, on a selection, in view order, one issue per line (the Markdown ones separated by a blank line): **Copy IDs** (`Mod+.`), **Copy URLs**, **Copy titles**, **Copy titles as links**, **Copy issues as Markdown**, **Copy everything as Markdown** (includes the description loaded like the issue page loads it; an issue never hydrated and not fetchable offline is left out, and the toast says how many) and **Copy git branch name**; each of SPEC-012 §3.7's copy keys acts on the selection too. Strings are built on the client from the replica; no network, no "Copy as prompt".
- Migration: none. Operations: none.
- Depends on: S13.
- **Tests:** `web/test/copy-selection.test.ts` (the seven builders, their order, view order, left-out count), `web/test/issue-copy.test.ts` and `issue-copy.prop.test.ts` (still green).
- **Done when:** each copy builder returns the single-issue string for every selected issue.
- **Covers:** AC-30.
- **Docs:** SPEC-012 §3.7 and command-menu §3.3 (merged); "As built".

### S19: Moving a selection: drag, `Alt` keys and block placement across chunks · L
- **Board selection:** the board's columns are `listbox`es with `aria-multiselectable="true"` and cards `option`s with `aria-selected` (SPEC-020 §7.4); the same keys, checkbox and `Shift+X` as the list (S13's model, rows keyed by (group path, issue id)).
- **Drag a selected card** drags the whole selection, in list and board alike; dragging an unselected card moves that card only and leaves the selection. The drop is **one `issue.bulkUpdate` per chunk** with **each issue's `dropPatch` with its own source group**: Label and label-group grouping removes each issue's own source label and adds the target (No label removes all, No group removes that group's), Status type gives each issue the first status of that category in **its own team**, named status groups each issue its own team's status of that name, swimlanes put the lane's value in every patch. **One undo entry** (S22).
- **Manual order:** the selection lands as a **block** at the drop line in relative order: `up` and `down` anchors are the nearest rows whose issue id is **not selected** (PLAN-020's `positionFor`); within a chunk the patches chain `{after: previous, before: down}`; **across chunks no patch names an issue of an earlier chunk** (`blockPositions`: with a `down`, later chunks start `{before: down}`; with none, chunks go in **reverse** order and each starts `{after: up}`, or `{after: S1}` in an empty column), so a skipped issue or rejected chunk never moves the rest (AC-33 of SPEC-020).
- **Keyboard:** `Alt+←`/`Alt+→` and a change of the grouped property by key, picker, bar or command on a manually ordered board move the selection as a **block to the top** of the new column (first patch `position: {before: down}`, then `{after: previous, before: down}`; a later chunk `{before: down}` alone; an empty column is case (c)); no `position` without manual order or in a list; none on a Label grouping label change. `Alt+↑`/`↓` and `Alt+Shift+↑`/`↓`, Move up/down/top/bottom in `Mod+K` and the menus are **unavailable** with several selected, hint "Move one issue at a time." (E48).
- **Refused issues (D28):** the client checks each patch with `dropPatch` first; refused issues are left out and keep their place, the toast names them ("Moved 10 of 12 issues. 2 weren't moved: DES has no Started status."); all refused sends nothing and the drop snaps back (E38, E39).
- Migration: none. Operations: none new.
- Depends on: S10, S14, S13, S15; **PLAN-020 S20** (drag and drop) and **S21** (keyboard moves and the automatic top move), which carry the board (S18) and the helpers S3 (`positionFor`, `blockPositions`) and S4 (`dropPatch`).
- **Tests:** `web/test/selection-move.test.ts` (**AC-36:** the per-issue patches for each grouping; block placement; keyboard block moves; the unavailable keys and hint; refused issues; **anchors:** a selected row or another copy of a selected issue next to the line is never an anchor, the first card of the new column being selected is skipped, an empty column gives the first issue no `position`; **chunks:** a 600-issue block gives the same final order with all chunks applied, chunk 1 rejected, the last issue of chunk 1 skipped, or all of chunk 2 skipped, and no patch names an issue of an earlier chunk), `web/test/selection-drag.test.tsx` (drag controller with a fake dispatcher: selected vs unselected card), `web/test/bulk-chunks.test.ts` (extended: the reverse dispatch order of a block move with no `down` anchor), `web/test/selection-route.test.tsx` (extended: a real list/board switch keeps the selection), `web/test/selection-a11y.test.tsx` (extended: the board `option`s).
- **Linear check, Q19 and D28:** in Chrome, with the coordinator or the user, drag a multi-selection where some issues cannot take the target (a team with no Started status) in Linear's web app and note whether the rest move or the whole drop is refused (not observed). A difference is a dated spec change the user approves; until then the plan follows D28.
- **Done when:** the 600-issue cases hold and a mixed-team drag moves what it can.
- **Covers:** AC-36, AC-6 (block-move order); E38, E39, E48; SPEC-020 AC-33 as the consumer.
- **Docs:** SPEC-020 §3.6 item 6 "built" note; "As built".

### S20: The `inverse` hook, `UNDOABLE_OPERATIONS` and field inverses · L
- `packages/operations/src/define.ts`: `inverse(input, read) → OperationCall[] | null` (was one `InverseCall`; `read` is a read-only view of the pre-dispatch store: `read.get(model, id)` and, for order, `read.neighbour(issueId, 'prev' | 'next', skip)`). Pure, called once per **action** with the **whole** action's input (all chunks); an inverse that creates a row leaves its new id as a placeholder. `UNDOABLE_OPERATIONS` (`lint.ts`) is exactly `issue.update`, `issue.bulkUpdate`, `issue.delete`, `issue.bulkDelete`, `issue.restore`, `issue.bulkRestore`, `attachment.delete`; **a lint rule requires `inverse` on each listed mutation and on no other** (SPEC-003 §11 rule 9, "pinned like `OPAQUE_ID_OPERATIONS`").
- Inverses (§4.3): `issue.update` → `issue.update` setting every changed field back (labels: `removeLabels` for those it added that were not there, `addLabels` for those it removed or the exclusive-group rule replaced, INV-07; status side effects recomputed by the server, E14); `issue.bulkUpdate` → one patch per issue with its own pre-values (no `position` yet, S21), split into chunks of 250; `issue.delete`/`issue.bulkDelete` → `issue.restore`/`issue.bulkRestore`; `issue.restore`/`issue.bulkRestore` → delete of the issues that were **deleted** before (restore of an **archived** issue has no inverse: not undoable, E15). `attachment.delete`'s inverse is S24.
- sync-client: a `readView()` on the store (`packages/sync-client/src/store.ts`) gives `read` as base plus earlier pending mutations; the neighbour query is S21.
- **Who calls `inverse`, and when.** SPEC-022 §4.3 says the hook "is called once per action with the **whole** action's input (all chunks)" and that `read` is the store "as it was **before** the dispatch"; it does not name the caller. **Plan choice:** the undo stack (S22) calls `def.inverse(wholeInput, store.readView())` once, before the first chunk is dispatched, because `dispatch` sees one mutation at a time. S22 has a test that pins it.
- Migration: none. Operations: none new (`inverse` added to existing definitions).
- Depends on: S9, S11.
- **Tests:** `ops/issue-inverse.test.ts` (each inverse, E14 and E16 cases, archived restore returns `null`), `ops/issue-inverse.prop.test.ts` (**AC-20, field part, property:** for any issue state and any `issue.update` or `issue.bulkUpdate` input, applying its optimistic then its inverse's optimistic gives back status, priority, assignee, estimate, due date and title, and the same label **set**; delete then its inverse restores; restore of a deleted issue then its inverse deletes), `ops/inverse-lint.test.ts` (**AC-38, lint part:** exactly the seven listed declare `inverse`; any other mutation that does fails; the three SPEC-021 and SPEC-023 families are absent), `sync-client/test/read-view.test.ts` (base plus pending).
- **Done when:** the lint passes with exactly the seven and the field property is green.
- **Covers:** AC-20 (fields), AC-38 (lint), AC-23 (reader contract, completed in S25); E14, E15 (inverse side), E16.
- **Docs:** SPEC-003 §3.1, §2 and §11 notes (merged; "not built yet" removed); ADR-0030 check; "As built".

### S21: Position inverses and the neighbour reader · M
- **No lookup and no index are built here.** PLAN-020 S10 builds the ordered `(sortOrder, id)` index (`sync-client/src/indexes.ts`, `overlay.ts`) and the lookup `OptimisticStore.neighbour(model, id, 'prev' | 'next', skip)` (the nearest held row before or after, skipping a set of ids), with its own 10,000-issue tests and deep-tier measurement. **This slice (S21), not S20, adds only the thin wrapper:** `readView().neighbour(issueId, direction, skip)` delegates to that call with `model = 'Issue'`. S20's `readView()` has `get` only until then. The lookup reads base plus overlay at the time of the call, which is the pre-dispatch state `inverse` needs because the stack calls it before the first chunk (S22). Two points PLAN-020 S10 leaves open and S21 must read before relying on them: **what `neighbour` returns** (a row or an id; `preOrderRuns` needs the row's `sortOrder` and id), and that a `skip` set of moved ids is honoured. If either is missing, the slice stops and reports exactly what is missing to the coordinator; it does not add a second lookup.
- `issue.update` and `issue.bulkUpdate` inverses gain `position`: built with PLAN-020's `preOrderRuns` and `positionInverses`, over the **whole action**, **sorted in ascending pre-dispatch `(sortOrder, id)`** and split into chunks of 250 **in that order**; the first patch of a later chunk is `{before: <next unmoved element>}` alone when it has one (SPEC-020 §4.3 item 11). An unheld issue's order part is left out and named in the toast as "couldn't be undone".
- Migration: none. Operations: none.
- Depends on: S20, S10; **PLAN-020 S3** (`preOrderRuns`, `positionInverses`, `placedNeighbours`; `move-undo.ts`) **and S10** (the ordered neighbour lookup `OptimisticStore.neighbour`, its index and the `position` prediction).
- **Tests:** `sync-client/test/read-view.test.ts` (extended: `readView().neighbour` delegates to the store's lookup, with `skip` and with a pending move in the overlay; it does not retest the index, which is PLAN-020 S10's), `ops/issue-inverse.test.ts` (extended: SPEC-020 AC-27's traces — a block moved to the end, moved down one place, a view order that differs from the global order, an action split into three chunks), `ops/issue-inverse.prop.test.ts` (extended: **the same relative order**, each moved issue's predecessor and successor among the held issues).
- **Done when:** the AC-27 traces of SPEC-020 pass through the operation inverse.
- **Covers:** AC-20 (order part).
- **Docs:** SPEC-020 §4.3 item 11 "built" note; "As built".

### S22: The undo stack, `Mod+Z` and `Mod+Shift+Z` · L
- New `apps/web/src/features/undo/`: `UndoEntry` (§4.3: `id`, `label`, `page` = route path without query, `forward`, `inverse`, `expect`, `runs`, `queued`, `state`), the per-tab in-memory stack of **100**, cleared on reload, sign-out, store replacement and `resync`; entry building from `inverse` (the stack calls `def.inverse(wholeInput, store.readView())` **before** the first chunk is dispatched, then dispatches the chunks); undo dispatches the inverse as new mutations (optimistic, queue offline, server-checked); redo re-sends the forward for the issues the undo restored and recomputes the inverse; a **new undoable action clears the redo side**; a **rejected forward removes its entry**; undo while the forward is pending queues after it (E10, E11); a barrier entry (no pre-state) is still on the stack, shows "Can't undo: status of ENG-87 (it wasn't loaded here)." and is popped; restore of an archived issue "Can't undo: restore of ENG-42 (Surface archives issues automatically only)." (E15). **Redo of a delete deletes again without the dialog** (D10). Operations outside `UNDOABLE_OPERATIONS` never create an entry and never clear the redo side (E42).
- **Bindings:** `Mod+Z`/`Mod+Shift+Z` (global, **`whileTyping: false`**, not over an overlay, E28) and commands "Undo" and "Redo" in `Mod+K` titled with the entry ("Undo set priority of ENG-42 to High"), unavailable when empty. **M1's `issue.restoreLastDeleted` binding, `issue:restore-last-deleted` command and the last-delete slot (`delete-flow.ts` `lastDelete`/`restoreLastDeleted`, `IssueDeleteHost.tsx`) are removed**; a delete is an ordinary entry, `Mod+Z` after one restores it. `web/test/last-delete.test.ts` is replaced.
- **Feedback:** "Undo set status of ENG-42 to Todo." and "Redo set priority of 12 issues to High." toasts and a polite announcement; a single property change shows no toast (D7); refused or skipped parts counted in the same toast. **Undo from another page** (D12, D26): the dialog "Undo set status of ENG-42 to Todo?" with "This operation was performed on a different page than you are currently on. Open that page and undo the operation?", **Cancel** and **Undo** (Undo navigates then undoes; a changed query on the same path never asks, E43; redo asks the same way; a missing page still undoes).
- Migration: none. Operations: none.
- Depends on: S20, S14 (entries come from bulk dispatch), S16 (the delete flow it replaces).
- **Tests:** `web/test/undo-inverse-once.test.ts` (the stack calls `inverse` once per action with the whole input and a store snapshot taken before chunk 1, for a three-chunk action), `web/test/undo-stack.test.ts` (stack, 100 limit, clears, undo and redo dispatch, rejected forward, pending forward, barrier, E10, E11, E28), `web/test/undo-keys.test.tsx` (bindings, `whileTyping`, overlays, commands and titles), `web/test/undo-toasts.test.ts` (**AC-22:** wording, a single change and a plain delete add no Undo toast, counts of skipped, refused and changed-since parts, barrier), `web/test/undo-page-dialog.test.tsx` (path vs query, redo, a missing page; E30, E43), `web/test/undo-redo-delete.test.ts` (**AC-45:** redo of a delete without the dialog; the dialog only for a first bulk delete), `web/test/undo-offstack.test.ts` (**AC-38, stack part:** `view.*`, `viewPreference.*`, `favorite.*`, `user.updatePreferences`, `recent.*` never enter and never clear redo; `Mod+Z` passes over them; E42), `web/test/last-delete.test.ts` (replaced), `web/test/m2-shortcut-map.test.ts` (extended: `Mod+Z`, `Mod+Shift+Z`, no `Mod+Y`).
- **Linear check (not asked, noted):** the redo case of the "different page" dialog was not observed (SPEC-022 §3.6 item 8, follows the undo case). Check it with the user when convenient.
- **Done when:** a delete, a property change and a bulk edit undo and redo from the keyboard and `Mod+K`.
- **Covers:** AC-19, AC-22, AC-27 (`Mod+Z`), AC-38 (stack), AC-45; E10, E11, E15, E25 (queue resends), E28, E30, E42, E43.
- **Docs:** SPEC-012 §3.6, §4.2 and shortcuts.md §3.1, §3.10 notes (merged); PRD FR-NAV-06; glossary (Undo entry); "As built".

### S23: "Changed since", the toast's Undo on an older entry, and revising inverses · L
The safety rules of the stack (SPEC-022 §3.6 items 4 and 9, §4.3, §4.4).
- **Changed since:** before dispatching, undo compares each field the entry set with the value the store now shows; a field someone changed is left alone for that issue and the toast says "Undo set priority of 9 of 12 issues. 3 were changed since, so they were left as they are." (E6, E13). The **manual order** is compared by places, never by key: the entry records, once the forward is confirmed and again after later deltas, each moved issue's `placed` neighbours (PLAN-020's `placedNeighbours`, global neighbours outside the moved set); the order part counts as changed only when the issue is no longer strictly between them or one has moved across it. Other issues arriving between them, a team loaded later, a server key replacing the prediction and a re-space change nothing (E47). The predicted key is never compared.
- **A toast's Undo on an older entry** undoes only that entry with its changed-since check, **removes it from the stack**, leaves newer entries and the redo side alone; on the newest it does what `Mod+Z` does (E41).
- **Narrowing and revising:** when the forward is rejected or partly skipped after its inverse was queued, the stack learns through `onResult` (S6), recomputes the inverse for what really applied (skipped issues' patches dropped; the order part recomputed from `runs` with PLAN-020's `positionInverses`, never by deleting patches) and calls `revise(localKey, input | null)` (S8) for each unsent inverse call; a call that was ever sent applies and last-writer-wins settles it (E12). A refused inverse (E7 status deleted, E8 archived or deleted, E9 purged) is reported; the entry counts as undone for the parts that applied.
- **Rows the replica does not hold (§4.4):** `expect` for a blind-edited issue holds **only values read after the forward was confirmed** (the page's one refresh supplies them); with none, undo sends the inverse **without comparing**; a stale `IssueSummary` read before confirmation is never compared; an unheld issue has no order part.
- Migration: none. Operations: none.
- Depends on: S22, S21, S8, S6; **PLAN-020 S3** (`placedNeighbours`, `positionInverses`, `preOrderRuns`).
- **Tests:** `web/test/undo-stack.prop.test.ts` (**AC-21, property** over a fake store and a fake queue: any sequence of do, undo, redo, toast-undo of an older entry, confirm, reject, skip and remote change; undo never overwrites a field whose stored value differs from what the entry set; a rejected forward leaves no entry; a forward rejected or skipped after its inverse was queued leaves no unsent inverse call for the rejected part; undo-all then redo-all with no remote change returns to the same state), `web/test/undo-changed-since.test.ts` (E6, E13, the partial toast), `web/test/undo-order.test.ts` and `undo-order.prop.test.ts` (**AC-43:** a drop between A and B with other columns' rows between them globally, and a block moved to the top, are not changed since when nothing else happened; a move is changed since when the issue or a recorded neighbour is moved across it; an inserted issue, a team loaded later, a server key and a re-space do not count), `web/test/undo-toast-older.test.ts` (**AC-37**), `web/test/undo-unheld.test.ts` (**AC-44**), `web/test/undo-refusals.test.ts` (E7, E8, E9), `web/test/undo-revise.test.ts` (E12 against a fake queue).
- **Done when:** the stack property holds and the AC-43 cases pass.
- **Covers:** AC-21, AC-37, AC-43, AC-44; E6, E7, E8, E9, E12, E13, E41, E47.
- **Docs:** ADR-0030 check; "As built".

### S24: Attachment removal joins the stack · S
- `attachment.delete` declares `inverse`: SPEC-014 §3.5's re-create (`attachment.createFile` on the detached file within 24 h, or `attachment.createLink`) with a **new client id supplied when the undo runs** (the removed attachment's id is gone); the entry records that id and **redo deletes that id**, not the original (E46, D18). The toast's **Undo** button of `features/attachments/actions.ts` (`UNDO_LABEL`) stays and now goes through the stack (older-entry rule of S23 applies).
- Migration: none. Operations: none new.
- Depends on: S22, S20.
- **Tests:** `web/test/undo-attachment.test.ts` (**AC-40:** a fake dispatcher; undo re-creates with a fresh UUIDv7; redo deletes it; the toast button), `web/test/attachments-commands.test.ts` and `attachments-section.test.tsx` (still green), `ops/attachment.test.ts` (the inverse).
- **Done when:** remove, undo, redo, undo works with new ids each time.
- **Covers:** AC-40; E46.
- **Docs:** SPEC-014 §3.5 note (merged); "As built".

### S25: Pre-state for rows the replica does not hold · S
- `read` falls back to the row a list displays (`IssueSummary` from `issue.list`, `issue.search`, `issue.get`, SPEC-015's archive queries, a view's server part, a profile list): a small registry `registerSummaryRows(source)` in `features/undo/` that lists call; `IssueSummary` carries `sortOrder`, `canceledAt`, `creator`, `startedAt`, `teamId`. The archive pages (PLAN-015) register here; other lists register when they land. With neither the store nor a summary, the inverse is `null` and the entry is a **barrier**. **No server read is made to build an inverse.** A `position` inverse for an issue the store does not hold leaves its order part out.
- Migration: none. Operations: none.
- Depends on: S20, S21; **PLAN-021 S3** (`IssueSummary`'s new fields) **and S12** (the view source and its server part). S25 **owns the displayed-row registry** and registers the view's server part itself. It does not depend on PLAN-023: **PLAN-023 S19 and S23** register their own rows (Search results, profile lists) and depend on S25. Until then only the archive pages register.
- **Tests:** `web/test/undo-reader.test.ts` (**AC-23:** from a summary, `sortOrder` and `canceledAt` included; neither gives a barrier; no server call is made), `web/test/archive-source.test.ts` (extended: registers its rows).
- **Done when:** the archive tabs' restore and delete are undoable and an unknown row is a barrier.
- **Covers:** AC-23.
- **Docs:** SPEC-021 §6 and SPEC-023 coordination notes (merged); "As built".

### S26: Sync property suite: bulk operations, undo and redo · L
The sync property suite is not held. **SPEC-022 D31 (the user, 2026-11-30):** issue convergence and "no mutation is applied twice" run on the **real server and Postgres**; client queue behaviour has property tests against a **fake server**. The sync-sim fake hub is not extended to issues (SPEC-020 D22).
- `sim/test/bulk-real-server.int.test.ts` (real server, Postgres, network faults; not held): the generator (`tests/sync-sim/src/steps.ts`, `world.ts`) gains steps for random clients mixing `issue.update` with `position`, `issue.bulkUpdate` (per-issue patches, block moves), `issue.bulkDelete`, `issue.bulkRestore`, undos and redos, with the key limit injected at 12 so runs reach re-spacing (SPEC-020 AC-13). Property: every client equals a fresh bootstrap once quiescent (sync-protocol §10.1), no mutation is applied twice (§10.2).
- `sim/test/bulk-undo.prop.test.ts` (a **fake server**): property tests of the queue behaviour that the real-server file cannot steer: revising unsent edits (`revise`, withdrawals, S8) and skipped issues (results with `skipped`, ack first, reload, S6), checked for exactly-once and consecutive seqs.
- Migration: none. Operations: none.
- Depends on: S12, S22, S23, S8, S10, S11; **PLAN-020 S12** (re-space integration and the order generator with the injected key limit).
- **Tests:** the two files above; `pnpm sim:deep` lists the real-server file through `realFiles()`.
- **Done when:** the suite is green at the gate share and at `test:int` counts; the seed is printed.
- **Covers:** AC-9; E11, E12 (convergence).
- **Docs:** sync-protocol §10 test obligation 9 (merged); "As built" with the `sim:deep` run if it was made.

### S27: Peek and the rest of the `Esc` chain · L
- `packages/ui`: `PeekPopover` (floating, **416 px**, top right of the content card inset by `--shell-inset`, `--bg-elevated`, `--radius-lg`, `--shadow-e2`, no backdrop, `role="complementary"`, named "Peek: ENG-42 Fix login redirect", takes no focus, non-modal) with a story and axe. `apps/web/src/features/issues/peek.ts` (controller) and `PeekHost.tsx`: **`Space`** on the row or card under the pointer, else the focused one; when the pointer is over a row other than the focused one `Space` **first moves focus to that row**; `Space` again, `Esc` or the close button closes it; **holding** `Space` (keyup after more than 300 ms with no other key between) shows it only while held, another key during the hold makes it a toggle (E21); `J`/`K` move focus and peek follows; `Enter` opens the issue page; no `Space` effect in a text field, a button or a picker (E20); below 768 px `Space` opens the issue page; peek never changes the URL and closes when the route changes; with a selection it still follows focus.
- **Content:** title, meta line "ENG-42 · Todo · 3d", priority, assignee, description excerpt (rendered, clamped, read-only pills). Loaded like the issue page (`issue-loader.ts`, content prefetch): skeleton after 150 ms, "Available when online" offline when never hydrated, **`issue.get`** for a row the replica does not hold, SPEC-012 §3.4 item 8's read-only state with its badge for an archived or deleted issue (E27: a deleted peeked issue switches to it). The property keys act on the focused (peeked) issue and the card shows the change at once; it never edits.
- **The `Esc` chain** (`ui:escape`): overlays → editor popover → text field → **peek** → **selection** (S13) → the page's own steps (the issue page's return; on the Search page, `Esc` on a result focuses the query field, with SPEC-023 §3.2 item 12's scope binding running before the chain: a non-empty query is cleared first, an empty field does nothing more and the page never goes back on `Esc`; E49). Each press does one step.
- Migration: none. Operations: none.
- Depends on: S13; **PLAN-020 S18** (the board page, so peek works on cards) and **PLAN-021 S12** (a view's server rows, loaded with `issue.get`). It does not depend on PLAN-023: **PLAN-023 S19** connects peek and the `Esc` chain to the Search page; the chain's Search step is tested here with a fake page step.
- **Tests:** `web/test/peek-controller.test.ts` (fake timers: toggle, hold at 300 ms, another key during the hold, hover moves focus, `J`/`K`, text field and button, below 768 px; E20, E21, E40), `web/test/peek-content.test.ts` (skeleton after 150 ms, offline, `issue.get` for an unheld row, archived and deleted, E27), `web/test/peek-keys.test.tsx` (**AC-25:** property keys change the focused issue and show in the card), `web/test/esc-chain.test.ts` (**AC-42:** with fake page steps, including the Search page cases: query focus with and without text; a result focused with peek then selection; E49), story `PeekPopover.stories.tsx` (axe, 416 px, top right), `web/test/selection-a11y.test.tsx` (peek region name), `web/test/m2-shortcut-map.test.ts` (extended: `Space`).
- **Done when:** peek opens in < 100 ms from a hydrated cache by hand-check (the budget is read in S34) and the chain does one step per press.
- **Covers:** AC-24, AC-25, AC-42, AC-26 (peek name), AC-27 (`Space`, `Esc`); E20, E21, E27, E40, E49.
- **Docs:** shortcuts.md §3.3 (`Space`), design-system §3 Peek and §5 (`PeekPopover`) notes; "As built".

### S28: The context-target registry and the context-menu rendering · L
The one mechanism every menu of §3.11 uses; no item types yet beyond what exists.
- `apps/web/src/command-menu/context-targets.ts`: the **context target registry** (one entry per item type: how to turn the element under the pointer into a target (an id) and which command context it maps to); the right-click handler walks up from the event target to the nearest registered element. `ContextMenuHost.tsx` renders a **command source as a menu**: the commands of the target's context, after `ui.available` and the permission pre-check, **without the Navigation source and without any `global` command**; order = §3.11's table order, commands the table does not name after the named ones in their command-menu group order, **destructive ones last after a separator**; every item shows its key hint; the header names the target. Built on `packages/ui`'s `ContextMenu`/`Menu` (Radix).
- **Rules (§3.11):** one target, one menu; right-click moves the roving focus to the item (the menu returns it on close); **no commands, no menu**: with no available command, on a sidebar page link ("Other sidebar items") or on any editable element, Surface opens nothing and does **not** call `preventDefault`, so the browser's menu opens (E34, E35); the Menu key and `Shift+F10` (the browser's `contextmenu` event, **not a Surface binding**) open the focused item's menu; `Esc` closes it and returns focus; an offline menu opens and its commands queue; a target that leaves the replica closes the open menu (E32), and a command naming it returns `NOT_FOUND` identical to an unknown id; the menu never lists a name or count the user could not see; below 768 px a long press, and every item keeps its visible ⋯ button or **Edit** control (NFR-20); item types that arrive after M2 have no menu until their spec adds a row (E37).
- The registry test fails when a menu item has no command id (the menu has no item of its own).
- Migration: none. Operations: none.
- Depends on: S3.
- **Tests:** `web/test/context-target.test.tsx` (**AC-32:** synthetic `contextmenu` events: no commands and sidebar page links and editable elements do not call `preventDefault`; the Menu key and `Shift+F10` open the focused item's menu; `Esc` returns focus), `web/test/context-menu-table.test.ts` (**the per-target table harness that drives AC-31 and AC-33**; this slice adds the first rows, later slices add theirs), `web/test/context-menu-commands.test.ts` (**AC-35:** no menu item without a command id; E37), `web/test/context-menu-leak.test.tsx` (**AC-34, unit part:** a replica delta that removes a target closes its menu and removes its element), `server/test/context-menu-leak.int.test.ts` (**not held, leak:** a command naming an invisible private-team item returns `NOT_FOUND` identical to an unknown id; the first rows are team, issue and comment; S33 adds view and favorite).
- **Done when:** a fake item type with a fake context shows a menu built from its commands and the five rules hold.
- **Covers:** AC-31 (harness), AC-32, AC-33 (harness), AC-34, AC-35 (menu half); E32, E34, E35, E37.
- **Docs:** command-menu §2 and §3.3 and design-system §5 Menu / ContextMenu (merged); SPEC-005 §4 and §5 notes; glossary (Command context); "As built".

### S29: The issue and selection context menu · L
- `apps/web/src/features/issues/IssueContextMenu.tsx` replaces today's row menu in `IssueList.tsx` (the `picker(...)` list). **Right-click on a selected row targets the whole selection; on an unselected row that row only, and the selection stays** (E22, D8); header "ENG-42" or "12 issues". Order (§3.5 item 3): Status › · Priority › · Assignee › · **Due date** › · **Labels** › · Estimate › (when used) · Assign to me (`I`) · Remove due date (`Mod+Shift+D`, when one is set) · Rename… (`Shift+R`, one issue) · Add to favorites or Remove favorite (`Alt+F`, one issue) · Copy › · separator · Delete…. **Today's code puts Labels and Estimate before Due date; this slice fixes the order.** Copy › also holds "Copy pre-filled create issue URL" (one issue); on a selection it lists S18's seven items. Submenus list the picker's options with quick-key hints (S15's rules), Labels is a checkbox submenu applied on close, Due date opens the date picker anchored to the row. Archived or deleted issue: Copy › · Restore (`#`) · Delete (archived only) · Permanently delete… (Admin, deleted only). A mixed archive selection offers what applies to every target (E23). The bar's **More** and the card's menu use it. The menu is built from the same command sources, so a command is in it exactly when `Mod+K` lists it for that target (AC-18).
- **Items that appear on their own:** "Add to favorites"/"Remove favorite" once **PLAN-021 S19** lands, and "Copy pre-filled create issue URL" once **PLAN-023 S26** lands. This slice depends on neither: the menu is built from the sources and needs no change; its table test uses fakes for both.
- Migration: none. Operations: none.
- Depends on: S28, S15, S16, S17, S18 (PLAN-022 slices only).
- **Tests:** `web/test/issue-context-menu.test.ts` (**AC-18:** per target — one live issue, one archived, one deleted, a live selection, a mixed archive selection — the menu's commands equal `Mod+K`'s outside Navigation and `global`, in §3.5's order with the extras and key hints; right-click on a selected row vs an unselected one; the context-menu key), `web/test/context-menu-table.test.ts` (rows for `issue` and `issues` per role; E22, E23), story `IssueContextMenu.stories.tsx` (axe), `web/test/issue-list-keys.test.tsx` (still green).
- **Done when:** the order bug is gone and the menu equals `Mod+K` for every target in the table.
- **Covers:** AC-18, AC-31 and AC-33 (issue rows); E22, E23.
- **Docs:** SPEC-012 §3.3 item 5, §3.11 item 2 and D8 notes (merged); "As built".

### S30: Menus on group headers, board columns, swimlanes and hidden columns · M
- Commands of the new `group` context (the "Gaps" list): **Create issue in this group** (the header's `+`), **Select all in group** (`Mod+Alt+A`, S13's `selectGroup`), **Collapse group / Expand group** (`T`), **Collapse all groups / Expand all groups** (`Alt+T`), **Hide column** and **Show column**. They are web-app commands registered for `group` (like SPEC-012's property commands) so `Mod+K` lists them too. Register the context targets: a list group or sub-group header, a **board column** header (the same items as the column's ⋯ menu, plus Hide column), a **swimlane** header (a lane collapses with `T`), an entry in **Hidden columns** (Show column).
- Migration: none. Operations: none.
- Depends on: S28, S3, S13; **PLAN-020 S18** (the board page: columns, Hidden columns, the hide-a-column action, `T` collapse) and **S22** (display and move commands, for the collapse keys' commands). **Who defines each `group` command (checked against PLAN-020, 021 and 023): this slice defines all six** (Create issue in this group, Select all in group, Collapse/Expand group, Collapse/Expand all groups, Hide column, Show column). PLAN-020 S22 defines display and move commands in the `list` context and none of these six; PLAN-020 S18 supplies the hide-column action they call; PLAN-021 and PLAN-023 define none.
- **Tests:** `web/test/group-commands.test.ts` (each command, availability, key hints), `web/test/context-menu-table.test.ts` (rows for list group, column, swimlane, hidden column), `web/test/context-menu-commands.test.ts` (every item has a command id).
- **Done when:** right-click and `Mod+K` on a group header list the same commands.
- **Covers:** AC-31, AC-35 (gap commands: group); the group rows of §3.11.
- **Docs:** SPEC-020 §3.5 item 1 and §3.12 notes (merged); command-menu §3.3; "As built".

### S31: Menus on teams, drafts, comments and attachments · M
- **Sidebar team** (`team`): Create issue in ENG · Team settings · Add to favorites or Remove favorite · Join team or Leave team. `team.join` and `team.leave` (`packages/operations/src/ops/team.ts`) get `ui` entries (context `team`) if they have none (the "Gaps" list); a team the user has not joined shows Join and no Leave; Create issue is hidden when the pre-check refuses it (E36). `Sidebar.tsx` and `TeamMenu.tsx` register the target.
- **Draft** (`draft`): Open draft · Discard draft. `draft.discard` has no `ui` entry (SPEC-012 §4.3): add one (context `draft`) and an "Open draft" web command; `DraftsPage.tsx` registers rows.
- **Comment** (`comment`): Edit comment (author only) · Add reaction… · Resolve thread or Reopen thread · Copy link to comment · Copy content as Markdown · New issue from comment… · Delete comment (author, or an Admin); a comment by someone else has no Edit and no Delete unless the user is an Admin (E33); **not** on a comment being edited or in the comment box (E35). **Check that "Copy content as Markdown", "New issue from comment…" and "Resolve thread" have `ui` entries** (SPEC-022 §3.11 asks for it) and add what is missing. `features/comments/CommentMenu.ts` and `CommentCard.tsx`.
- **Attachment** (`attachment`): Open attachment · Download attachment · Copy link to attachment · Rename attachment… · Remove attachment (Rename and Remove: creator, a team member or an Admin; not on a read-only page). `features/attachments/` rows register the target.
- "Add to favorites" comes from PLAN-021's `team`-context favorite operation and appears on its own after **PLAN-021 S19**; this slice does not depend on it (its tests use a fake).
- Migration: none. Operations: `ui` entries added to `team.join`, `team.leave`, `draft.discard` and any missing comment commands (no new operation).
- Depends on: S28 (PLAN-022 slices only).
- **Tests:** `web/test/context-menu-table.test.ts` (rows for team joined and not joined, draft, comment own/other/Admin/editing, attachment own/other/read-only; **AC-33**), `web/test/team-menu-commands.test.ts`, `web/test/comment-commands.test.ts` and `attachments-commands.test.ts` (extended), `ops/team.test.ts`, `ops/draft.test.ts` (the `ui` entries lint), `web/test/drafts-page.test.tsx` (extended), `server/test/context-menu-leak.int.test.ts` (extended: comment and team rows).
- **Done when:** each item's menu equals `Mod+K` for its context under each role.
- **Covers:** AC-31, AC-33, AC-35 (gap commands: team, draft, comment); E33, E35, E36.
- **Docs:** SPEC-001 §3.7, SPEC-012 §3.2, SPEC-013 and SPEC-014 menu notes (merged); "As built".

### S32: Menus on status, label and member rows (settings) · M
- **Status row** (`status`): Edit status… · Make default · Delete status… (the row actions of SPEC-010: add `ui` entries on `status.update`, `team.setDefaultStatus` and `status.delete`, or web commands, with context `status`; "Set default status…" exists). **Label row** (`label`): Edit label name… · Move to workspace… · View labeled issues · Add to favorites or Remove favorite · Archive… or Unarchive · Delete label… (SPEC-010's `label.moveToWorkspace` has no `ui` entry today: add it; the favorite item is PLAN-021's one `label`-context favorite entry). **Member row** (Settings → Members and a team's members list): Change role… · Remove member… (`user.setRole` and the removal operation get `member`-context `ui` entries; SPEC-001) and, from PLAN-021, Add to favorites; "Open profile" is on the directory only (S33). `ui.available` hides the Admin actions where they do not apply.
- `features/statuses/StatusRow.tsx`, `features/labels/LabelRow.tsx` and `features/members/MembersScreen.tsx` (and `features/teams/TeamMembersScreen.tsx`) register targets next to their ⋯ menus and row keys (`rowKeys.ts`).
- Migration: none. Operations: `ui` entries only.
- Depends on: S28, S3 (PLAN-022 slices only). The favorite items appear on their own after PLAN-021 S19. The members **directory** menu is in S33.
- **Tests:** `web/test/context-menu-table.test.ts` (rows for status, label, member rows per role and membership; the directory shows no Change role or Remove: **AC-33**), `web/test/workflow-commands.test.ts`, `label-commands.test.ts`, `members-screens.test.tsx` (extended), `ops/status.test.ts`, `ops/label.test.ts` (`ui` entries lint), `web/test/settings-row-keys.test.tsx` (still green: one key, one action).
- **Done when:** the three row types open the same items as their ⋯ menus and `Mod+K`.
- **Covers:** AC-31, AC-33, AC-35 (gap commands: status, label, member).
- **Docs:** SPEC-010, SPEC-001 notes (merged); "As built".

### S33: Menus that wait for views, favorites, label pages, the directory and profiles · M
Registers the menu hookups for items another plan builds; their commands are PLAN-021's and PLAN-023's.
- **View** (a row on a Views page, a view's tab in a team header; the sidebar team's Views item is one link, so no menu: E34) and **built-in team view** (`teamTab`: All issues, Active, Backlog) and **sidebar favorite** (`favorite`: Copy URL and Remove favorite, nothing else) and **label page header** (`label`, the label row's commands without "View labeled issues", plus "Reset display to default") and **member directory row** (`member`: Open profile, Add to favorites; the Admin actions stay in Settings, SPEC-023) and **profile header** (`member`, as the directory row without Open profile). Each registers a context target with S28's registry; the command lists are SPEC-021 §3.10's and SPEC-023 §3.7's.
- **Linear check, Q20 and D29:** in Chrome, with the coordinator or the user, check what right-click shows on a member row, a profile header and a label page header in Linear's web app (not observed). A difference is a dated change to SPEC-022 §3.11 that the user approves; until then the plan follows D29.
- Migration: none. Operations: none.
- Depends on: S28, S32; **PLAN-021 S16** (team tabs and built-in views), **S18** (custom views, the Views pages), **S19** (favorites) and **S21** (label pages), and **PLAN-023 S21** (members directory) and **S22** (profiles).
- **Tests:** `web/test/context-menu-table.test.ts` (rows for view, teamTab, favorite, label page, directory row, profile header, per role), `web/test/context-menu-leak.test.tsx` (extended: a private team's view or favorite leaving the replica closes its menu), `server/test/context-menu-leak.int.test.ts` (extended: a command naming an invisible view or favorite is `NOT_FOUND`, identical to an unknown id).
- **Done when:** every row of §3.11's table has a registered target and a table-test row.
- **Covers:** AC-31, AC-33, AC-34 (view and favorite); E32.
- **Docs:** SPEC-021 §3.4 and §3.7, SPEC-023 §3.7 coordination notes (merged); "As built".

### S34: M2 closing: by-hand checks for the held criteria and the budget readings · S
- Runs by hand, on two tabs and offline, the keyboard-only path of **AC-28**: select a range, set its status, undo, redo, peek, open the context menu with the context-menu key, bulk delete, undo the delete. Reads the budgets of **AC-29** (250 patches paint in < 50 ms; `Mod+A` on 10,000 rows in < 50 ms; one chunk commits in < 1 s p95 on the reference machine; peek in < 100 ms from a hydrated cache). Records every held criterion and the Linear checks (Q18/D23, D16, Q19/D28, Q20/D29, and the noted-only ones) with their dates in "As built".
- Migration: none. Operations: none.
- Depends on: S1 to S33. **By-hand checks set `BUILD_MILESTONE` to `M2` locally (it is raised and committed only by PLAN-023 S27) and never commit it.**
- **Tests:** none new (⏸ `e2e/selection-keyboard.spec.ts` for AC-28 and `*.perf.test.ts` for AC-29 stay held; their gate parts are in S13 and S14).
- **Covers:** AC-28, AC-29 (by hand).
- **Docs:** this plan's "As built"; PRD FR-NAV-05, 06, 07, 11 links and the specs README row (merged at the gate; verify).

---

## 2. Order, parallel runs and dependencies

**Cross-plan dependencies, by slice** (`022 Sx → 0NN Sy`; the rows are what this plan needs, then what the others need from it)

| This plan | Needs | What |
|---|---|---|
| 022 S4 | 020 S7 | `orAbsent` and the first `LENIENT_REF_OPERATIONS` list with its lint test |
| 022 S10 | 020 S3, S9, S10, S11 | `resolveSkippedAnchors`; `position` on `issue.update` and the order lock; the optimistic `position`; re-spacing and `placeIssues` |
| 022 S12 | 020 S12 | re-space integration (re-spaces run in the concurrency test) |
| 022 S13 | 020 S14 | the list on view state: row keys (group path, issue id) |
| 022 S19 | 020 S20, S21 | drag and drop; keyboard moves (carry S3 `positionFor`, `blockPositions` and S4 `dropPatch`) |
| 022 S21 | 020 S3, S10 | `preOrderRuns`, `positionInverses`, `placedNeighbours`; the ordered neighbour read |
| 022 S23 | 020 S3 | the same pure helpers |
| 022 S25 | 021 S3, S12 | `IssueSummary` fields; the view source and its server part |
| 022 S26 | 020 S12 | the order generator and re-space integration |
| 022 S27 | 020 S18, 021 S12 | the board page (peek on cards); a view's server rows |
| 022 S30 | 020 S18, S22 | the board page and its hide-column action; display and move commands |
| 022 S33 | 021 S16, S18, S19, S21; 023 S21, S22 | team tabs; custom views; favorites; label pages; members directory; profiles |

| Others | Need from this plan |
|---|---|
| 020 S5 | 022 S2 merges first (the counter; S5 adds the `respace` cause) |
| 020 S12 | 022 S2 (the deadlock count) |
| 020 S22, 021 S13, S16, S18, S19, S21 | 022 S3 (`UI_CONTEXTS`); 021 S18, S19, S21 also 022 S28 (the context-target registry) |
| 021 S22 | 022 S14 (`refreshServerPart` and bulk availability), 022 S22 (undo stack, for AC-35) |
| 021 S12 | 022 S14 (bulk availability) only; **not** 022 S25, which needs S12 (see the circular-waits paragraph below) |
| 023 S19, S23 | 022 S13, S25, S27 (selection, reader registry, peek and the `Esc` chain) |
| 023 S20, S25 | 022 S22 (the undo stack, for `recent.*` not being undoable) |
| 023 S21, S22 | 022 S3, S28 (the `member` context and registry); the directory and profile menus themselves are 022 S33 |
| M6 (PLAN-061) | 022 S5 (`ctx.skips`, `skipped`), merge order in S5 |

**Circular waits.** Checked across the four plans, none remains if PLAN-021 S12 depends only on 022 S14. The one cycle found as written: PLAN-021 S12 lists "PLAN-022: selection and undo (the reader)", and 022 S25 (the reader registry) needs 021 S12. The fix is on PLAN-021's side: S12 depends on 022 S14 (bulk availability) and ships the exposure of its rows with its own test, and 022 S25 registers them afterwards. The other inbound needs (020 S22, 021 S13, S16, S18, S19, S21, 023 S21, S22 on 022 S3 and S28; 021 S22 on S14 and S22; 023 S19, S23 on S13, S25, S27) all point at 022 slices that need none of those plan slices except through the rows of the first table.

**Can run in parallel from the start:** S1, S2, S3, S5. Then S4 (after PLAN-020's `orAbsent`) and S6 (after S5's codec) run beside them; S7 and S8 follow S6 in turn.
**Tracks:** (A) server: S1, S2 → S4, S5 → S9 → S10, S11 → S12 → S26. (B) queue: S6 → S7 → S8, independent of A after S5. (C) selection and bulk UI: S13 → S14 → S15, S16 → S17, S18 → S19. (D) undo: S20 (after S9 and S11) → S21, S22 → S23, S24, S25. (E) menus: S3 → S28 → S29 to S33. (F) peek: S27 after S13. S13, S18, S27 and S28 do not depend on the server tracks and can start as soon as their PLAN-020 inputs exist.
**Never in parallel:** two slices that edit `queue.ts` (S6, S7, S8 go in order); two that edit `refs/plan.ts`; S10 with S9.

---

## 3. Coverage

**Code rows** (SPEC-022 §12 and SPEC-020 §12, where the code rows are recorded) and the slice that does each:

| Code row | Slice |
|---|---|
| `handlers/labels/access.ts` `lockTeam` → `FOR NO KEY UPDATE` (also covers `label.moveToWorkspace`) | S1 |
| `handlers/statuses/access.ts` `lockTeam` → `FOR NO KEY UPDATE` | S1 |
| `handlers/teams/set-estimates.ts`, `handlers/teams/update-automations.ts` (named `automations.ts` in the specs) | S1 |
| `apps/server/src/db/README.md` lock notes | S1 |
| `surface_executor_retries_total{cause}`, SPEC-004 metrics | S2 |
| `UI_CONTEXTS` (`packages/operations/src/ui.ts`) and `CommandContext.target` | S3 |
| `refs/plan.ts` stops refusing refs in arrays of objects; element-scoped refs; `LENIENT_REF_OPERATIONS` extension and lint | S4 |
| `mutationOkSchema` (`sync-protocol/src/mutate.ts`), `claimSeq`/`recordResult` (`sync/client-mutations.ts`), the skip channel, `skipped` in `/api/ops` | S5 |
| Queue `PendingRecord`, `MutationOutcome`, `dispatch` `onResult`, `acked`, kept entries | S6 |
| Queue `localKey`, `onQueued`, inspector (`SyncInspector.tsx`), `IssueDescription.tsx` saver to `localKey` | S7 |
| Queue `revise`, `withdrawn` | S8 |
| `issue.bulkUpdate` (prediction shared with `issue.update`) | S9, S10 |
| `issue.bulkDelete`, `issue.bulkRestore`; SPEC-015 §4.3 rows (`issue-lifecycle-table.test.ts`) | S11 |
| `Mod+Backspace` and `#` route by target kind (`shortcuts/registry.ts`, `commands`) | S16 |
| `issue.restoreLastDeleted` binding and the last-delete slot removed; `Mod+Z` | S22 |
| `IssueList.tsx` row menu order (Due date before Labels and Estimate) | S29 |
| `inverse(input, read)` (`define.ts`), `UNDOABLE_OPERATIONS` and its lint (`lint.ts`) | S20 |
| `LOCKS.issueOrder`, `repo.updateEach` (SPEC-020's code rows) | PLAN-020 (not here) |

**Context menus (SPEC-022 §3.11) and gap commands**

| Menu | Slice | Waits for |
|---|---|---|
| Issue (row, card, selection, archived, deleted) | S29 | nothing (favorite item appears after PLAN-021 S19, pre-filled URL command after PLAN-023 S26) |
| Sidebar team | S31 | nothing (favorite item after PLAN-021 S19) |
| Sidebar favorite | S33 | PLAN-021 S19 |
| Other sidebar items (browser menu) | S28 | none |
| View, built-in team view (`teamTab`) | S33 | PLAN-021 S16, S18 |
| Group header, board column, swimlane header, hidden-columns entry | S30 | PLAN-020 S18, S22 |
| Comment, attachment, draft | S31 | none |
| Status row, label row | S32 | nothing (label favorite after PLAN-021 S19) |
| Member row (Settings, team members) | S32 | nothing (favorite after PLAN-021 S19) |
| Member row (directory), profile header | S33 | PLAN-023 S21, S22; PLAN-021 S19 |
| Label page header | S33 | PLAN-021 S21 |

| §3.11 gap | Slice |
|---|---|
| Group and column commands (Create issue in this group, Select all in group, Collapse/Expand, Collapse all/Expand all, Hide column, Show column) | S30 |
| Favorites, views, teams: no gap; `team.join` and `team.leave` `ui` entries if missing | S31 |
| Draft: Open draft, Discard draft (`draft.discard` `ui`) | S31 |
| Status and label rows (Edit status, Delete status, Edit label name, Move to workspace…, View labeled issues, Archive label…, Delete label) | S32 |
| Members: Change role, Remove member; Open profile (PLAN-023's command takes `member`) | S32; S33 |
| Comment and attachment: check `ui` entries for Copy content as Markdown, New issue from comment…, Resolve thread | S31 |

**Linear checks** (in Chrome with the coordinator or the user, never the connector; a difference is a dated spec change the user approves)

| Check | Slice |
|---|---|
| Q18 and D23: does `Esc` clear the selection after `Mod+A` (SPEC-022 §3.1 item 6) | S13 |
| D16 / Q6: is there a toast for a bulk property change (§3.2 item 5) | S14 |
| Q19 and D28: a selection drag where some issues are refused (§3.4 item 3) | S19 |
| Q20 and D29: right-click on member rows, profile headers, label page headers (§3.11) | S33 |
| Noted, not asked for: bulk delete toast wording (§3.2 item 6); redo of the "different page" dialog (§3.6 item 8); pill clickability in peek (D11) | S16; S22; S27 |

---

## 4. Modules touched

- `apps/server`: `src/executor/{execute,context,transaction,metrics,key-scope}.ts`, `src/executor/refs/{plan,resolve,sources}.ts`, new `src/executor/{skips,skipped}.ts`, `src/handlers/issues/{core,lifecycle-core,bulk-update,bulk-delete,bulk-restore}.ts` and the `issues/auto-core.ts` and `cascade.ts` comments, `src/handlers/{labels,statuses}/access.ts` and their `core.ts` comments, `src/handlers/teams/{set-estimates,update-automations,estimates,automations}.ts`, `src/sync/client-mutations.ts`, `src/handlers/index.ts`, `src/db/README.md`.
- `packages/operations`: `src/{define,lint,ui,schema}.ts`, `src/ops/{issue,issue-lifecycle,attachment,team,draft,status,label,member,comment}.ts` (`inverse`, `skips`, `ui` entries, the new operations), `catalog.snapshot.json` is **not** edited (`pnpm registry:snapshot` rewrites it on release).
- `packages/sync-protocol`: `src/mutate.ts`. `packages/sync-client`: `src/{queue,store,indexes,inspect}.ts`, `src/storage/{types,memory,indexeddb,rpc,worker}.ts`. `packages/sync-react`: `src/SyncInspector.tsx`. `packages/ui`: `SelectionCheckbox`, `BulkActionBar`, `PeekPopover`, Menu (mixed checkbox item), PropertyPicker ("Mixed" and the chip).
- `apps/web`: `src/features/issues/{selection,bulk-dispatch,bulk-outcome,BulkBar,IssueContextMenu,peek,PeekHost,copy-actions,delete-flow,DeleteIssueDialog,IssueDeleteHost,IssueList,list-model,focus-model,description-save,commands,useIssueCommands,pickers/*}`, new `src/features/undo/`, `src/command-menu/{context,model,context-targets,ContextMenuHost,sources/properties}.ts(x)`, `src/shortcuts/registry.ts`, `src/commands/catalog.ts`, `src/shell` toast host, `src/features/{comments,attachments,labels,statuses,members,teams,archive}` (menu registration).
- `tests/sync-sim`: `test/{bulk-real-server.int,bulk-undo.prop}.test.ts`, `src/{steps,world}.ts`.
- Docs (per slice, "not built yet" markers only; the gate merged the text): SPEC-002, SPEC-003, SPEC-004, SPEC-010, SPEC-011, SPEC-012, SPEC-015, SPEC-020, sync-protocol.md, permissions.md, shortcuts.md, command-menu.md, design-system.md, glossary.md.

## 5. Migration and rollback

**This plan has no migration**, but other M2 plans do (PLAN-021 and PLAN-023 add tables). Once a database has been migrated by a version an older one does not know, **the older version refuses to start** on it (`apps/server/src/db/migrate.ts`; [upgrade guide](../ops/upgrade.md)). So **going back after M2's migrations means restoring the backup taken before the upgrade**; an older server cannot run on the migrated database. Reverting this plan's code on `main` is a **new forward release** that keeps every migration; it is not a downgrade. This plan's slices are code only and revert freely in that sense.

**An older client tab and a newer server** can still talk: `skipped` is additive on the wire (an older client ignores it, so it cannot report skips), and the new operations are unknown to it. That is a statement about the wire, not about the database.

**Stored queue records.** `isPendingRecord` (`storage/indexeddb.ts`) checks only the old fields, so an older client loads records that carry `localKey`, `skipped` or `acked`. What an older queue does with an `acked` record kept for its result (it should resend and the server replays the stored result) was **not read in the code and is unverified**; S6 checks it and records the answer. After a code revert on `main`, the tab's stored queue is read by the reverted client under the same rule.

The lock change (S1) reverts freely: `FOR UPDATE` on the team row is safe, only prone to the cycle.

## 6. Test plan (AC → test)

> ⏸ **Held (README §6):** tests that need a browser, a running stack or Postgres are not written, except `bulk-real-server.int.test.ts` (D24), the leak tests and the sync property suite. Held rows are checked by hand in S34; their unit parts are written now. Leak and permission properties pass `{ full: true }`.

| AC | Test (slice) |
|---|---|
| AC-1 | `web/test/selection.test.ts`, `selection-keys.test.tsx` (S13) |
| AC-2 | `web/test/selection.prop.test.ts` (S13) |
| AC-3 | `web/test/selection-route.test.tsx` (S13; the real list/board switch in S19) |
| AC-4 | `web/test/bulk-keys.test.tsx`, `bulk-commands.test.ts` (S15) |
| AC-5 | `web/test/bulk-pickers.test.ts`, `bulk-picker-options.test.ts` (S15) + story `PropertyPicker.stories.tsx` |
| AC-6 | `web/test/bulk-chunks.test.ts`, `bulk-chunks.prop.test.ts` (S14; the reverse order of a block move in S19) |
| AC-7 | `ops/issue-bulk-update.prop.test.ts` (S9; `position` in S10) |
| AC-8 | `server/test/bulk-update-handler.test.ts` (S9), `bulk-update-position.test.ts` (S10) + `sim/test/bulk-real-server.int.test.ts` (S12; not held, D24) |
| AC-9 | `sim/test/bulk-real-server.int.test.ts` (real server and Postgres, D31; not held) + `sim/test/bulk-undo.prop.test.ts` (queue properties against a fake server) (S26) |
| AC-10 | `server/test/bulk-leak.int.test.ts` (S9, S11; not held, leak) |
| AC-11 | `server/test/bulk-leak.int.test.ts` (S9; not held, leak) |
| AC-12 | `server/test/skips.test.ts`, `skipped-output.test.ts`, `mutate-skipped.test.ts`, `packages/sync-protocol/test/mutate-skipped.test.ts` (S5) + `sync-client/test/queue-skipped.test.ts`, `queue-skipped.prop.test.ts` (S6) |
| AC-13 | `server/test/ref-plan.test.ts`, `ref-elements.test.ts`, `ref-elements.leak.prop.test.ts`, `ops/lenient-refs.test.ts` (S4) |
| AC-14 | `sim/test/bulk-real-server.int.test.ts` (the cycle in S1, the concurrency in S12), `server/test/team-row-lock-mode.test.ts` (S1), `server/test/executor-retries.test.ts` (S2) |
| AC-15 | `web/test/bulk-delete-dialog.test.tsx`, `bulk-delete-routing.test.ts`, `bulk-restore.test.tsx` (S16), `server/test/issue-lifecycle-table.test.ts` (S11) |
| AC-16 | `web/test/bulk-outcome.test.ts`, `bulk-toast.test.tsx` (S14) |
| AC-17 | `web/test/bulk-bar.test.tsx` (S17) + story `BulkActionBar.stories.tsx` |
| AC-18 | `web/test/issue-context-menu.test.ts` (S29) + story `IssueContextMenu.stories.tsx` |
| AC-19 | `web/test/undo-stack.test.ts`, `undo-keys.test.tsx`, `undo-page-dialog.test.tsx` (S22) |
| AC-20 | `ops/issue-inverse.prop.test.ts`, `issue-inverse.test.ts` (S20 fields, S21 order) |
| AC-21 | `web/test/undo-stack.prop.test.ts` (S23) |
| AC-22 | `web/test/undo-toasts.test.ts` (S22), `delete-toast.test.ts` (S16) |
| AC-23 | `web/test/undo-reader.test.ts` (S25) |
| AC-24 | `web/test/peek-controller.test.ts`, `peek-content.test.ts` (S27) + story `PeekPopover.stories.tsx` |
| AC-25 | `web/test/peek-keys.test.tsx` (S27) |
| AC-26 | `web/test/selection-a11y.test.tsx` (S13, S17, S19, S27) + stories (axe, light and dark) |
| AC-27 | `web/test/m2-shortcut-map.test.ts`, `shortcuts-conflicts.test.ts` (S13, S22, S27) |
| AC-28 | ⏸ held (e2e) `e2e/selection-keyboard.spec.ts`; checked by hand (S34) |
| AC-29 | ⏸ held (perf) `selection.perf.test.ts`, `bulk-paint.perf.test.ts`; gate parts `web/test/selection-scale.test.ts` (S13), `bulk-optimistic-scale.test.ts` (S14); by hand (S34) |
| AC-30 | `web/test/copy-selection.test.ts` (S18) |
| AC-31 | `web/test/context-menu-table.test.ts` (harness S28; rows S29 to S33) |
| AC-32 | `web/test/context-target.test.tsx` (S28) |
| AC-33 | `web/test/context-menu-table.test.ts` per role (S29 to S33) |
| AC-34 | `web/test/context-menu-leak.test.tsx` + `server/test/context-menu-leak.int.test.ts` (S28, S31, S33; not held, leak) |
| AC-35 | `ops/ui-contexts.test.ts` (S3), `web/test/context-menu-commands.test.ts` (S28, S30, S31, S32) |
| AC-36 | `web/test/selection-move.test.ts`, `selection-drag.test.tsx` (S19) |
| AC-37 | `web/test/undo-toast-older.test.ts` (S23) |
| AC-38 | `ops/inverse-lint.test.ts` (S20), `web/test/undo-offstack.test.ts` (S22) |
| AC-39 | `sync-client/test/queue-revise.test.ts`, `queue-revise.prop.test.ts` (S8), `queue-local-key.test.ts` (S7) |
| AC-40 | `web/test/undo-attachment.test.ts` (S24) |
| AC-41 | `web/test/bulk-unheld.test.ts` (S14; selecting unheld rows in S13) |
| AC-42 | `web/test/esc-chain.test.ts` (S27; selection step in S13) |
| AC-43 | `web/test/undo-order.test.ts`, `undo-order.prop.test.ts` (S23) |
| AC-44 | `web/test/undo-unheld.test.ts` (S23) |
| AC-45 | `web/test/undo-redo-delete.test.ts` (S22) |

**Edge cases**

| E | Test (slice) |
|---|---|
| E1, E18, E19, E31, E44 | `selection-route.test.tsx`, `selection-keys.test.tsx`, `selection.prop.test.ts` (S13) |
| E2, E3, E54, E55 | `bulk-update-handler.test.ts` (S9), `ref-elements.test.ts` (S4) |
| E4 | `bulk-update-handler.test.ts` (no server check, S9), `bulk-pickers.test.ts` (S15) |
| E5 | `selection-route.test.tsx` (S13), `bulk-leak.int.test.ts` (S9) |
| E6, E13, E41 | `undo-changed-since.test.ts`, `undo-toast-older.test.ts` (S23) |
| E7, E8, E9, E12 | `undo-refusals.test.ts`, `undo-revise.test.ts` (S23), `queue-revise.test.ts` (S8) |
| E10, E11, E28, E30, E42, E43 | `undo-stack.test.ts`, `undo-page-dialog.test.tsx`, `undo-offstack.test.ts` (S22) |
| E14, E16 | `issue-inverse.test.ts` (S20) |
| E15 | `issue-inverse.test.ts` (S20), `undo-stack.test.ts` (S22) |
| E17, E24, E25, E26, E29, E45, E56 | `bulk-chunks.test.ts`, `bulk-outcome.test.ts`, `bulk-unheld.test.ts` (S14) |
| E20, E21, E27, E40, E49 | `peek-controller.test.ts`, `peek-content.test.ts`, `esc-chain.test.ts` (S27) |
| E22, E23 | `issue-context-menu.test.ts` (S29) |
| E32, E34, E35, E37 | `context-target.test.tsx`, `context-menu-leak.test.tsx` (S28) |
| E33, E36 | `context-menu-table.test.ts` (S31) |
| E38, E39, E48 | `selection-move.test.ts` (S19) |
| E46 | `undo-attachment.test.ts` (S24) |
| E47 | `undo-order.test.ts` (S23) |
| E50, E51, E52 | `queue-skipped.test.ts`, `queue-skipped.prop.test.ts` (S6) |
| E53 | `queue-revise.test.ts` (S8) |

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| The label-delete and edit deadlock is inferred, not reproduced; the test may not fail on today's code, or `FOR NO KEY UPDATE` may not remove every cycle | S1 stops and reports before changing a lock if the test cannot reproduce it. S12 reads the deadlock counter across a concurrent property (count 0 required, recovered retries included). The named gap (a team delete or a unique-key change) is recorded in the db README. |
| Queue changes (`revise`, kept entries) corrupt exactly-once or lose a skip | Three separate slices, each with a property over every order of send, ack, response, crash and reload; `revise` is atomic in one storage transaction and refuses when an entry might have been sent; the sync suite (S26) adds both under network faults. |
| The `skipped` rule is split in two steps (the full output is stored, the projection gets `skipped` back) and PLAN-061 S1 edits the same part of `execute.ts` | The rule is settled. `skipped.ts` holds one function per step and `skipped-output.test.ts` pins both; S5 and PLAN-061 S1 never change that code at the same time, and the second to merge rebases, reruns both test sets and adds the two tests named in S5. |
| Block moves across chunks leave the block split when an issue is skipped or a chunk is rejected | The patches never name an issue of an earlier chunk (PLAN-020's `blockPositions`); S19 tests the four 600-issue cases; the two accepted exceptions (SPEC-020 D20, D21) stay documented. |
| Undo restores a stale value over someone else's change | The client check against the store (S23) and the order compared by places; the stack property (AC-21) includes remote changes; offline undos rely on last-writer-wins (D13). |
| Element-scoped references leak a private team's status or label name | A name is resolved only in its element's issue's team and never in an invisible team; the leak property and `bulk-leak.int.test.ts` run in full in every tier (S4, S9). |
| The widest plan depends on PLAN-020, 021 and 023 | Each dependency is a slice ID (§2); menu slices S29 to S32 depend on PLAN-022 slices only and use fakes for other plans' items; the foundations other plans need (S2, S3, S4, S14) are early. |
| The context-menu work is wide (nine contexts, many item types) | One registry and one per-target table drive every menu (S28); each later slice adds rows and its gap commands; no menu has an item that is not a command. |
