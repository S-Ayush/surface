# M6 coordination log

Plans: [PLAN-060](../PLAN-060-api-keys.md) and [PLAN-061](../PLAN-061-mcp-server.md). Both were accepted on 2026-11-30. **The user approved every slice in both plans on 2026-11-30.** 061 S0 and 060 S1 are done.

## Rules
- **All PLAN-060 and PLAN-061 slices are approved** (the user, 2026-11-30: "evry thing is approved", in reply to a request to approve all of them, and to commit and merge each one once it passes review and tests). Each slice starts once everything it needs is on `main`. Before it merges, it needs an independent review, a passing `pnpm check`, and the Postgres tests its plan requires. The M6 doc updates are approved too. **Still ask the user** before changing one of their decisions, running the MCP demo that sends data to an AI provider, or pushing to GitHub. Webhooks, CSV import and export, and M7 aren't included.
- **Run approved slices in parallel** (the user, 2026-11-30: as many implementation agents as possible, to work faster). Start every approved slice as soon as the slices it needs are merged. Never build on an unmerged branch. Each slice has its own worktree, branch and list of files it owns, and is reviewed separately. Slices that change the same code agree a merge order first. Only one branch generates a migration at a time, in the order below. Don't run full integration suites at the same time as M2 or another slice.
- **Models:** Opus writes specs. Sonnet implements and reviews.
- **The M2 coordinator is a separate session, and its messages aren't user approval.** Ask it before generating a migration, and agree the order for changes to `execute.ts`, the operation definitions and the catalog. Its limiter change (PLAN-023) merges before 060 S6, and its skip channel (PLAN-022) before 061 S5.
- **Shared docs:** in `docs/06-specs/README.md` and `docs/07-plans/README.md`, each milestone edits only its own rows and lines. M6 leaves M2's alone, including its three test exceptions in §6. Whoever merges second rebases and keeps both sets of changes. **Message the M2 coordinator before merging shared docs, and never merge them while it is merging.**
- **The main checkout is shared.** Stage only named files, check `git status --short` before merging, and clean up only if the merge succeeded.
- **The testing hold applies** ([README §6](../README.md#6-testing-hold-e2e-smoke-and-integration)). The only M6 exception is `api-key-races.int.test.ts`.

## Order shared with M2
Both sessions agreed this order on 2026-11-30. Being in this order doesn't approve a slice. If a slice isn't approved or ready when its turn comes, the next ready one from either milestone goes ahead. It still has to follow its dependencies and the rules above. Each session messages the other when one of its slices takes a turn, and again when it merges.

- **`execute.ts` and `key-scope.ts`, one slice at a time:** 060 S1 → 022 S2 → 020 S7 → 060 S2 → 061 S1 → 022 S5 → 020 S5 → 023 S1 → 022 S4 → 023 S2 → 023 S4. 061 S1 and 022 S5 never run at the same time. If 022 S5 is ready and 061 S1 isn't approved, or can't start because either of its turns isn't free, 022 S5 goes first. If 061 S1 has already started, 022 S5 waits for it to merge. The second to merge follows the rule in PLAN-061 S1. Later M6 slices that change these files (061 S2 and S3, and 060 S4 if it does) agree a turn before they start.
- **Migrations, one branch at a time:** 023 S6a → 060 S3a → 061 S1 → 021 S4 → 021 S5 → 021 S6 → 023 S10. 023 S9 might need one later. 023 S6a needs Docker. Each session still checks with the other before generating one.
- **060 S2** cuts the result to `createOnlyFields`, then applies `fields`. 022 S5 adds `skipped` after both, on new calls and replays, so neither can remove it.
- **023 S6a** adds a UTF-8 startup check in `db/checks.ts`, run from `prepareDatabase()` and by `doctor`. Tell M2 before an M6 slice changes those files.
- **Postgres tests:** only one session runs them at a time, full suite or not. Ask first and wait for the other session's reply, because an empty `docker ps` doesn't mean Docker is free. Before each run, check the images with `docker image inspect postgres:17 testcontainers/ryuk:0.14.0`. The M2 coordinator reported that the user approved downloading only those two. Any other download needs the user's permission. If a test fails only on a time limit, rerun it alone with the same limit and report both results.

## Held or later
- **Webhooks (FR-API-04):** need the user's decision and an ADR, because rule 5, FR-OPS-09 and NFR-16 allow outbound calls only to SMTP.
- **CSV import and export (FR-API-05, 06):** need their own spec.
- **M7:** on hold.
- **The M6 exit demo** needs M3's cycles.

## Log
- **2026-11-30:** The user chose M6. SPEC-060 and SPEC-061 were drafted, reviewed by Sonnet agents and fixed. Nobody has independently reviewed the last round of fixes.
- **2026-11-30:** The user decided every open question. They accepted the proposed defaults, except that keys use Linear's permissions plus Surface's destructive switch. They also chose to add `/mcp/readonly`, and to hide skipped items and their count in replays after access shrinks.
- **2026-11-30:** M2's specs were accepted (`6ea4d8d`). Its changes to shared docs that mention API keys, MCP, rate limits, locks or skipped items were checked against both M6 specs. M2's final rule on `skipped` fits. The rate-limit bucket name is the only conflict, and 060 S6 changes it.
- **2026-11-30:** **The user accepted SPEC-060 and SPEC-061.** ADR-0032 and ADR-0033 were recorded, section 12's doc changes were started, and the two plans were drafted. All of it is uncommitted.
- **2026-11-30:** The M2 coordinator found no conflict with the M2 gate docs or its PLAN-020 draft, and agreed on shared docs, rate limits, skips, migrations and new operations. These points are in the rules above and in the plans (060 S1, S6 and §4; 061 S1 and §4). **It still has to check PLAN-021 to PLAN-023**, which are being written. M2 won't rely on M6 text until it is on `main`, and isn't recording the user's M6 acceptance in its own docs.
- **2026-11-30:** A Sonnet agent made section 12's doc changes, and they were checked. Rows for SPEC-010 and sync-protocol.md were added to SPEC-060's section 12 afterwards. They only bring those docs in line with accepted rules.
- **2026-11-30:** An independent Sonnet review of the specs, ADRs, plans and doc changes found no blockers and six required fixes. Its main findings were checked against the code. Five were right and are fixed:
  - **Rollback:** the plans described rollbacks that can't work. An older version refuses to start after a migration, so going back means restoring a backup.
  - **Command menu:** `apiKey.create` gets its `ui` in 060 S5, with its menu entry.
  - **MCP release:** MCP stays off in code until 061 S6. 060 S4 and S5 must be released together.
  - **Race test file:** whichever slice merges first creates it.
  - **ADRs:** they now separate the user's decisions from the rest of the accepted design.
- The sixth was rejected: `userId` in `apiKey.listWorkspace` is a field name in the shared list filter, not a raw uuid input, so lint rule 4 doesn't apply.
- **Also fixed:** 060 S4 now needs 061 S1, which the review missed. 060 S3 is split so that recovery (S3a) comes **before** key creation (S3b), the opposite of the order the review suggested. Checks that aren't about private teams use unit tests, to stay within the testing hold. Four estimates went up. **Nobody has independently reviewed these fixes.** No tests were run.
- **2026-11-30:** **The user accepted PLAN-060 and PLAN-061**, approved starting 060 S1 and 061 S0, and approved committing and merging the M6 docs.
- **2026-11-30:** The M6 docs were merged into local `main` as `ba0f4b7`, after the M2 coordinator agreed on the timing. Nothing was pushed. It also agreed that 060 S1 goes first. M2 slices that change the same files start from `main` after 060 S1 merges. 060 S1 doesn't change replays, `storedOutput`, `shapeOutput`, the limiter, `recordable()`, `refs/plan.ts` or the reruns.
- **2026-11-30:** **061 S0 is done.** The SDK streams some answers by default, so work stopped until the user decided SPEC-061 Q9 (JSON mode), Q10 (packages) and Q11 (Claude Desktop, with a warning). The details are in PLAN-061 S0's "As built" note. ADR-0033 didn't need to change, because its decisions still hold.
- **2026-11-30:** 060 S1 was built by a Sonnet agent in `.claude/worktrees/p060-s1` and is uncommitted. The agent reported that `pnpm check` passed. **The 11 integration test files it changed haven't been run, because Docker isn't running.**
- **2026-11-30:** The user removed the limit of one or two M6 tracks. This didn't approve any new slices. Once 060 S1 is merged, 060 S2 and S3a can run in parallel, if the user approves them.
- **2026-11-30:** The M2 coordinator reported that the user approved all M2 slices in its session. That doesn't approve any M6 slice. The shared order is above.
- **2026-11-30:** The M2 plans were merged into local `main` as `173812f` (docs only). Both M6 branches were moved onto it, with their uncommitted changes kept.
- **2026-11-30:** An independent Sonnet review of 060 S1 found no blockers and one required fix: no test checked that an empty team list returns nothing from the SQL. A Sonnet agent is fixing that, along with a wrong comment and some out-of-date text. The main session also asked for two stricter checks at step 3. Keys with no scope are refused everything (the review called this optional). A full-access key needs an Admin owner for Admin operations, so a Member's key no longer sees them in catalogs or suggestions (the review accepted the old behaviour; SPEC-060 §5.6 says catalogs use the same check).
- **2026-11-30:** **The user approved everything asked for:** all slices in both plans, committing and merging each one once it passes review and tests, and the doc updates. They also asked for Docker to be set up.
- **2026-11-30:** The S0 docs were merged into local `main` as `a6b9108`. Docker is running. An M6 test run (18:17:43 to about 18:20:45) overlapped M2's 022 S1 run because messages crossed. M2 discounted that window, and its result was the same in a later clean run. Both sessions now wait for a reply first.
- **2026-11-30:** **060 S1 is done.** The results are in PLAN-060 S1's "As built" note.
- **Next:** 060 S2 after 022 S2 and 020 S7, and 060 S3a after 023 S6a, or sooner if those aren't ready.
