# M2 coordination

Status: **In progress** (the user approved all M2 slices on 2026-11-30) · Created: 2026-11-30 · Milestone: **M2 Views and navigation** · Plans: [PLAN-020](../PLAN-020-display-options-board.md), [PLAN-021](../PLAN-021-filters-views-favorites.md), [PLAN-022](../PLAN-022-selection-bulk-undo.md), [PLAN-023](../PLAN-023-search-navigation.md) · M6's log: [m6-coordination.md](m6-coordination.md)

One **coordinator** session starts and drives the agents, as in [M1](m1-coordination.md). On 2026-11-25 the user confirmed that M1's rules carry over to M2. These are the rules now, with later changes dated:
- **As many implementation agents in parallel as the dependencies allow.** The user removed the limit of 4 tracks on 2026-11-30, to finish sooner. This sets how many agents run at once and doesn't approve any slice. The one-at-a-time rules in §4 still apply.
- **The coordinator commits and fast-forwards local `main`** once the review findings are fixed and the gate is green. Nothing is pushed unless the user asks.
- **No slice starts without the user's go-ahead.** Once the user has approved a set of slices, each one starts as soon as everything it needs is on `main`. A slice never starts from an unmerged branch.
- **Spec and scope decisions, and changes to `CLAUDE.md` or `.claude/`, go to the user.** A choice made by the coordinator or an agent is never recorded as the user's.
- **Models (the user, 2026-11-30):** Opus writes new specs. Sonnet does all implementation, spec and doc fixes, and reviews, however heavy. `slice-reviewer` has `model: inherit`, so set `model: "sonnet"` on it too. Don't use forks for this work.

## 1. Build order and queue

There are no fixed tracks. **Every slice starts as soon as everything it needs is on `main`**, in its own worktree (the order is in [README §8.2](../README.md#82-dependency-order)). When several are ready, slices on the longest chain go first, then the ones that the most other slices need.

A slice also waits when:
- **it changes PLAN-060 S1's files** (§4), until 060 S1 merges;
- **it changes `execute.ts` or `key-scope.ts`, or creates a migration**, until its turn (§4);
- **it needs Postgres** and Docker isn't running. It also doesn't run Postgres tests while M6 is using Docker for its tests;
- **it needs a Linear check first:** 023 S7 (D29), S14 (text modes with nothing typed) and S20 (Recent or Suggested first). The coordinator does these in Chrome. Other checks are part of their slice and don't delay its start;
- **it is 023 S9**, until the user's D32 choice;
- **another running slice owns the same files.** Each brief names the files its slice owns. The coordinator starts one, then the other, or makes one rebase.

This Mac has 10 cores and 16 GB of memory. If tests start to time out, run fewer gates at once and keep the agents working. A timeout is never counted as a pass.

## 2. How a slice runs

As in [m1-coordination.md §2](m1-coordination.md#2-how-a-slice-runs), with Sonnet for both agents: its own worktree and branch from the current local `main` (a new agent worktree starts from `origin/main`, which is older because nothing is pushed, so the agent runs `git switch -c <branch> main` first), the slice and its tests, `pnpm check`, "✅ Done" and "As built", then an independent review, fixes and a fast-forward merge. The coordinator logs each merge in §5.

Before each merge, the coordinator:
1. checks `git status --short` and `git log` in the main checkout, because other sessions use it;
2. looks in the diff for `eslint-disable`, `ts-ignore`, `console.`, `process.env` and `as any`;
3. merges with `git merge --ff-only`, never through a pipe, and cleans up only if the merge succeeded (`&&`).

## 3. Rules for every agent

[M1's rules](m1-coordination.md#3-rules-for-every-agent) apply, except where this section differs. Each brief includes the ones that matter for its slice.

- **No remote connections** without the user's permission in the current session. That covers `ssh`, `scp` and `rsync`, and also `git fetch`, `git push` and package registries. Install with `pnpm install --offline`. If a slice needs a package that isn't in the local store, it stops and asks.
- **Linear checks use Chrome only**, by the coordinator or with the user. Agents never use a browser for them, and **nobody uses the Linear connector**. Slices list their checks. If one isn't done, the slice says so instead of guessing.
- **Testing hold:** [README §6](../README.md#6-testing-hold-e2e-smoke-and-integration). M2's exceptions are `issue-search.int.test.ts`, `bulk-real-server.int.test.ts` and `order-respace.int.test.ts`. Leak tests, the sync property suite and the existing filter conformance test aren't held. They need Docker, and **a test that didn't run never counts as passed**. Don't run full integration suites while M6 is running them.
- **Issue property tests use the real server** (SPEC-020 D22, SPEC-022 D31). The sync-sim fake hub isn't extended to issues.
- **The deadlock (PLAN-022 S1)** is inferred, not reproduced. The test must show it on today's code before any lock changes. If it can't, the slice stops and reports.
- **Typo matching (PLAN-023 S9)** waits for PLAN-023 S6b's measurements, the Linear check and the user's choice (SPEC-023 D32). If the choice changes ADR-0031, it needs a new ADR first.
- **Milestone:** `BUILD_MILESTONE` stays `M1` until PLAN-023 S27. For checks by hand, set it locally and don't commit it.
- **Rollback:** once a database has a migration that an older version doesn't know, that version refuses to start. Going back means restoring the backup from before the upgrade. Reverting code on `main` is a new forward release that keeps every migration.
- **Git:** stage only named files. Never use a bare `git stash`, `--no-verify` or a force-push.
- **Scratch files:** prefix each one with the plan and slice, such as `p020s1-check.log`.

## 4. Shared code and M6

M6 (PLAN-060 and PLAN-061) runs in another session. **Neither session can give the other the user's approval.** These points were agreed on 2026-11-30.

**Migrations**
- Only one branch generates migrations at a time, across M2 and M6. Agents need the coordinator's go-ahead before generating one. M6 asks the M2 coordinator first, and the coordinator tells M6 before an M2 slice generates one.
- **Nobody reserves a number.** A migration takes the next free one on `main`. If `main` gains another migration first, generate the whole migration again before merging. Never edit one that has merged.
- **Order, agreed with M6 on 2026-11-30:** 023 S6a → 060 S3a → 061 S1 → 021 S4 → 021 S5 → 021 S6 → 023 S10. 023 S9 may need one, depending on D32. Being in this order doesn't approve a slice. If one isn't approved or ready when its turn comes, the next ready one goes first, as long as it follows its dependencies and these rules. 023 S6a needs Docker. Each session tells the other when a turn starts and when it merges.

**Executor, operation definitions and catalog**
- **PLAN-060 S1 goes first.** M2 slices that change the same files start from `main` after it merges: the operation definitions, lint, pinned lists, `ops/*.ts` and catalog snapshot in `packages/operations`, plus `key-scope.ts`, `execute.ts` and `packages/domain/src/permissions.ts`. If the user wants one sooner, agree the order with M6 before it starts.
- **060 S1 doesn't change** replays, `storedOutput`, `shapeOutput`, the limiter, `recordable()`, `refs/plan.ts` or reruns. If it needs to, M6 asks first.
- **Change `execute.ts` and `key-scope.ts` one slice at a time.** The order agreed with M6 on 2026-11-30: 060 S1 → 022 S2 → 020 S7 → 060 S2 → 061 S1 → 022 S5 → 020 S5 → 023 S1 → 022 S4 → 023 S2 → 023 S4. The rules for missed turns are the same as for migrations. If 022 S5 is ready and 061 S1 isn't approved, or can't start because either of its turns isn't free, 022 S5 goes first. 061 S2, 061 S3 and 060 S4 need an agreed turn before they change either file.
- **Lint rules:** M2 adds rule 9 (SPEC-003 §11), and M6 adds rule 10.
- **`skipped` (PLAN-022 S5) and replay checks (PLAN-061 S1):** either can merge first, but neither starts while the other is changing that code. Agree the order once the user has approved at least one of them. Whichever merges second:
  - rebases and reruns both sets of tests;
  - adds a test that an answer with no result never has `skipped`, including a replay refused because the caller's access has shrunk;
  - adds a test that an answer with a result always has the whole list, including replays with different `fields`. `skipped` is added after 060 S2's `createOnlyFields` cut and after `fields`.
- **New operations:** if PLAN-060 S1 is on `main` when an M2 operation slice starts or rebases, that slice sets the key permission. For a mutation with no team reference, it also says whether keys limited to some teams may call it. If M2's operations merge first, 060 S1 sets these and follows M2's accepted rules. If that would change an M2 rule, M6 asks the user first.

**Rate limits**
- PLAN-023 S1 builds SPEC-003 §9 and merges before PLAN-060 S6. The coordinator tells M6 when it merges.
- `recent` stays a separate bucket, for API keys too. It is the only one for which `executeSynced` records `RATE_LIMITED` as the final result.

**MiniSearch:** M2 and M6 use the same version. Whoever adds it first agrees the exact version with the other.

**Releases**
- **Don't release M2 between PLAN-060 S4 and S5.** They must be released together.
- MCP stays off in code until PLAN-061 S6, so the earlier MCP slices don't hold up M2 releases.
- If M2's bulk operations are on `main` before PLAN-061 S6, PLAN-061 S5 must merge before S6. If they arrive later, it must merge before the next release.

**Shared docs**
- Each milestone changes only its own rows and lines in the specs README and plans README. If both add rows to a shared table, such as sync-protocol §11, keep both.
- Tell the other session before merging shared docs. Whoever merges second rebases and reruns its checks.
- Don't renumber or change SPEC-020 D22, SPEC-022 D31, or SPEC-023 D32 and D33.

## 5. Log (append-only)

- **2026-11-30:** the user accepted SPEC-020 to SPEC-023 at the M2 acceptance gate (`6ea4d8d`).
- **2026-11-30:** the M6 docs merged (`ba0f4b7`). The M2 coordinator had checked that they were a fast-forward with no code changes and didn't conflict with the M2 branches. PLAN-060 S1 then started in M6's session.
- **2026-11-30:** the user made three decisions after the plans were drafted:
  - **Typos:** measure the options, then choose (SPEC-023 D32).
  - **Sync tests:** run the random issue tests on the real server (SPEC-020 D22, SPEC-022 D31).
  - **Home team:** add a Home team menu (SPEC-023 D33).
- **2026-11-30:** Sonnet agents wrote PLAN-020 to PLAN-023 and fixed what the coordinator found: circular waits, work planned twice, the order of the `skipped` steps, unsafe rollback text and unclear ownership. On `e1cca79`, scripts found no circular waits in the 106 slices and found each of the 169 ACs exactly once in its plan's test table. They can't show that a slice meets its criteria. An independent Sonnet review of each plan then started.
- **2026-11-30:** the user made these decisions after the plan reviews:
  - **Search text:** keep combining marks and compare text in Unicode NFC (SPEC-023 D34).
  - **Empty undo:** an action that changes nothing isn't added to the undo list (SPEC-022 D32).
  - **Old highlights:** hide them when the title has changed (SPEC-023 D35).
  - **Agents:** no limit on parallel implementation agents.
  - **Slices: all M2 slices are approved** ("All M2 slices"). Each one starts, without another question, once the plans and everything it needs are on `main`. PLAN-023 S9 still waits for the D32 choice. A slice that needs a spec change or a user decision stops and asks, and other work continues. This approval covers M2 only.
- **2026-11-30:** four independent Sonnet reviews of `e1cca79`, one for each plan, found **no blockers**. Agents fixed the findings, and the coordinator checked the main changes. **Nobody has independently reviewed the fixes**, and nothing in the plans has been run. Each slice's tests and review are the next check.
  - **Splits:** 021 S7, S11 and S12, 022 S9 and 023 S6 were each split into an `a` and a `b` slice, so M2 went from 106 to 111 slices.
  - **Final checks:** scripts found no circular waits or unknown slice IDs. Each of the 169 ACs is in its plan's test table exactly once, every edge case is named in its plan, and the changed links work. They can't show that a slice meets its criteria.
  - **Coordinator's additions, not the user's decisions:** how bulk results store U+0000 and count `acked` changes (SPEC-022 §6.2), when a team leaves the saved list (SPEC-021 §5.4), and the UTF-8 check before migrations (SPEC-004 §8).
  - **Still open:** SPEC-002 E7 says a reload clears IndexedDB. PLAN-022's agent read the code and says queued changes are kept. The coordinator hasn't checked this or changed the spec.
- **2026-11-30:** the M2 plans merged (`173812f`, docs only). The coordinator told M6 before merging, and nothing was pushed. **13 slices then started in parallel:** 020 S1, S3, S6, S13, S15 and S17; 021 S1, S10 and S17; 023 S3, S5, S21 and S26. Their planned files don't overlap with 060 S1's changed files. Agents share a queue that allows three full gates at once.
  - **Docker isn't running.** 022 S1 and 023 S6a are waiting for it. 020 S6 can't merge until its Postgres tests pass, and neither can 021 S1 if its conformance test needs Postgres.
- **2026-11-30, check before these slices start:** PLAN-022 §2's table lists dependencies that the other plans' own lists leave out: 021 S18, S19 and S21 on 022 S28 (the context-target registry); 023 S22 on 022 S3 and S28; and 023 S20 and S25 on 022 S22. The coordinator checks whether each slice uses that code, then corrects whichever plan is wrong and reruns the circular-wait check. 023 S21 was checked: its page needs neither 022 S3 nor S28, and 022 S33 adds its menu.
