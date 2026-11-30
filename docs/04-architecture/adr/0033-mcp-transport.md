# ADR-0033: MCP transport, complete results and safe retries

Status: **Accepted** (2026-11-30, M6 acceptance gate, with SPEC-061) · Date: 2026-11-30 · Builds on [ADR-0012](0012-mcp-shape.md), [ADR-0029](0029-bulk-issue-operations.md) and [ADR-0032](0032-api-keys.md); no ADR is superseded.

## Context
ADR-0012 chose two tools, `search_operations` and `execute_operation`, that use the normal executor. It left the protocol details open. Three things had to be settled:

- **The protocol changed.** The 2026-07-28 revision of MCP has no sessions and no `initialize` handshake. A client that only knows the older handshake fails against a server that supports only the new revision.
- **Shortened results can destroy data.** The first design shortened large responses. A description can be 200 KB, and an AI client could save a shortened one over the original. `baseVersion` doesn't prevent that.
- **Retries weren't safe.** When this was written, a `clientMutationId` reused with different input returned the first call's result, and the second change was silently lost. A replay also returned its stored result after the caller had lost access, which could include private-team data. Both problems were already in the API, and MCP clients are likely to retry more.

Full design: [SPEC-061](../../06-specs/SPEC-061-mcp-server.md).

## Options
1. **Protocol and library.** (a) Both generations without sessions, using the official TypeScript SDK v2 (chosen). (b) Only 2026-07-28, which older clients can't use. (c) Our own implementation, which would have to keep up with a changing protocol.
2. **Large results.** (a) 24 KB by default, up to 512 KB on request, and never shortened (chosen). (b) Always 24 KB, so long descriptions can't be read. (c) Shortened results.
3. **A reused id with different input.** (a) Refuse it (chosen). (b) Only tell clients to use UUIDs, so a mistake still loses a change.
4. **A replay after access shrinks.** (a) Leave out the stored result (chosen). (b) Accept the leak for 24 hours.

## Decision
On 2026-11-30 the user decided Q1 to Q8 (SPEC-061 §11) and accepted SPEC-061. **Only the points marked with a Q number are the user's separate decisions.** The rest is the design in the spec they accepted. Section numbers below refer to SPEC-061.

- **Transport.** `/mcp` supports both generations without sessions, using the official SDK v2 (Q1), and always answers in JSON, never as a stream. It uses `@modelcontextprotocol/server`, and not `@modelcontextprotocol/node`, which depends on Hono. The first plan slice chooses between the official Fastify adapter and a small one of our own. **It checks the SDK before anything is built on it.** If the SDK can't do what SPEC-061 §4.1 needs, work stops and the spec is revised.
- **Authentication.** Only an API key works, and cookies are never read. The server checks `Origin` itself, because the SDK's handler doesn't. Surface sends no CORS headers. Both MCP routes are registered for every HTTP method, even when MCP is off, so a request never reaches the web app's not-found handling (§4.2).
- **Switches.** `MCP_ENABLED` and the existing synced field `Workspace.mcpEnabled` must both be on. MCP is on by default (Q3). No new synced field is added (§3.3).
- **Logging.** The SDK logs only through pino, and never logs bodies, arguments, results or tokens. Each tool handler catches its own errors, so their text never reaches the client (§4.1).
- **Complete results.** Size limits apply only in the MCP layer, after the executor returns. Nothing inside a result is shortened, and the limits are 24 KB by default and up to 512 KB (Q2). A query that is too large is an error. **A saved change is never reported as a failure:** if its result is too large, the answer is `ok: true` with `resultOmitted`. If skipped items don't all fit, as many whole entries as possible are kept, with `skippedTotal` and `skippedOmitted` (§4.6).
- **Read-only address.** `/mcp/readonly` is a separate route, as Linear has (Q7). The server marks the actor as read-only from the matched route, and the executor refuses every mutation, whatever the key allows (§4.8).
- **Reused ids.** The executor stores a SHA-256 hash of the validated input. The same id with different input is `INVALID_INPUT`, and nothing runs (Q6). Session-only operations store no hash, because their input can hold a password and a fast hash of one must never be stored (§4.7).
- **Replays after access shrinks.** Each entry stores the owner's role and `visibleGroups` after key narrowing, which include public teams. If any of those groups is gone, or the owner is no longer an Admin, the answer is `ok: true` with `resultOmitted` and a fixed hint, and nothing runs again. **The result, `lastSyncId`, and the `skipped` list and its count are left out** (Q5, Q8). ADR-0029 allows a later spec to define such an answer (§4.7).
- **Scope.** Both retry rules apply to the API and MCP. Sync replays by `seq` don't change.
- **Evals.** The roughly 30 agent tasks are run by hand before each release, not in CI (Q4). Surface and its tests make no outbound calls.

## Known limits
- Losing access to an unrelated team also hides a replay's result. The client then has to look up what it created.
- Entries stored before the upgrade have no hash, role or groups. Until they expire (24 hours), their input isn't compared, and their replays leave out the result.
- JSON-RPC escapes the text again, so responses are larger on the wire than the limit. Clients may have their own limits, which weren't checked.
- Clients may ask for confirmation even for queries on `/mcp`, because `execute_operation` is always marked as able to make changes.
- The server instructions tell clients to treat issue text as data. That guides the client but isn't a security control. Permissions and key limits are.
- **Nothing had been built or run when this ADR was written.** The SDK's behaviour comes from its docs, and package details from npm. The first slice checks them.

## Consequences
+ Older and newer clients can connect, and any replica can answer any request.
+ An AI client never gets a shortened description that it could save over the original, and never sees a saved change as a failure.
+ API clients also get the retry fixes.
− There is one new server dependency with its `core` package, and possibly the official Fastify adapter. SPEC-023 also uses MiniSearch, so whichever slice adds it first pins the version.
− `api_idempotency` gains nullable columns. SPEC-003's "byte-identical" replay rule gains an exception, and its OpenAPI success schema gains `resultOmitted`.
− Scripts that reuse a `clientMutationId` for different changes now get an error instead of a false success.
− Reading a long description takes a larger `maxKb`, and sometimes a choice of `fields`.
