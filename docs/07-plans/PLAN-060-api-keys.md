# PLAN-060: Personal API keys

Implements: [SPEC-060](../06-specs/SPEC-060-api-keys.md) · Status: **Ready** (accepted by the user, 2026-11-30, who then approved every slice ([rules](sessions/m6-coordination.md#rules))) · Date: 2026-11-30 · Milestone: **M6** · Decisions: [ADR-0032](../04-architecture/adr/0032-api-keys.md) · Depends on: M0 and M1 (done). S6 needs M2's limiter slice (PLAN-023), and the M6 exit check needs M2's operations (§1, S7).

> **Owns:** the key permission rules in the registry and executor, the `api_keys` and `api_settings` tables, `apiKey.*` and `apiSettings.*`, bearer authentication, and the API key screens. Branch per slice: `p060-sN-topic`.
>
> **Testing hold:** unit and property tests and private-team leak tests are written. New e2e, perf, smoke and other Postgres tests are held ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)), except `api-key-races.int.test.ts` (SPEC-060 Q11). Held rows are marked ⏸ in §5.
>
> **Working beside M2:** approved slices run in parallel once the slices they need are merged ([rules](sessions/m6-coordination.md#rules)). Both milestones edit `execute.ts`, the operation definitions and the catalog. Before starting a slice that touches them, rebase and agree the order with the M2 coordinator. Only one session generates a migration at a time, after checking with the M2 coordinator. Don't run full integration suites at the same time as M2. Log each slice in [sessions/m6-coordination.md](sessions/m6-coordination.md).

---

## 1. Slices

### S1: Key permissions and session-only operations · L (5 d) · ✅ Done 2026-11-30
- **What:** SPEC-060 §5.2, §5.3 and §5.6, without real keys: `sessionOnly` and `keyPermission`, the changed `destructive` flags, limited keys, and catalogs and suggestions that follow a key's permissions. Nothing can create a key yet, so this changes little for users: `user.setRole` and `team.leave` are treated as destructive in the command menu, and the sync queue refuses `secretOutput` operations.
- **Where:**
  - `packages/domain/src/permissions.ts`: `ApiKeyScope.scope` becomes `permissions` (null means full access). `allTeamsKey()` takes the reason to show.
  - `packages/operations`: the new definition fields, the pinned lists (session-only operations, operations that give another person access, the permission of every public operation, and every public mutation with no team reference), lint rule 10 (`secretOutput` needs `sessionOnly`), the OpenAPI marker, and the catalog snapshot. Set the flags in `ops/*.ts`, with `user.setRole` and `team.leave` as `destructive`.
  - `apps/server/src/executor/key-scope.ts` and `execute.ts`: the step 3 check. `UNKNOWN_OPERATION` suggestions use the same filter as `operations(actor)`. `runSynced` refuses `secretOutput` before the operation runs.
  - Test keys that use `read_write` become full-access keys (about 40 places, including `apps/web/test/label-commands.test.ts`).
- **Before starting:** check that web code sends `invite.create` and `user.createResetLink` only through `POST /api/ops`, since the sync queue will refuse them.
- **M2:** every operation on `main` when this slice merges gets a permission, M2's included. For M2's, follow its accepted rules for limited keys: for example, they can never use personal views or write `teamOrder`. **If a choice would change an accepted M2 rule, ask the user first.** The pinned tests make later M2 slices choose a permission for each new operation, and whether limited keys may call each mutation with no team reference. The M2 coordinator agreed to this (2026-11-30).
- **Tests:** `packages/operations/src/key-permissions.test.ts` and `apps/server/test/key-scope.test.ts`, with the permission property running every case in every tier. Extend the executor, catalog and OpenAPI tests, and the web command menu tests, because `team.leave` is now ranked as destructive.
- **ACs:** AC-6 (except the `no-store` header, S4), 7, 8, 24, 26 (the OpenAPI marker). AC-9 for groups and team references.

> **As built (S1, 2026-11-30):**
> - **Fields.** `sessionOnly: true`, `keyPermission: 'admin'` (the only value; queries default to Read, mutations to Write) and `createKeyPermission` (`'create_issues'` on `issue.create`, `'create_comments'` on `comment.create`). The spec names only `keyPermission` and says the two creates "also name" a Create permission, so the second field is this slice's choice. Domain: `ApiKeyScope.permissions` (null = full access), `keyTeamLimit`, `permissionsCover`, `keyOperationProblem`, `keyCannotRead`, `KEY_PERMISSIONS` (`packages/domain/src/permissions.ts`).
> - **`teamIds`.** `ApiKeyScope.teamIds` is `readonly string[] | null`: null is every team, and a list, empty included, reaches only its teams. Every place that read an empty list as "all" was changed: `allTeamsKey`, `narrowToKeyTeams`, `refOutsideKeyTeams`, the five lookups in `refs/sources.ts`, `visibleTo` (`list.ts`), `fileReaderOf`, the label list and label usage. Test keys that meant "all teams" use `null`.
> - **Step 3.** `keyScopeProblem` calls `keyOperationProblem`: session-only, permissions, the Admin owner, then `allowDestructive`. The Admin owner check applies to every key, full access included (SPEC-060 §5.6: full access is everything the owner can do), so a full-access key with a Member owner is refused Admin operations here with "<op> needs an Admin. This API key's owner isn't one.", and the catalog and suggestions leave them out; each Admin operation still keeps its own `p.admin()`. A key actor (`api` or `mcp`) with no key details fails closed: every operation is refused with "This request has no API key permissions, so it can't run <op>. Use a valid API key.", and session-only operations keep their own message. Real keys always have a scope, so this changes nothing for them, and no fixture or production code relied on the old behaviour. `operations(actor)` and the `UNKNOWN_OPERATION` suggestions share one predicate (`knownTo`). `runSynced` refuses `secretOutput` with `INVALID_INPUT` (recorded as that seq's rejected result) before the rate limit and the input. The web app sends `invite.create` and `user.createResetLink` only through `POST /api/ops` (`features/invites/api.ts`, `features/members/api.ts`), as checked first.
> - **Messages the spec didn't give.** Missing Admin owner: "<op> needs an Admin. This API key's owner isn't one." Operation with a Create permission: "This API key needs the Write or Create issues permission to run issue.create." Actions for `allTeamsKey`: create teams, change workspace settings, list invites, revoke invites, change your profile, change workspace labels. The sync refusal: "<op> shows a secret once, so sync can't run it. Run it with POST /api/ops/<op>."
> - **Limited keys and operations with no team reference.** `team.create`, `workspace.update`, `invite.revoke` and `user.updateProfile` refuse them (SPEC-060 §5.3); `draft.save` and `draft.discard` allow them (ADR-0025). `user.updatePreferences` names a team (`homeTeam`), so it isn't in that list; SPEC-021 and SPEC-023 own its rule for limited keys, and M2 must pin it when it adds `teamOrder`. `invite.list` is a query, so it is in §5.3's table but not in the mutation list.
> - **Lint.** Rule 10 added; rule 9 is left unused (`LintRule` is `1..8 | 10`), and the rule 10 fixture test expects `[1..8, 10]`.
> - **Snapshot.** `catalog.snapshot.json` is empty (nothing released) and records only kinds, deprecations and schemas, never `destructive` or `sessionOnly`, so nothing was regenerated and none of this counts as breaking. Marking `user.setRole` and `team.leave` destructive changes behaviour for keys only, and no key exists yet.
> - **For later slices.** S3b: set `sessionOnly` on `apiKey.*` and `apiSettings.update`, and add them to the pinned lists in `packages/operations/src/key-permissions.test.ts`. S2: `keyCannotRead` is ready. S4: `no-store` headers, `Vary`, the upload refusal for limited keys (§5.3) and the downloads rule. M2 and S7: a new public operation fails `key-permissions.test.ts` until its permission (and, with no team reference, its limited-key answer) is added. The catalog entry (`GET /api/ops`) doesn't show `sessionOnly` to browsers.
> - **Tests.** `packages/operations/src/key-permissions.test.ts` (the pins, AC-6/7/8/24/26), `apps/server/test/key-scope.test.ts` (the permission property AC-24 and the narrowing property AC-9, both `{ full: true }`), `executor-unit.test.ts` (step 3, catalog, suggestions), `sync-mutate.test.ts` (secret output), `packages/domain/src/permissions.test.ts`, `apps/web/test/command-suggested-order.test.ts` (`team.leave` destructive). About 40 fixtures changed. An empty `teamIds` list is pinned without a database (SQL rendered with `PgDialect`, or parameters captured by a fake client) in `key-scope.test.ts` (`visibleTo`, the five lookups in `refs/sources.ts`, `narrowToKeyTeams`, `refOutsideKeyTeams`), `label-usage.test.ts` (`labelScopeCondition`, `usageStatement`, `label.list`) and `files-visibility.test.ts` (`fileReaderOf`, the file queries); each was checked to fail with the old "empty means all" code. AC-10 on real Postgres is for a later slice. `pnpm check` passed on the final code (44 of 44 tasks, 34 from cache). **Integration tests:** the 11 files S1 changes, plus `invite-leak`, `team-ops-leak` and `registry-contract`, which cover code it changes. Two tests failed at first, and both then passed. One in `executor-stages` still expected the old "read-only" message, and now checks for SPEC-060 §5.6's exact message. One in `registry-contract` passed its 30-second limit when five files ran together on a busy Mac. Run alone with the same limit, it took 4.8 seconds. The full `test:int` wasn't run, because S1 changes no migration, repo or sync core code. An independent review found no blockers. Its one required fix, the empty-list tests, was made. The main session checked the changes made after that review, but they had no second independent review.

### S2: Keys that can't read · M (2 d)
- **What:** SPEC-060 §5.6's rules for keys that can only create: `createOnlyFields`, fixed errors from step 7 onwards, and no `lastSyncId`.
- **Needs:** S1.
- **Where:** `apps/server/src/executor/execute.ts` and a new `create-only.ts`; the definitions of `issue.create` and `comment.create`. Logs and metrics still record the real error code. Only the caller's answer is replaced.
- **Order:** the cut to `createOnlyFields` happens after a replay is loaded and before `fields` is applied. PLAN-061 S1 builds on this.
- **Tests:** `apps/server/test/create-only-keys.test.ts`, with the property running every case in every tier. It covers ambiguous and deactivated users, ambiguous labels, and archived and deleted issues.
- **ACs:** AC-25.

### S3a: Tables and account recovery · M (3 d)
- **What:** SPEC-060 §4.1, §4.5 and the reset and password rules of §4.6: the tables, and revoking keys on recovery. **This comes before any operation can create a key, so no key can ever be made that a reset doesn't revoke.**
- **Needs:** S1.
- **Migration:** one forward-only migration with `api_keys`, `api_settings` (with its single row), their checks, and the foreign key on `issue_history.api_key_id`. **Before adding the key, check that no existing row has a key id.** Real keys don't exist yet, so any id comes from test or development data. If there are any, stop and ask. Never clear them automatically.
- **Where:**
  - `apps/server/src/db/schema/`: the two tables. Both are server-only, so they never go through the repo and add no `sync_log` rows.
  - New `apps/server/src/auth/api-keys.ts`: the token, the hash, and the store's revoke method.
  - `handlers/account/routes.ts`: the reset finds the link's user, locks the user, then uses the link, then revokes keys. `user.changePassword` gains `revokeApiKeys`, and locks the user first when it is set.
  - `apps/server/src/auth/audit.ts`: the `api_key.revoked` lines. Redact `keyHash` in logs.
- **Review focus:** SPEC-060 §4.6 rules 1, 3 and 4. This slice needs a security-focused review.
- **Tests:** `api-key-token.test.ts`, `account-recovery-keys.test.ts`, and E18 in `api-key-races.int.test.ts` on two real connections. It also checks there that a reset waits for a locked user row before it uses its link. Whichever slice merges first creates that file (PLAN-061 S1 in the suggested order).
- **ACs:** AC-14. The token half of AC-1, the recovery lines of AC-15, and E18 of AC-21.

### S3b: Key operations and settings · L (4 d)
- **What:** SPEC-060 §4.2, §5.1, §6.1, §6.2 and the rest of §4.6: `apiKey.*`, `apiSettings.*` and the password check.
- **Needs:** S1 and **S3a**.
- **Where:**
  - `packages/operations/src/ops/api-key.ts`, `apps/server/src/handlers/api-keys/`, and the rest of the key store.
  - **`apiKey.create` has no `ui` or `optimistic` yet.** `command-operations.test.ts` fails for an operation that has `ui` but no menu entry, and the dialog comes in S5. S5 adds all three together.
  - `apps/server/src/executor/refs/`: `ApiKeyRef`, for the owner's keys or any key for an Admin. `teamIdOf` gets a case for it.
  - Move the password check, lockout and logging out of `handlers/users/change-password.ts` into a shared helper. Behaviour stays the same.
  - The remaining events and audit lines.
  - In this slice, `apiSettings.*` has only `memberKeysEnabled`. PLAN-061 S2 adds the MCP fields.
- **Review focus:** SPEC-060 §4.6 rules 1, 2, 5 and 6. The password is checked while the user row is locked, so the owner's other changes that lock it wait for that check.
- **Tests:** `api-key-handlers.test.ts` (including §5.5 item 4), and E8, E12, E13, E24 and the 50-key limit in `api-key-races.int.test.ts`. Remove the create's lock temporarily to show that the E13 test fails without it, and record the result. The operation half of `api-key-leak.int.test.ts` starts here, with test actors.
- **ACs:** AC-1 (the rest), 11, 12, 13, 15 (the rest, except request logs), 21 (the rest), 22, 23. AC-10 for operations.

### S4: Signing in with a key · L (5 d)
- **What:** SPEC-060 §4.3 and §4.4: bearer authentication on the operation, file and sync routes.
- **Needs:** S2, S3b and **PLAN-061 S1**. Without S2, a real key could get a full answer or error that its permissions should hide. Without PLAN-061 S1, it could replay a request and get private-team data after its owner has left the team, which breaks SPEC-060 §5.5 item 1.
- **Release rule:** no release may have this slice without S5. Otherwise, keys would work but people couldn't see or revoke them in Settings. Merge S5 straight after it.
- **Where:**
  - New `apps/server/src/auth/credential.ts`: one function that chooses the credential from the matched route and method, and one resolver that returns an actor, no credential or an invalid key. `http/ops.ts`, `files/routes.ts`, `sync/routes.ts`, `mutate.ts` and `socket-route.ts` all use it.
  - `auth/routes.ts`: the CSRF hook calls the same function **before** it looks up a session.
  - Response headers, `lastUsedAt` updates, the metric, and `apiKeyId` in operation logs.
  - Uploads with a key, and the download rule for keys that can't read.
- **Includes:** `docs/ops/api.md`, which tells operators to replace every replica before anyone creates keys (§4), and the restore note in `docs/ops/backup-manual.md`. Check the `curl` example against `issue.get`.
- **Review focus:** which credential is used, the CSRF check, and every way a request could fall back to the cookie.
- **Tests:** `api-key-credential.test.ts` (the property includes encoded, doubled-slash, trailing-slash and unmatched paths, and HEAD), `api-key-routes.test.ts` (compares the route table with the app's registered routes), `api-key-auth.test.ts` (including §5.5 item 5), `api-key-files.test.ts`, and the HTTP and file-download parts of `api-key-leak.int.test.ts`.
- **ACs:** AC-2, 3, 4, 5, 9 (files), 10, 15 (request logs), 17, 26 (logs, metric, duplicate headers), and 6's `no-store` header. Rows for `/mcp` and `/mcp/readonly` in AC-2 and AC-3 come with PLAN-061 S2.

### S5: API key screens · L (4 d)
- **What:** SPEC-060 §3 and §7: the API keys section on the Security page, the Admin API page, the create dialog, revoking, the command menu entry, and the checkbox and messages for passwords and resets.
- **Needs:** S4. Merge it straight after S4 (see S4's release rule).
- **Command:** add `ui` and `optimistic` to `apiKey.create`, together with its entry in `OPERATION_COMMANDS`.
- **Where:** `apps/web/src/features/security/`, a new `features/api-settings/`, `apps/web/src/app/settings.ts`, the reset page, and Storybook stories. Nothing holds the secret except the open dialog.
- **Tests:** tests for each screen and flow, including lost responses, double clicks and where the secret can appear, plus `command-operations.test.ts` and Storybook axe checks. The end-to-end demo is done by hand.
- **ACs:** AC-18, 19, 20 (by hand). The UI parts of AC-12, 13 and 14.

### S6: One rate limit for each key · S (1 d) · ⛔ waits for M2
- **What:** for keys, a bucket is named `<bucket>:key:<key id>`, so the API and MCP share it (SPEC-060 §6.2).
- **Needs:** S1, and **M2's `RateLimiter.take`/`rateBucket` slice (PLAN-023) on `main`**. Don't build a separate version of it.
- **Keep M2's rules:** `recent` stays a separate bucket, for keys too, and is still the only one for which `executeSynced` records `RATE_LIMITED` as the final result.
- **Where:** `apps/server/src/executor/rate-limit.ts`.
- **Tests:** `rate-limit.test.ts`: the query, mutation and recent buckets are shared between API and MCP actors, separate between keys, and unchanged for people.
- **ACs:** AC-16.

### S7: Check M2's operations · S (1 d) · ⛔ waits for M2
- **What:** once all of M2's operations are on `main`, review the permission of each one, and whether limited keys may call the ones with no team reference. Run the leak suite with M2's views, favorites, preferences, recents, search and bulk operations (SPEC-021 §5.2, SPEC-022 and SPEC-023).
- **Needs:** S1, S4, and the M2 slices that add operations.
- **ACs:** finishes AC-8, 10 and 24.

## 2. Order

```mermaid
flowchart LR
  S1[S1 permissions] --> S2[S2 create-only keys] --> R1[(061·S1 safe retries)]
  S2 --> S4[S4 bearer auth] --> S5[S5 screens]
  S1 --> S3a[S3a tables + recovery] --> S3b[S3b key operations] --> S4
  R1 --> S4
  S1 --> S6[S6 rate limit]
  M2L[(M2: rateBucket)] --> S6
  S4 --> S7[S7 M2 operations]
  M2O[(M2: all operations)] --> S7
```

About **25 ideal days**. S1 comes first, then S2 and S3a in parallel. PLAN-061 §2 has the order for both plans.

## 3. Modules touched

`packages/domain` (permissions, references), `packages/operations` (definitions, lint, catalog), `apps/server` (auth, executor, handlers, files, sync routes, schema), `apps/web` (Security, API settings, reset page), and docs. There are no new dependencies, synced models or schema hash changes.

## 4. Migration & rollback

- One migration, in S3a. **Ask the M2 coordinator before generating it.** Only one branch generates migrations at a time across both milestones, and nobody reserves a number: it takes the next free one on `main`. If another migration merges first, generate it again on top. Never edit one that has merged.
- **Migrations are forward-only.** After the upgrade, an older version refuses to start ([upgrade.md](../ops/upgrade.md#rolling-back)). Going back means restoring the backup made before the upgrade, and anything changed since is lost. Fixing forward is better.
- **A restore also brings back revoked keys and old passwords** (SPEC-060 E17). After any restore, Admins review every key. If a password was changed or reset because an account was at risk, do that again. S4's restore note says so.
- **Several replicas:** an older replica can still handle requests until it is replaced. A password reset on it wouldn't revoke keys. Replace every replica before anyone creates keys.

## 5. Test plan (AC → test)

> ⏸ means held ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)). Paths are under `apps/server/test/` unless they say otherwise. If a name changes, the slice's "As built" note says so.

| AC | Test |
|---|---|
| AC-1 | `api-key-token.test.ts` (S3a), `api-key-handlers.test.ts` (S3b) |
| AC-2 | `api-key-routes.test.ts` (S4; `/mcp` rows in PLAN-061 S2) |
| AC-3 | `api-key-credential.test.ts`, property (S4; `/mcp` rows in PLAN-061 S2) |
| AC-4, AC-5 | `api-key-auth.test.ts` (S4) |
| AC-6 | `packages/operations/src/key-permissions.test.ts`, `key-scope.test.ts`, `sync-mutate.test.ts` (S1); headers in `api-key-routes.test.ts` (S4) |
| AC-7, AC-8 | `packages/operations/src/key-permissions.test.ts`, `key-scope.test.ts` (S1). AC-8 is finished in S7 |
| AC-9 | `key-scope.test.ts`, property, every case in every tier (S1; files in S4) |
| AC-10 | Items 1–3: `api-key-leak.int.test.ts`, leak (S3b, S4, S7). Item 4: `api-key-handlers.test.ts` (S3b). Item 5: `api-key-auth.test.ts` (S4) |
| AC-11, AC-12 | `api-key-handlers.test.ts` (S3b); the UI for AC-12 in S5 |
| AC-13 | `api-key-handlers.test.ts` (S3b); `api-key-leak.int.test.ts` for §5.5 item 3; the UI in S5 |
| AC-14 | `account-recovery-keys.test.ts` (S3a); the UI in S5 |
| AC-15 | `account-recovery-keys.test.ts` (S3a), `api-key-handlers.test.ts` (S3b); tokens in request logs in `api-key-auth.test.ts` (S4) |
| AC-16 | `rate-limit.test.ts` (S6, after M2's limiter slice) |
| AC-17 | `api-key-files.test.ts` (S4); downloads in `api-key-leak.int.test.ts` |
| AC-18, AC-19 | `apps/web/test/api-keys.test.tsx`, Storybook axe (S5) |
| AC-20 | ⏸ e2e. By hand (S5) |
| AC-21 | `api-key-races.int.test.ts` (E18 in S3a, the rest in S3b), the exception in Q11 |
| AC-22 | `pnpm registry:lint` and the existing example tests (S3b) |
| AC-23 | `api-key-handlers.test.ts`, `account-settings-handlers.test.ts` (S3b); no input hash is stored: PLAN-061 S1 |
| AC-24 | `packages/operations/src/key-permissions.test.ts`, `key-scope.test.ts`, property, every case in every tier (S1; finished in S7) |
| AC-25 | `create-only-keys.test.ts`, property, every case in every tier (S2) |
| AC-26 | OpenAPI test (S1); `api-key-auth.test.ts` (S4) |

Each slice runs only the tests it needs while it is being built, then `pnpm check` once. S3a, S3b and S4 also run their own Postgres tests. S3a runs the full `pnpm test:int` as well, because it adds a migration. Timing (SPEC-060 §10) is measured by hand in S4.

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| **A key survives a password reset** | Recovery (S3a) comes before key creation (S3b). S3b shows that the race test fails without the create's lock. Both get a security-focused review |
| **A key request falls back to the cookie, or skips the CSRF check on another route** | One shared function that uses the matched route, a property test, and a route table that fails when a route is missing |
| **A new operation gives keys too much access** | The pinned lists fail until someone chooses its permission and whether limited keys may call it |
| **An error shows stored data to a key that can't read** | Every error from step 7 onwards is replaced in one place, not at each call site |
| **M2 and M6 change the same files** | A list of files each slice owns, small branches, and an agreed merge order for `execute.ts`, the catalog and migrations |
| **A key's retry returns private-team data its owner can no longer see** | Keys can't sign in until PLAN-061 S1 is merged |
| **The reset and link locks deadlock** | The reset locks the user before it uses the link. E18 is tested on real Postgres |
