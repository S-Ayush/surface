# Surface MCP Server: Design (structured search + execute)

Status: **Draft v0.2**  ·  Date: 2026-11-06  ·  Milestone: M6  ·  Related: VISION D10, ADR-0011 (Operation Registry), [SPEC-061](../06-specs/SPEC-061-mcp-server.md), [SPEC-060](../06-specs/SPEC-060-api-keys.md), [ADR-0012](adr/0012-mcp-shape.md), [ADR-0033](adr/0033-mcp-transport.md)

*Changed 2026-11-30 (M2 acceptance gate, SPEC-022 §12): §4's `issue.bulkUpdate` example and §5 rule 2 follow SPEC-022's operations (a patch per issue, `updated` and `skipped`); `issue.groupBy` also groups by team (SPEC-021). Nothing here is built before M6.*

*Changed 2026-11-30 (M6 acceptance gate, SPEC-061 §12 and SPEC-060 §12; **not built yet**; [ADR-0033](adr/0033-mcp-transport.md), [ADR-0032](adr/0032-api-keys.md)): the build rules are in [SPEC-061](../06-specs/SPEC-061-mcp-server.md), and where this document differs, the spec wins. Changed below: the tools' inputs, outputs, errors, sizes and browsing (§3), the key permissions, attribution and size rules (§6), the real name of the environment switch (§7), and how the tests and evals run (§8, §9). The M2 changes above stay.*

> v0.2 replaces the code-execution (Cloudflare "Code Mode") approach from v0.1 with a **structured, sandbox-free** design. The AI sends only JSON; it never sends code.

---

## 1. Goal

Let a team's own AI clients (Claude Code, Cursor, Claude Desktop, and others) read and change Surface data through MCP:

- **Exactly two tools**, `search_operations` and `execute_operation`, so the context cost stays small and constant however many operations Surface grows to.
- **Progressive discovery:** the model looks up only the operations it needs.
- **No sandbox:** the model never sends code, only an operation name plus JSON input.
- **Same rules as the UI:** same permissions, validation, history, and live sync to every open client.

### Why not one MCP tool per operation?
Surface will have about 100+ operations. Listing each one as an MCP tool would put thousands of tokens of schemas into every conversation and make tool selection worse.

### Why not code execution (v0.1)?
Surface's catalog is around 100 operations, not thousands. A sandbox adds security exposure, ops work, and failure modes, and buys little at this size. We get most of its benefit by designing **task-sized operations** (§5).

---

## 2. Architecture

```
 AI client (Claude Code / Cursor)
        │  MCP Streamable HTTP · Authorization: Bearer sfc_<api key>
        ▼
 ┌──────────────────── surface-server (Docker) ───────────────────────┐
 │  /mcp handler                                                       │
 │   ├─ authenticate API key → actor (user) + scopes                   │
 │   ├─ search_operations ─► Catalog index (in-memory, MiniSearch)     │
 │   └─ execute_operation ─► Operation Registry                        │
 │                              ├─ scope + permission check            │
 │                              ├─ input validation (Zod)              │
 │                              ├─ reference resolution (ENG-123, me…) │
 │                              └─ handler → same transaction path     │
 │                                           as the web app            │
 │                                              ▼                      │
 │                     Postgres ─► lastSyncId ─► WebSocket deltas → all clients
 └─────────────────────────────────────────────────────────────────────┘
```

### 2.1 The Operation Registry (ADR-0011): the single source of truth
Every action in Surface is declared once:

```ts
defineOperation({
  name: "issue.update",
  kind: "mutation",                         // "query" | "mutation"
  domain: "issue",
  summary: "Update fields of an issue",
  description: "Change status, priority, assignee, labels, cycle, project, estimate, or title of one issue.",
  keywords: ["move", "assign", "reprioritize", "change status", "set cycle"],
  input: z.object({
    id: IssueRef,                           // "ENG-123" or UUID
    status: z.string().optional(),          // status name, e.g. "In Progress"
    priority: Priority.optional(),
    assignee: UserRef.optional(),           // email, display name, or "me"
    cycle: CycleRef.optional(),             // "current" | "next" | cycle number | UUID | null
    // ...
  }),
  output: IssueSchema,
  permission: "team:member",
  destructive: false,
  examples: [{ id: "ENG-123", cycle: "current", priority: "high" }],
  handler: async (ctx, input) => { /* ... */ },
});
```

The same registry generates the web client's mutations, the `Cmd+K` commands, the internal API (`POST /api/ops/:name` plus a generated OpenAPI doc), and both MCP tools. MCP is therefore a thin layer that cannot drift from the product.

---

## 3. The two tools

### 3.1 `search_operations`
Find which operations can do a task and how to call them.

**Input**
```json
{
  "query": "move issue to a cycle",   // required, natural language or keywords
  "domain": "issue",                  // optional filter: issue | cycle | project | team | view | ...
  "kind": "mutation",                 // optional: query | mutation
  "limit": 5                          // optional, default 5, max 10
}
```

**Output** (top matches, each self-contained enough to call directly)
```json
{
  "operations": [
    {
      "name": "issue.update",
      "kind": "mutation",
      "summary": "Update fields of an issue",
      "input": {
        "id":       { "type": "string", "required": true, "description": "Issue identifier, e.g. ENG-123" },
        "cycle":    { "type": "string|number|null", "description": "'current', 'next', cycle number, or null to remove" },
        "priority": { "enum": ["none","urgent","high","medium","low"] }
      },
      "example": { "id": "ENG-123", "cycle": "current" },
      "destructive": false
    },
    { "name": "issue.bulkUpdate", "...": "..." }
  ]
}
```

**How search works (no LLM, no external calls)**
- An in-memory **MiniSearch** index is built at boot from the registry. It indexes `name`, `summary`, `description`, `keywords`, and field names.
- Ranking uses fuzzy matching plus prefix matching, with boosts on `name` and `keywords`.
- The schema is rendered in a **compact form** (flat field map, enums inline, no deep JSON Schema noise) to keep responses small.
- An empty `query` with a `domain` returns just the list of operation names in that domain, which is useful for browsing.
- MCP annotation: `readOnlyHint: true`.
- *Changed 2026-11-30 (SPEC-061 §4.4, M6 gate; not built yet):* each result also has `description` and, when set, `deprecated`. `input` is the compact schema of `GET /api/ops`, and `example` is the first example. An empty `query` without a `domain` lists the domains the key can use, with how many operations each has. An empty `query` with a `domain` lists up to 100 operations of it, as names and summaries. Search finds only what `executor.operations(actor)` returns: no session-only operations, nothing the key has no permission for, and no mutations on `/mcp/readonly`. No match returns an empty list with a `hint`, not an error. The answer has its own 24 KB limit, and the lowest-ranked operations are left out whole with `omitted: n`.

### 3.2 `execute_operation`
Run one operation.

**Input**
```json
{
  "operation": "issue.update",
  "input": { "id": "ENG-123", "cycle": "current" },
  "fields": ["identifier", "title", "cycle.name"],    // optional: trim the response
  "clientMutationId": "c1a2…"                         // optional: idempotency for retries
}
```

*Changed 2026-11-30 (SPEC-061 §4.5, §4.7, M6 gate; not built yet):* `input` is an object (JSON inside a string is refused). `clientMutationId` is a new UUID for each change, reused only to retry exactly the same call. The same id with different input is `INVALID_INPUT` and nothing runs. `maxKb` (4–512, default 24) raises the response limit.

**Output**
```json
{ "ok": true, "result": { "identifier": "ENG-123", "title": "Fix login redirect", "cycle": { "name": "Cycle 14" } } }
```

**Error output** (written so the model can correct itself)
```json
{ "ok": false,
  "error": { "code": "INVALID_INPUT", "operation": "issue.update",
             "message": "Unknown status 'Doing' for team ENG.",
             "hint": "Valid statuses: Backlog, Todo, In Progress, In Review, Done, Canceled" } }
```
Error codes: `UNKNOWN_OPERATION` (with nearest-match suggestions), `INVALID_INPUT`, `NOT_FOUND`, `FORBIDDEN`, `CONFLICT`, `RATE_LIMITED`.

*Changed 2026-11-30 (SPEC-061 §4.5, §4.6, M6 gate; not built yet):* an executor error is a tool result with `isError: true` and SPEC-003's error exactly (`issues`, `candidates`, `retryAfter` and `correlationId` included). Invalid tool arguments are `INVALID_INPUT`, and an unexpected error is `INTERNAL` with a correlation id only. A new code, `RESULT_TOO_LARGE`, is used only in MCP tool results. Suggestions name only operations the key can search. `replayed` is in the body of a replay. Answers are one text block of compact JSON, with no `outputSchema`.

MCP annotations: `readOnlyHint: false`, `destructiveHint: true` (conservative, because it can run mutations). *Changed 2026-11-30 (SPEC-061 §4.8, M6 gate; not built yet):* on `/mcp/readonly` the annotations are `readOnlyHint: true` and `destructiveHint: false`.

---

## 4. Typical flow

> User: *"Move my started high-priority ENG issues into the current cycle."*

1. `search_operations({ query: "list issues with filters" })` → `issue.list`
2. `search_operations({ query: "update many issues cycle" })` → `issue.bulkUpdate`
3. `execute_operation({ operation: "issue.list", input: { team: "ENG", assignee: "me", statusCategory: "started", priority: ["urgent","high"] }, fields: ["identifier"] })`
4. `execute_operation({ operation: "issue.bulkUpdate", input: { updates: [{ issue: "ENG-12", cycle: "current" }, { issue: "ENG-40", cycle: "current" }] } })`. The input is `{updates: [{issue, …fields}]}`, one patch per issue (not `{ids: […], …}`), and the output has `updated` and `skipped` (the issues that were left out, each with the reason; SPEC-022 §6.1). *(`cycle` arrives with M3; M2's bulk fields are status, priority, assignee, estimate, due date, labels and `position`.)*

Clients usually cache what they found, so later tasks skip the `search_operations` step.

---

## 5. Operation design rules (what makes two tools enough)

Because the model cannot chain or filter in code, **operations must be task-sized**. These rules apply to every operation in the registry:

1. **Human-friendly references everywhere:** `ENG-123`, team keys, emails or display names, `"me"`, `"current"`/`"next"` for cycles, and status names. The model should rarely need a lookup call to find an ID.
2. **Bulk variants for common mutations:** `issue.bulkUpdate`, `issue.bulkDelete`, `issue.bulkRestore` (a patch or ref per issue, at most 250 per call, with `updated` and `skipped` in the output; SPEC-022, [ADR-0029](adr/0029-bulk-issue-operations.md)), `issue.bulkCreate` (e.g. sub-issues from a list).
3. **Rich server-side filters on every `*.list`:** the same filter model the UI uses for views, plus `limit` (default 25, max 100), a `cursor`, and `orderBy`.
4. **`fields` trimming on every output,** with dot-paths for nested fields (`cycle.name`).
5. **Aggregate queries for common questions:** `issue.count`, `issue.groupBy` (by status, assignee, priority, label, team), `cycle.progress`, `project.progress`. These keep answers small.
6. **Every operation has `keywords` and at least one `example`.** CI fails if either is missing.
7. **Outputs stay small by default:** list items return a compact summary shape, and full detail needs an explicit `*.get`.

---

## 6. Security & permissions

- **Auth:** a personal API key (`Authorization: Bearer sfc_…`), created in Settings → API. The scope is **read** or **read-write**, and optionally limited to certain teams. (MCP OAuth may come *later*.) *Changed 2026-11-30 (SPEC-060 §3.1, §5.6, SPEC-061 §4.2, M6 gate; not built yet):* keys are created in **Settings → Account → Security**. A key's scope is its **permissions** (full access, or a selection of Read, Write, Admin, Create issues and Create comments). Only an API key works on `/mcp`: cookies are ignored. Browsers get no CORS headers, and a request with an `Origin` that isn't `SURFACE_URL`'s is refused.
- **Same authorisation as the UI:** private-team data is invisible unless the key owner is a member. `search_operations` hides operations the key can never call; for example, a read key sees no mutations. *Changed 2026-11-30 (SPEC-061 §4.8, M6 gate; not built yet):* `/mcp/readonly` shows only queries, even for a key that can make changes. Session-only operations (SPEC-060 §5.2) are never shown or run through MCP.
- **Destructive operations** (`*.delete`, `team.archive`…) are blocked unless the key has the `allow-destructive` flag. Deletes are soft deletes that can be restored for 30 days; `issue.purge` deletes permanently (Admin only, SPEC-015) and is destructive.
- **Attribution:** every change made through MCP appears in issue history and the audit log as *"<user> via MCP (key name)"*. *Changed 2026-11-30 (SPEC-060 §6.2, Q7, M6 gate; not built yet):* it is *"<user> via MCP"*, without the key's name, which belongs to its owner.
- **Rate limits** apply per key, on calls per minute and mutations per minute.
- **Size limit:** responses are capped at about 24 KB, and a truncated response says how to narrow it (`fields`, `limit`, filters). *Changed 2026-11-30 (SPEC-061 §4.6, Q2, M6 gate; not built yet):* responses are **never shortened**. The limit is 24 KB by default and `maxKb` raises it to 512. A query that is too large is `RESULT_TOO_LARGE`. A change that was saved is still `ok: true`, with `resultOmitted` in place of the result. No text and no list item is cut.
- **No secrets are exposable:** sensitive model fields are marked at the schema level and can never appear in outputs.

---

## 7. Transport & configuration

- **Endpoint:** `https://<surface-host>/mcp` (MCP Streamable HTTP), served by the same container. No extra service is needed.
- **Feature flag:** `MCP_ENABLED` in `.env` (default `true`). Admins can disable it workspace-wide. *Changed 2026-11-30 (SPEC-061 §3.3, M6 gate; not built yet):* this document used to name the variable `SURFACE_MCP_ENABLED`. Off means `/mcp` and `/mcp/readonly` answer `404`. The Admin's workspace switch is separate, and both must be on.
- **Client setup** is documented with copy-paste config for Claude Code, Cursor, and Claude Desktop.
- AI clients must be able to reach the Surface host (LAN or VPN). Surface makes **no outbound calls**.

---

## 8. Testing

| Layer | Tests |
|---|---|
| Registry lint | Every operation has a summary, description, keywords, an example, a permission, and schemas |
| Search quality | A golden set of queries maps to the expected top-3 operations (e.g. "assign to me" → `issue.update`). *Changed 2026-11-30 (SPEC-061 AC-8, M6 gate; not built yet):* at least 50 queries, with the expected operation in the top 3 for at least 95% of them and in the top 10 for all |
| Contract | Each operation's examples validate and run against a seeded DB |
| Authz | A matrix of key scope × private team × operation |
| **Agent evals** | About 30 natural-language tasks run through a real MCP client. Track success rate, number of tool calls, and tokens. *Changed 2026-11-30 (SPEC-061 Q4, M6 gate; not built yet):* run by hand before each release, on test data, with the tester's own AI client. The results go in the release notes. |

---

## 9. Rollout

1. **M0–M1:** build the Operation Registry. Every feature registers its operations, with keywords and examples, from day one.
2. **M6:** internal API (`/api/ops/:name`) and API keys, then `search_operations`, then `execute_operation` with read-only keys, then read-write keys, then destructive operations. *Changed 2026-11-30 (SPEC-060 §5.6, SPEC-061, M6 gate; not built yet):* keys have permissions instead, and the order is in [PLAN-060](../07-plans/PLAN-060-api-keys.md) and [PLAN-061](../07-plans/PLAN-061-mcp-server.md).
3. Agent evals run in CI for releases. *Changed 2026-11-30 (SPEC-061 Q4, M6 gate; not built yet):* they run by hand before each release, not in CI, because CI makes no outbound calls.

## 10. Future extension (non-breaking)

- **`select` (JMESPath)** on `execute_operation`, for server-side filtering and reshaping of results. It is non-Turing-complete, so no sandbox is needed. Add it only if evals show responses getting too large.
- **`dryRun: true`**, to validate a mutation and preview its effects without committing.
- **MCP resources** (`surface://issue/ENG-123`) for read-only context attachments.
