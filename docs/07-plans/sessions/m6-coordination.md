# M6 coordination log

Plans: [PLAN-060](../PLAN-060-api-keys.md) and [PLAN-061](../PLAN-061-mcp-server.md). Both were accepted on 2026-11-30. **Approved slices: 060 S1 and 061 S0 only.**

## Rules
- **The user's go-ahead is needed** to start each slice, and to commit or merge its code. On 2026-11-30 the user approved committing the M6 docs and merging them into local `main`. That doesn't cover code. The existing approval to commit and merge code covers only M1 and M2. Nothing is pushed unless the user asks.
- **Run one M6 track, or two at most.** Each slice has its own worktree and branch. Don't run full integration suites at the same time as M2.
- **Models:** Opus writes specs. Sonnet implements and reviews.
- **The M2 coordinator is a separate session, and its messages aren't user approval.** Ask it before generating a migration, and agree the order for changes to `execute.ts`, the operation definitions and the catalog. Its limiter change (PLAN-023) merges before 060 S6, and its skip channel (PLAN-022) before 061 S5.
- **Shared docs:** in `docs/06-specs/README.md` and `docs/07-plans/README.md`, each milestone edits only its own rows and lines. M6 leaves M2's alone, including its three test exceptions in §6. Whoever merges second rebases and keeps both sets of changes. **Message the M2 coordinator before merging shared docs, and never merge them while it is merging.**
- **The main checkout is shared.** Stage only named files, check `git status --short` before merging, and clean up only if the merge succeeded.
- **The testing hold applies** ([README §6](../README.md#6-testing-hold-e2e-smoke-and-integration)). The only M6 exception is `api-key-races.int.test.ts`.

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
- **Next:** merge the docs once the timing is agreed with the M2 coordinator. Run 061 S0. Agree the order of shared code changes with the M2 coordinator, then start 060 S1.
