# PLAN-061: MCP server

Implements: [SPEC-061](../06-specs/SPEC-061-mcp-server.md) · Status: **Ready** (accepted by the user, 2026-11-30, who then approved every slice ([rules](sessions/m6-coordination.md#rules))) · Date: 2026-11-30 · Milestone: **M6** · Decisions: [ADR-0033](../04-architecture/adr/0033-mcp-transport.md), [ADR-0012](../04-architecture/adr/0012-mcp-shape.md) · Depends on: PLAN-060 (each slice says which part). S5 needs M2's skip channel (PLAN-022). The M6 exit demo needs M3's cycles.

> **Owns:** `/mcp` and `/mcp/readonly`, the two tools, response sizes, and the retry rules of SPEC-061 §4.7. Branch per slice: `p061-sN-topic`.
>
> **Testing hold:** unit and property tests and private-team leak tests are written. New e2e, perf, smoke and other Postgres tests are held ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)), except `api-key-races.int.test.ts` (SPEC-060 Q11), which also covers AC-14's retry cases. Held rows are marked ⏸ in §5.
>
> **Working beside M2:** the rules at the top of [PLAN-060](PLAN-060-api-keys.md) apply here too.

---

## 1. Slices

### S0: Check the SDK · S (1 d) · no product code · ✅ Done 2026-11-30

- **What:** check `@modelcontextprotocol/server` against everything SPEC-061 §4.1 needs, in a throwaway folder outside the repo, using pnpm with install scripts turned off. **If any check fails, stop and revise the spec and ADR with the user. Don't build a partial workaround.**
- **Needs:** nothing, so it can run at any time.
- **Check:**
  1. Both generations work without sessions and answer only in JSON. Record the exact versions, and what happens without a version header.
  2. Required headers, status codes, error codes, `ttlMs` and `cacheScope`, against the MCP specification. Check what the four annotations mean in the MCP schema itself.
  3. What it logs and where, and what happens when a tool throws. Logging must go only through our logger.
  4. A request's cancel signal can be kept from reaching the executor.
  5. The official Fastify adapter or our own: which one allows the order of checks in §4.2, with checks 1–6 before the body is read? Choose one.
  6. Read the code of the package and its dependencies for outbound calls, including DNS and UDP, which the network guard can't see. List every package it adds, with its licence and exact version.
  7. Today's setup docs for Cursor and Claude Desktop. If one can't send a fixed header, leave it out of the guide.
- **Privacy:** use the sample servers and made-up data. Nothing from this project goes to an outside service.
- **Result:** a short report in [sessions/m6-coordination.md](sessions/m6-coordination.md), with the choices for the user to confirm before S2. Update the spec if a detail changes.
- **ACs:** none. It prepares AC-1, 5, 18 and 19.

> **As built (2026-11-30).** No product code. Checked with server and core 2.4.0, Fastify 5.12.8, Zod 4.6.7, pino 10.4.0 and Node 24.22.2.
>
> - **One requirement failed with the SDK's defaults:** answers to older clients and to `subscriptions/listen` are streams. Work stopped, and the user chose the fix (SPEC-061 Q9). The main session tested the whole fix by calling the SDK directly: 15 requests, with no streams, session ids or console output. **It wasn't tested inside Fastify, and progress tokens weren't covered.** S2 tests both.
> - **Packages:** the user chose the server package and our own adapter (Q10). Reading the packages' source found no network code that a server like ours would run. A test server's patched network functions recorded only local connections, but that can't see native calls.
> - **Versions:** 2026-07-28, 2025-11-25, 2025-06-18 and 2025-03-26. The SDK also lists 2024-11-05 and 2024-10-07, but Surface doesn't support the HTTP+SSE transport. S2 pins the exact list.
> - **For S2:** check `request.routeOptions.url` in `onRequest`. It is `undefined` for a trailing slash, a double slash, an encoded slash and other unmatched paths, but `/%6dcp` matches `/mcp`. `app.all()` leaves out methods such as `PROPFIND`, so use `addHttpMethod` as well. Map Fastify's body errors to SPEC-061 §4.2. Checks 1–6 work in `onRequest`, before the body is read. Use an exact `Origin` check of our own, because the SDK's check ignores the scheme and port. Never log the text from `onerror`.
> - **For S3 and S4:** check arguments in the handler (SPEC-061 §4.5), and never send a message before the result.
> - **Clients:** the documentation for all three describes sending a fixed header. No real client was tested. Claude Code's says it reports a rejected header as a failed connection, without trying OAuth. Cursor's and Claude Desktop's don't say what happens after a `401`. Claude Desktop needs the warning in Q11.

### S1: Safe retries · L (4 d)

- **What:** SPEC-061 §4.7 for the API: the input hash, and replays after access shrinks. **This fixes two problems that exist today** for signed-in users of `POST /api/ops`, and later for keys and MCP. It doesn't change sync replays.
- **Needs:** PLAN-060 S1 (`sessionOnly`) and S2 (`createOnlyFields`). It doesn't need MCP.
- **Migration:** nullable columns on `api_idempotency` for the input hash, the owner's role and the visible groups. Forward-only, agreed with the M2 coordinator first.
- **Where:** `apps/server/src/executor/idempotency.ts` (the claim, including taking over expired entries, and the pure comparison of access), `execute.ts` (the order of checks in §4.7), and `catalog.ts` (`resultOmitted` in the OpenAPI success schema, which must also allow an answer without `result`).
- **M2:** coordinate with the M2 slice that adds `skipped` to answers. **Agreed with the M2 coordinator (2026-11-30):** either slice can merge first, but neither starts while the other is changing that part of `execute.ts`. The order is agreed once the user has approved at least one of them. Whichever merges second rebases on the other and reruns both sets of tests. It also adds a test that an answer without a result never has `skipped`, and that one with a result always has the whole list, including replays with different `fields`. If M2's slice is second, M2 adds that test.
- **Tests:** first, a failing test of each problem: a reused id that loses a change, and a replay that returns a private team's data. Then `idempotency-rules.test.ts` (property, every case in every tier), the retry cases in `api-key-races.int.test.ts` (E16 and E17, plus a replay; whichever slice merges first creates this file, which is this one in the suggested order), and a first version of `mcp-leak.int.test.ts` for §5.2 item 5 through the executor.
- **ACs:** AC-14 except its size case (S4) and its MCP part, and AC-24 except `skipped` (S5). AC-15 item 5 for the executor. PLAN-060 AC-23's check that no password is hashed.

> **✅ Done 2026-12-16. As built:**
>
> - **Migration `0022_api_idempotency_safe_retries`:** three nullable columns on `api_idempotency` (`input_hash`, `owner_role`, `visible_groups`), no backfill. Built on main at `a625f864`, before M2's batch A (agreed with M2, which rebases over this).
> - **Where:** the pure rules are in `executor/idempotency-rules.ts`, the SQL in `executor/idempotency.ts` (`claim`, `accessToRecord`, `record`), and `execute.ts` calls `decideRepeat` on a claimed id and returns `accessChangedAnswer` before the create-only cut, `fields` and `skipped`. `ExecuteResult` has a success variant with `resultOmitted` and no `result`: callers that read `result` from a success must handle it (S4's MCP results).
> - **Groups from before and after the change (user's decision, 2026-12-01, "Save both"):** `accessToRecord` reads the caller's memberships and the public teams in the change's transaction, after the handler, and stores both sets together. This is one more query for each change sent with a `clientMutationId`.
> - **A replay reads the caller's access again, after the claim** (`replayAccess`, found in review). A retry waits in the claim while the first call runs, and its actor was built before that wait, so a removal or demotion committed meanwhile isn't in it. Only what both the actor and the database still allow counts, and a user who is missing or deactivated sees nothing.
> - **Access is compared by groups.** An issue that moved into a private team after the change doesn't count as lost access, so that replay still returns the issue as it was when the caller changed it. This follows SPEC-061 §4.7 as written.
> - **Tests:** `idempotency-rules.test.ts`, `idempotency-executor.test.ts` (the real executor, scripted connection), E16 and E17 in `api-key-races.int.test.ts`, and the first version of `mcp-leak.int.test.ts`. S6 adds the checks through MCP.
> - **Not covered:** sync replays are unchanged, and so is what a change may do with a reference to a team the caller loses while it waits for a lock.
> - **The full `pnpm check` has not run** (on hold until all work is finished, user 2026-12-16). Main has failing tests and lint of its own; this slice was compared with main test by test.

### S2: The endpoints and the switches · L (5 d) · ✅ Done 2026-12-23

- **What:** SPEC-061 §4.1–§4.3, the routing half of §4.8, and both switches. Both addresses accept requests from both generations. The tools come in S3 and S4, so `tools/list` is empty until then.
- **MCP stays off until S6.** Both switches start on, and the Settings page for the Admin switch comes in S6, so a release made partway through would otherwise turn MCP on. Until S6, both addresses always answer `404`, as when MCP is off, through **a code constant that only tests can override**. It isn't an environment variable or a setting. (Done in S6, 2026-12-25: the constant is removed.) S6 removes it, so releases never have to wait for M6's MCP slices.
- **Needs:** S0 (done, and the user confirmed its choices: SPEC-061 Q9–Q11) and PLAN-060 S4.
- **Where:**
  - New `apps/server/src/mcp/` (routes, the adapter, the server factory and error handling). Both routes are registered for every method, even when MCP is off. A boundary rule stops this folder importing the database, the repo layer or handlers.
  - `apps/server/src/auth/credential.ts`: both routes always skip the CSRF check, and only keys work there.
  - Executor step 3 checks the **read-only mark**. The server sets it from the matched route. Catalogs and suggestions follow it too.
  - `apiSettings.*` gains `mcpEnabled`, which writes `Workspace.mcpEnabled` through the repo, and `mcpAvailable`. Only the settings row and then the workspace row are locked, in that order.
  - Pin the SDK's exact version, and explain the new dependency in the change summary.
- **Tests:** `mcp-protocol.test.ts` (both generations through Fastify with the real SDK: every answer is JSON, including errors, requests with a progress token, `subscriptions/listen`, unknown methods and batches, and nothing is written to the console), `mcp-routes.test.ts` (every method and cookie case, with MCP on and off, and neighbouring checks that both fail; while the constant is in place, both addresses answer `404` by default), `api-settings-handlers.test.ts` (new), `mcp-readonly.test.ts` (property, every case in every tier), and the `/mcp` rows of PLAN-060's route and credential tests.
- **ACs:** AC-1 (except tool calls), 2, 3, 4, 13, 18 (the SDK's logs), 19, 23 (the executor rule and routes) and 25 (except the metrics). PLAN-060's AC-2 and AC-3 for both addresses.

> **✅ Done 2026-12-23. As built:**
>
> - **Dependency (user approved the download, 2026-12-23):** `@modelcontextprotocol/server` 2.4.0, pinned exactly in `apps/server/package.json`. It brings `@modelcontextprotocol/core` 2.4.0 and uses the Zod 4 Surface already has. Apache-2.0, no install scripts; the bundled MIT and BSD-3-Clause code is listed in SPEC-061 §4.1. Surface's own Fastify adapter is used, as chosen in S0.
> - **Where:** `apps/server/src/mcp/` has `routes.ts` (both addresses, every HTTP method Node accepts, checks 1–6 in `onRequest`, content type in `preParsing`), `adapter.ts` (what reaches the SDK and how each generation is served), `jsonrpc.ts` and `server.ts` (the server object, built fresh for each request, `tools` only with `listChanged: false`, `ttlMs: 300000`, `cacheScope: "private"`, the instructions). `.dependency-cruiser.cjs` has the rule `mcp-no-data-layer`: `src/mcp/` can't import `db`, `sync`, `handlers`, `files`, `jobs`, `mail`, `setup`, the executor's transaction and context, `pg` or `drizzle-orm`. The workspace switch is read through a function that `server.ts` passes in.
> - **Release constant:** `MCP_RELEASED = false` in `mcp/routes.ts`. Only the `released` field of `AppDeps.mcp` (used by tests) overrides it. Until S6 removes it, both addresses answer `404` NOT_FOUND on every method. **Removed in S6 (2026-12-25):** the two switches now decide.
> - **Credentials:** `credentialFor` gives both addresses `use: 'none'` when there is no `sfc_` key, so the cookie is never read and the CSRF hook always skips them. A key there makes the actor kind `mcp` (not `api`); `/mcp/readonly` also sets `ApiKeyScope.readOnly`. `KEY_ROUTES` matches any method for them (`methods: ['*']`).
> - **Read-only rule:** `keyOperationProblem` refuses every mutation to a read-only actor right after the session-only check, with "This is the read-only MCP address. Use /mcp to make changes." The catalog and suggestions use the same function, so they leave mutations out.
> - **Settings:** `apiSettings.get` adds `mcpEnabled` and `mcpAvailable` (from `ctx.mcpAvailable`, which the executor takes from `MCP_ENABLED`). `apiSettings.update` accepts `mcpEnabled`, locks the settings row, then (only when MCP changes) the workspace row with `FOR NO KEY UPDATE`, and writes `Workspace.mcpEnabled` through `ctx.repo.update`. One `api_settings.updated` audit line lists every setting that changed.
> - **Notifications are answered by the route, not the SDK:** every notification and every JSON-RPC response gets `202` with no body, so a cancel can't reach anything. The plan listed `notifications/initialized` as the one that reaches the SDK; with no sessions the answer is the same. Batches, other bodies that aren't one JSON-RPC message, and methods that aren't listed are also answered by the route.
> - **Deviations:** the settings handler tests are in `api-key-handlers.test.ts` (new `apiSettings` cases and a fake `workspace` table in `support/api-key-world.ts`), not a new `api-settings-handlers.test.ts`. The real-Postgres check of the MCP switch is one more case in `api-key-races.int.test.ts` (the file the user allowed). The web `ApiSettings` type isn't widened yet: S5 does that with the MCP section of Settings.
> - **Tests:** `mcp-routes.test.ts` (every check in order, 10 methods on both addresses, the Origin cases, cookies, neighbouring paths, headers, logs), `mcp-protocol.test.ts` (both generations with the real SDK, progress tokens, console and log capture), `mcp-readonly.test.ts` (property, every case in every tier, plus a mutation check: removing the rule fails 5 of 7), the `/mcp` rows of `api-key-credential.test.ts` and `api-key-routes.test.ts`, and a case in `packages/domain/src/permissions.test.ts`.
> - **Review (independent, 2026-12-23):** no blocker. Fixed: the route now catches anything the adapter throws, logs one fixed line and answers `500` in JSON-RPC (an SDK error can carry text the client sent); only Fastify's two JSON-body codes become `-32700`; tests prove checks 1–5 answer before a bad body or content type (not only check 6), and that the release constant is off by default. **AC-19:** the reviewer read the SDK server package's `dist` and found no `fetch`, `node:http`, `node:https`, `node:net` or WebSocket use, and the unit tests run under the network guard. **Not tested:** the setup guard's `503` for `/mcp` (`CLOSED_PREFIXES` in `setup/routes.ts` already lists it), and a real `POST /mcp/readonly` into an executor, because no tool exists yet (S4 adds it).
> - **Found on the way:** `api-key-handlers.test.ts` had a stale check since PLAN-060 S5 (it said `apiKey.create` has no `ui`); fixed here.
> - **Not covered:** metrics (S4), tools (S3, S4), the by-hand check that Claude Code reports a wrong key clearly (S6), and the full `pnpm check` (on hold). The whole server unit suite has the same 28 failures as `main` (view, label, purge, lock-order, sync-lint and key-scope files, from M2's work); `packages/operations` has the same 10. `pnpm lint:deps` is clean, and the new rule was checked by importing the database from `src/mcp/`.

### S3: `search_operations` · M (3 d) · ✅ Done 2026-12-23

- **What:** SPEC-061 §4.4: the search index, browsing, filters and the rate limit.
- **Needs:** S2.
- **Where:** `apps/server/src/mcp/search.ts`, and one executor method that takes from the query limit without running an operation.
- **MiniSearch:** use the version M2 pinned. If M2 hasn't added it yet, agree the exact version with the M2 coordinator and add it here.
- **Size:** search applies the size rule for its own answers here.
- **Tests:** `mcp-search.test.ts`, with the fixed set of at least 50 queries and the hidden-operations property (every case in every tier). `mcp-leak.int.test.ts` gains §5.2 item 2 (item 3 is the property above), and repeats the catalog check in `lifecycle-leak.int.test.ts` through MCP.
- **ACs:** AC-7, 8, 9, 17 (search), and 23 (search, browsing and suggestions). The search tool's parts of AC-1, 5 and 10, and AC-15 item 2.

> **✅ Done 2026-12-23. As built:**
>
> - **Dependency (user approved the download, 2026-12-23):** `minisearch` **7.3.0**, pinned exactly in `apps/server/package.json`. MIT, no dependencies, no install scripts. M2 hadn't added it, so this slice pins it: SPEC-023's browser code must use the same version.
> - **Where:** `apps/server/src/mcp/search.ts` is pure (no executor, database or clock). `tools.ts` registers `search_operations` and checks the arguments with Zod in the handler, as SPEC-061 §4.5 says; the SDK gets the real JSON Schema and a check that accepts everything. `Executor.takeQuery(actor)` is the new method that takes from the query limit without running anything.
> - **Hidden operations (AC-7):** the index is built over `executor.operations(actor)` only, so a hidden operation can't change a score, order or count. Indexes are cached by the set of names they hold (up to 64), not built once at start as the spec says: a key sees its own set. `domain` and `kind` are applied after ranking on that set.
> - **Ranking:** fields `name` ×4, `keywords` ×3, `summary` ×2, `description` ×1, input field names ×0.5; prefix and fuzzy (0.2); camelCase and dotted names are split; stop words and a crude stemmer; a small table of synonyms and phrases (for example "assign" → "assignee"); a bonus for names that cover the query words; deprecated operations rank at half. Ties go by name. **The synonym table was tuned on the fixed query set, so the 95% figure is partly fitted to it.** On the 60 queries: 55 are first, 59 are in the top 3 and all 60 are in the top 10.
> - **Size:** an answer is cut at 24 KB by dropping whole lowest-ranked entries, with `omitted: n`. A test keeps every operation's entry under 8 KB.
> - **Rate limit:** the search takes from the query limit **before** the arguments are checked, so a malformed call costs the same as a good one (E15). `RATE_LIMITED` carries `retryAfter`. `initialize`, `ping`, `tools/list` and `server/discover` take nothing.
> - **Deviations:** (1) on `/mcp/readonly` the `kind` argument accepts only `query` (asking for `mutation` is `INVALID_INPUT`), because nothing else can be listed there. (2) A non-object `arguments` value is refused by the SDK as JSON-RPC `-32602`, before the handler; wrong fields inside an object are `INVALID_INPUT`. (3) The tests live in `mcp-search.test.ts` (quality, browsing, limits, odd queries, the hidden-operations property with decoys the executor hides, the read-only property) and `mcp-search-tool.test.ts` (through `/mcp` and `/mcp/readonly` with the real SDK: tool list, arguments, rate limit, read-only, logs). The 60 queries are in `mcp-search-queries.ts`.
> - **Leak tests:** `mcp-leak.int.test.ts` gains §5.2 item 2 (the same answers whether or not the caller is in a private team, and no workspace value in any answer) and the lifecycle catalog check through search. Item 3 is the property test.
> - **Review (independent, 2026-12-23):** no blocker. Fixed: a unit test of `Executor.takeQuery` itself (`executor-take-query.test.ts`: the query bucket, per key, sessions and system exempt, shared with queries); the order "limit before arguments" is tested; every domain must have two fixed queries; tie order and the deprecated rank (E12) have tests; the browse cap of 100 now shows in `omitted`; the rate-limit message matches the executor's ("N s").
> - **Not covered:** AC-5's token budget (S4 adds the second tool; the search tool alone is under 600 tokens by a test), the by-hand client checks (S6), and the full `pnpm check` (on hold). The server unit suite has the same 28 failures as `main`.

### S4: `execute_operation` and response sizes · L (5 d) · ✅ Done 2026-12-23

- **What:** SPEC-061 §4.5 and §4.6 on both addresses: running operations, errors, size limits, instructions and metrics.
- **Needs:** S1 and S2. The release also needs S3, so that clients can find operations.
- **Where:** `apps/server/src/mcp/execute.ts` and `size.ts`. `size.ts` is pure and runs only after the executor returns.
- **Also check:** that `fields: ["version", "description.json"]` works with the largest description, using the real output schema.
- **Tests:** `mcp-execute.test.ts`, `mcp-size.test.ts` (property: any result, error and `maxKb`), and `mcp-leak.int.test.ts` for the remaining items on both addresses. A test checks that issue history and the event outbox store the key's id, and that comments store only the actor kind.
- **ACs:** AC-1 (tool calls), 5, 6, 10 (except skipped items), 11, 12, 14 (the size case, and through MCP), 15 (all except `skipped` in item 5), 16, 17, 18, 23 (execute) and 25 (metrics).

> **✅ Done 2026-12-23. As built:**
>
> - **Where:** `mcp/execute.ts` (the tool and `runExecute`, which tests call without the protocol), `mcp/size.ts` (pure), `mcp/metrics.ts`, and `mcp/tool-kit.ts` (the context, the one-text-block answer and the error shape that both tools share; moved out of `tools.ts`). No new dependency.
> - **The call:** arguments are checked with Zod in the handler (strict; `input` must be an object, and text that contains JSON gets a message that says so; `fields` up to 50 paths of 200 characters; `maxKb` 4–512, default 24; `clientMutationId` 1–200 characters, and **not in the read-only tool at all**, so sending it there is `INVALID_INPUT`). The call goes to `executor.execute` with the actor, `correlationId`, `fields` and `clientMutationId`, nothing else. The executor's answer is sent as it is, then sized.
> - **Annotations:** as §4.5 on `/mcp`; on `/mcp/readonly` `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false` (no `idempotentHint`).
> - **Size:** a query over the limit is `RESULT_TOO_LARGE` (`isError`, with `sizeKb` rounded up and `limitKb`; the message names `maxKb` only while 512 KB could help, and for `issue.get` points to `fields: ["version", "description.json"]` with `maxKb: 512`). A change over the limit stays `ok: true` with `resultOmitted: { reason: "too_large", sizeKb, hint }`, and keeps `lastSyncId`, `deprecation` and `replayed`. An error keeps `code`, `correlationId`, `retryAfter` and `operation`, cuts `message` at 1 KB of JSON text, and keeps `candidates` and then `issues` whole while they fit, with `candidatesOmitted` and `issuesOmitted`. An operation the key's catalog doesn't list is treated as a change, so a saved change can never become an error. `skipped` is not handled here (S5).
> - **Metrics:** `surface_mcp_requests_total{method,outcome}` and `surface_mcp_response_too_large_total{kind}`, every series shown at 0 from the start. Requests the route turns away before reading the body (bad key, MCP off, wrong method) aren't counted in the first one.
> - **Tests:** `mcp-execute.test.ts` (both addresses with the real SDK and a stub executor: AC-1, 6, 12, 14 for the tool, 16, 23), `mcp-size.test.ts` (property, every case in every tier; checked by breaking the 1 KB message cut and the limit test, which each failed a test; AC-10, and AC-11 with a 200 KB description of quotes, checked against `issue.get`'s real `fields` paths), `mcp-tools-snapshot.test.ts` (AC-5: snapshots under `test/__snapshots__/`, each address under 1,500 estimated tokens, instructions under 150 words), `mcp-logs.test.ts` (AC-18, and the metrics labels of AC-25), and `mcp-leak.int.test.ts` (items 1 and 4 on both addresses, with the real executor on Postgres: a private team's issue is worded as an unknown one, a limited key can't reach it, a hidden result has no size, and suggestions on the read-only address leave out mutations). Tests that expected one tool were updated.
> - **Review (independent, 2026-12-23):** one blocker, fixed: `fitError` could exceed the limit by up to 22 bytes when large candidates were cut and many small issues followed (a counter's bytes weren't reserved). It now builds the exact body and searches for the most candidates, then the most issues, that fit, so no counter can be forgotten; a property test with mixed item sizes and the reported case now cover it. Also fixed: the operation's kind is read before the call, and if sizing fails after a change was saved the answer is still `ok: true` with `resultOmitted` (never `INTERNAL`); an argument error (up to 50 bad `fields`) now fits `maxKb` too; a leak assertion that never ran now runs on a 30 KB description; the replay test uses a result that fits at 24 KB but not at 4 KB.
> - **Deviations:** (1) the new `RESULT_TOO_LARGE` isn't added to SPEC-003's `ERROR_CODES`, because only this layer makes it. (2) The test that a replay of a too-large change runs once uses a stub executor; the real claim in Postgres is covered by `api-key-races.int.test.ts` from S1. (3) AC-16's writes are tested where they happen (`issue-history-writer.test.ts`, `executor-stages.int.test.ts`); here a test checks the columns (history has the key's id, comments only the actor kind) and the actor kind reaching the executor.
> - **Not covered:** the by-hand timing (10 ms), the by-hand client checks (S6), `skipped` (S5), and the full `pnpm check` (on hold).

### S5: Skipped items in MCP · S (1 d) · ✅ Done 2026-12-25 (real-operation tests added; M2's bulk operations are on `main`)

- **What:** pass the executor's `skipped` list through MCP. If it doesn't fit, keep whole entries and add the totals. Leave it out of replays after access shrinks.
- **Needs:** S1, S4, and **M2's skip channel and bulk operations (PLAN-022) on `main`**. Don't add a separate channel.
- **Tests:** add skipped items to `mcp-size.test.ts`, `idempotency-rules.test.ts` and `mcp-leak.int.test.ts`, with M2's real bulk operations. Check E7, E20 and E21 here.
- **ACs:** finishes AC-10, 15 (item 5) and 24.

> **✅ Built 2026-12-24, real-operation tests added 2026-12-25. As built:**
>
> - **M2's skip channel is on `main`** (`ctx.skips`, `attachSkipped`, `restoreSkipped`): the executor already puts `skipped` inside `result`, keeps it whatever `fields` names, and leaves it out of a replay after access shrank. **No registered operation used it when this slice merged**, so it was tested with a stub executor and the size layer's own properties. M2's `issue.bulkUpdate`, `bulkDelete` and `bulkRestore` reached `main` on 2026-12-25 (see the note below).
> - **What changed:** `mcp/size.ts`. When a saved change is too large and its result holds `skipped`: if the result fits with no entry at all, it stays whole and the list is cut to as many whole entries as fit; otherwise the result is left out and `skipped` sits beside `resultOmitted`. Whenever any entry is left out, `skippedTotal` and `skippedOmitted` are added next to the list (in `result`, or at the top level beside `resultOmitted`). `/mcp`'s `execute_operation` description and the instructions say what `skipped`, `skippedTotal` and `skippedOmitted` mean (snapshots updated for `/mcp` only; the read-only address can't skip).
> - **Tests:** `mcp-size.test.ts` (a property over any list, message size, result size and `maxKb`: the answer fits, stays valid JSON, keeps a prefix of the entries, has exact counts, and a kept result is whole; the 250-entry case; E7), and `mcp-execute.test.ts` (through the tool, with `fields` that don't name `skipped`, E20).
> - **Real-operation tests, written 2026-12-25 (four tests in `mcp-leak.int.test.ts`, with `issue.bulkUpdate` on Postgres):** a hidden issue, a missing number in the hidden team and a reference in a team that doesn't exist at all are worded the same in `skipped` (same code and words, so probing team keys tells nothing), and the hidden issue's priority is unchanged; the entry's `issue` is the reference exactly as sent, and `skipped` stays whatever `fields` names (E20); a repeat after access shrank shows no result, no list and no count, for a member and for an Admin outside the team (E21). **They found a bug in M2's code:** `issue.bulkUpdate` failed on real Postgres, because `visibleIds` in `handlers/issues/access.ts` built `ANY(($1)::uuid[])` (SQLSTATE `22P02`) and every call answered `INTERNAL`. M2 fixed it as `55c5218f` (`sql.param`), and all 25 tests in the file then passed on Postgres. I had tried the same one-line change first and reverted it, because it is M2's code. Each test makes a real `api_keys` row, because a change by a key writes history that points at it. The fixed hint after access shrank says "Some items may have been skipped" for every operation that declares `skips`, so the tests check for the fields, not the word. **AC-15's "answers with and without skipped items are identical apart from `correlationId`" is checked at unit level only** (`idempotency-rules.test.ts`: the replay answer depends only on whether the operation declares `skips`), not on Postgres.
> - **Implementation choice (not in the spec, for the owner to confirm):** when the result fits without the list, the result is kept and the list is cut. The other order (leave the result out, keep more entries) keeps more of what can't be read again, because a query can re-read a result but nothing lists skipped items. A client can get the rest by repeating the call with the same `clientMutationId` and a larger `maxKb`. SPEC-061 §4.6 says only "as many whole entries as fit".

### S6: Settings, guide and demo · M (3 d) · ✅ Done 2026-12-25, with three gaps (the axe check; live-tab display not observed; no leak test through the HTTP route) and a rough timing check

- **What:** SPEC-061 §7 (the MCP section on the API page), `docs/ops/mcp.md`, and the demo.
- **Needs:** S3, S4, and PLAN-060 S5 and **S6**. Without 060 S6, a key would get one limit for the API and another for MCP. **It also needs S5 if M2's bulk operations are on `main`.**
- **Turn MCP on last:** once everything else in this slice works, remove S2's constant. From then on, the two switches decide.
- **The guide** covers Claude Code, and the other clients S0 confirmed. It includes the safety notes in SPEC-061 §3.1, and the warning about duplicates for keys that can only create (SPEC-060 §5.6).
- **By hand:** the live demo with Claude Code (AC-21), what it shows for a wrong key, and the two timings in §10. The demo sends test data to an AI provider, so **ask the user first and use only made-up data**.
- **Evals:** write about 30 tasks to run by hand before each release. They need the tester's own AI client, so they never run in CI. The target is at least 90%.
- **ACs:** AC-20, 21 (by hand). AC-22 waits for M3.

> **◐ Built 2026-12-24 (screen, guide, evals). Still to do: the demo and turning MCP on. As built:**
>
> - **Screen:** Settings → Workspace → API has an **MCP** section (`ApiSettingsScreen.tsx`): the switch (`apiSettings.update { mcpEnabled }`), both addresses from `window.location.origin` with **Copy** (the second labelled "Read-only address"), and the Claude Code example with `$SURFACE_API_KEY`. When `mcpAvailable` is false the switch is disabled, says "MCP is turned off in this server’s configuration.", and the addresses and example are hidden. The two switches on the page share one "saving" flag, so only one change is in flight. The logic is in `api-settings.ts` (`ApiSettingsFlow`, `mcpAddresses`, `claudeCodeExample`), and `ApiSettings` in the web client now has `mcpEnabled` and `mcpAvailable`.
> - **Guide:** `docs/ops/mcp.md` (safety notes of §3.1, the duplicates warning, errors, switches, metrics), linked from `docs/ops/api.md`. **The client documentation was not read again** (it needs network use that nobody approved yet), so the Claude Code command is the one in SPEC-061 §3.1, and Cursor and Claude Desktop are described as **not tested**, with no invented configuration.
> - **Evals:** `docs/ops/mcp-evals.md`, 30 tasks to run by hand, target 27 of 30, with the seed data they need. Never run in CI. The review found that four first drafts could not pass (there is no manual archive, no team-members query and no bulk update, and `issue.list` searches titles only); they were reworded to what the registry offers.
> - **Tests:** `apps/web/test/api-settings.test.tsx` (jsdom: loading, on, off, off in the configuration, a refused change shown once above the groups, the switch's accessible name, Copy and Copy failed). A refusal from either switch shows in one place above both groups, and the two older web test files updated for the new shape. `tsc`, `eslint` and `stylelint` are clean on `apps/web`.
> - **Not done:** the axe check of this screen (Storybook has stories for `packages/ui` only, as with PLAN-060 S5's screens; adding `axe-core` to `apps/web` needs a download the user declined on 2026-12-24); checking that the two addresses show live in an open browser tab (AC-21's "appear live as via MCP"); and a leak test that goes through the HTTP route with a real key (`mcp-leak.int.test.ts` calls the tools directly with a real executor and database, and `mcp-routes.test.ts` covers the route with fakes).
> - **MCP is on (2026-12-25):** `MCP_RELEASED`, the `released` field in `AppDeps.mcp` and the test override are gone, with the two tests that pinned the constant. `MCP_ENABLED` and the Admin switch decide. A test of the `MCP_ENABLED=false` `404` (AC-2 step 2) was already there. It merged after S5's real-operation tests passed, as the plan requires when M2's bulk operations are on `main`. **A release from now on has MCP on** (both switches default on).
> - **Demo by hand, 2026-12-25 (user approved it, with made-up data only), on the code of commit `1ec4bc81` (MCP on):** a throwaway local server (Postgres 17 container, `tsx`, workspace "Demo Co", team ENG, five made-up issues, two keys: full and Read) and Claude Code 2.1.358 (`claude -p`, non-interactive, model alias `sonnet`, only this server's tools allowed). One team (ENG), no private team, so it says nothing about private-team behaviour (the leak tests cover that). The container and server are gone and the key file is deleted.
>   - **Create and change:** with the full key on `/mcp`, Claude Code listed the two urgent bugs, created ENG-6 and moved ENG-1 to In Progress, in 6 tool calls. The database shows one `created` and one `updated` history row, each with actor `mcp` and the key's id. Nothing else changed (checked in the history table only).
>   - **Read-only key on `/mcp`:** the change was refused with "This API key needs the Write permission to run issue.update." ENG-3 stayed in Backlog. Search offered it no mutations.
>   - **`/mcp/readonly` with the full key:** refused with "This is the read-only MCP address. Use /mcp to make changes."
>   - **Wrong key:** Claude Code showed the server as failed with `AUTH_HEADER_REJECTED`, quoted Surface's message ("This API key isn't valid. Check it, or create a new one in Settings → Account → Security.") and **did not start an OAuth sign-in** ("OAuth fallback is disabled when headers.Authorization is set"). This was the open question in SPEC-061 §4.2. Interactive mode wasn't tried.
>   - **Logs:** the server log from the whole run holds no `sfc_` text.
> - **Timings by hand (§10), a rough check only:** one Mac, whole HTTP round trips including the key check, five issues, the full real catalog for a full-access key (the count wasn't recorded, so the "200 operations" condition isn't shown), and **results of a few KB, so the 24 KB case wasn't measured**. `search_operations`: 60 calls, median 3.5 ms, p95 (about the third-largest call) 7.3 ms. `execute_operation` against `POST /api/ops` for the same call, 25 alternating pairs each: `issue.get` median 7.7 vs 6.7 ms and p95 12.4 vs 11.3 ms; `issue.list` median 5.6 vs 4.6 ms and p95 7.6 vs 5.8 ms (the p95 is the second-largest of 25). So the MCP layer costs about 1 to 2 ms here. This is not the §10 measurement on a loaded server: repeat it with large results and the full catalog before calling the budgets met.

## 2. Order

```mermaid
flowchart LR
  S0[S0 check the SDK] --> S2[S2 endpoints + switches]
  K1[(060·S1 + S2)] --> S1[S1 safe retries]
  K4[(060·S4 bearer auth)] --> S2
  S2 --> S3[S3 search]
  S1 --> S4[S4 execute + sizes]
  S2 --> S4
  S4 --> S5[S5 skipped items]
  M2[(M2: skip channel)] --> S5
  S3 --> S6[S6 settings, guide, demo]
  S4 --> S6
  K5[(060·S5 screens, S6 limits)] --> S6
  S5 -. if M2's bulk operations are on main .-> S6
```

About **22 ideal days**. Suggested order across both plans, where `+` means in parallel: 060 S1 → 060 S2 + 060 S3a → 061 S1 + 060 S3b → 060 S4 → 060 S5 + 061 S2 → 061 S3 + 061 S4 → 061 S6. 061 S1 generates its migration only after 060 S3a is merged. Slices in parallel still agree who changes shared code first, such as `execute.ts` and, for 061 S3 and S4, `mcp/`. 061 S0 can run at any time before 061 S2. The slices that wait for M2 (060 S6 and S7, 061 S5) start once M2's code is on `main`. 060 S6 must merge before 061 S6. If M2's bulk operations reach `main` before 061 S6, 061 S5 must merge before 061 S6. If they arrive later, 061 S5 must merge before the next release. 060 S4 and S5 must be released together.

**M6 can't close until** 060 S7 and 061 S5 are done, import/export has its own spec and plan, the user has decided about webhooks, and M3's cycles allow the exit demo (AC-22).

## 3. Modules touched

`apps/server` (the new `mcp/` folder, executor, idempotency, auth, settings handlers, schema), `packages/operations` (the OpenAPI schema), `apps/web` (API settings), and docs. New server dependencies: the MCP SDK 2.4.0 with its `core` package (Q10), and MiniSearch if M2 hasn't added it. There are no new synced models or schema hash changes: `Workspace.mcpEnabled` already exists.

## 4. Migration & rollback

- One migration, in S1, which adds only nullable columns. **Ask the M2 coordinator before generating it**, and follow PLAN-060 §4's rules for migrations.
- **Migrations are forward-only.** After the upgrade, an older version refuses to start, so going back means restoring a backup ([PLAN-060 §4](PLAN-060-api-keys.md#4-migration--rollback)). A restore also brings back the saved retry data from that time, so a retry of a later change can run again, if the restore removed that change.
- **Several replicas:** until it is replaced, an older replica doesn't follow the new retry rules. Its new entries leave the new columns empty, so they count as entries from before the upgrade. Only an older replica still running 24 hours later could take over an expired new entry and leave its old values there. Replace every replica promptly, as upgrade.md says. S1's notes must tell operators this.
- After S6, MCP can be turned off with either switch, without going back to an older version. Changing `MCP_ENABLED` needs a restart.

## 5. Test plan (AC → test)

> ⏸ means held ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)). Paths are under `apps/server/test/` unless they say otherwise. If a name changes, the slice's "As built" note says so.

| AC               | Test                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-1             | `mcp-protocol.test.ts` (S2), `mcp-search-tool.test.ts` (S3; `execute_operation` in S4)                                                               |
| AC-2, AC-3, AC-4 | `mcp-routes.test.ts` (S2)                                                                                                                            |
| AC-5             | `mcp-tools-snapshot.test.ts`, with files in `__snapshots__/` (S4)                                                                                    |
| AC-6             | `mcp-execute.test.ts`, `pnpm lint:deps` (S4; the boundary rule in S2)                                                                                |
| AC-7             | `mcp-search.test.ts`, property, every case in every tier, and `mcp-search-tool.test.ts` (S3); API suggestions in PLAN-060 S1                         |
| AC-8, AC-9       | `mcp-search.test.ts` (S3)                                                                                                                            |
| AC-10            | `mcp-size.test.ts`, property (search in S3, S4; skipped items in S5)                                                                                 |
| AC-11            | `mcp-size.test.ts` (S4)                                                                                                                              |
| AC-12            | `mcp-execute.test.ts` (S4)                                                                                                                           |
| AC-13            | `mcp-routes.test.ts`, `api-key-handlers.test.ts` (S2; the real switch in `api-key-races.int.test.ts`)                                                |
| AC-14            | `idempotency-rules.test.ts` and `api-key-races.int.test.ts` (S1; the exception in SPEC-060 Q11); large results and MCP in `mcp-execute.test.ts` (S4) |
| AC-15            | `mcp-leak.int.test.ts`, leak (S1, S3, S4; skipped items in S5). Item 3: `mcp-search.test.ts` (S3)                                                    |
| AC-16            | `mcp-execute.test.ts` (S4)                                                                                                                           |
| AC-17            | `mcp-search-tool.test.ts` (S3), `mcp-execute.test.ts` (S4). Shared limits: PLAN-060 S6                                                               |
| AC-18            | `mcp-logs.test.ts` (the SDK in S2, tools in S4)                                                                                                      |
| AC-19            | The network guard during the MCP tests (S2), and the review of the SDK's code (S0)                                                                   |
| AC-20            | `apps/web/test/api-settings.test.tsx`, Storybook axe (S6)                                                                                            |
| AC-21            | ⏸ e2e. By hand (S6)                                                                                                                                  |
| AC-22            | ⏸ e2e. By hand, after M3                                                                                                                             |
| AC-23            | `mcp-readonly.test.ts`, property, every case in every tier (S2; search in S3, execute in S4)                                                         |
| AC-24            | `idempotency-rules.test.ts`, property, every case in every tier (S1; `skipped` in S5)                                                                |
| AC-25            | `mcp-routes.test.ts`, `mcp-protocol.test.ts` (S2; metrics in S4)                                                                                     |

Each slice runs only the tests it needs while it is being built, then `pnpm check` once. Slices with leak or race tests also run those. S1 runs the full `pnpm test:int` as well, because it changes the executor's retries and adds a migration.

## 6. Risks & mitigations

| Risk                                                | Mitigation                                                                                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **The SDK can't do what the spec needs**            | S0 comes before any MCP code. If it fails, stop and revise the spec                                                                             |
| **A saved change looks like a failure, or is lost** | Sizes are handled after the executor returns. Property tests cover sizes and retries, and S1 starts with a failing test                         |
| **A replay leaks private-team data**                | Access is compared in one pure function, with a property test and a Postgres leak test. An answer without a result skips `fields` and `skipped` |
| **A release turns MCP on before it is ready**       | Both addresses answered `404` until S6 removed the constant (2026-12-25), after S5's real-operation tests passed. By-hand demo done, with limits (see S6)                                                               |
| **A change runs through `/mcp/readonly`**           | The executor refuses it, using a mark set from the matched route. A property test covers any key, input and headers                             |
| **Search finds the wrong operation**                | The fixed set of queries runs in the gate, and each new operation adds its own                                                                  |
| **Issue text tricks an AI client**                  | Key limits, session-only operations and the read-only address limit the damage. The guide explains what risk remains                            |
| **M2 and M6 change the same code**                  | M2's limiter and skip channel merge first. The slices that need them wait, and the M2 coordinator is asked before each migration                |
