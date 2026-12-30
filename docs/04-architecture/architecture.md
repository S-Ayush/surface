# Surface: System Architecture

Status: **Draft v0.2** · Date: 2026-11-30 (changes in §11) · Inputs: [VISION](../01-vision/VISION.md), [PRD](../02-product/PRD.md), [domain](../03-domain/domain-model.md)
Companion docs: [`sync-protocol.md`](sync-protocol.md) · [`mcp-design.md`](mcp-design.md) · [`adr/`](adr/)

---

## 1. Architecture at a glance

Surface is a **local-first web app** with one **authoritative server**:

- **The client** holds a replica of what the user works on: all **metadata** eagerly, except issues, which load per team (the user's teams up front, other teams on demand, never archived or deleted ones; [ADR-0020](adr/0020-partial-issue-sync.md)), and heavy **content** (descriptions, comments, history, document bodies) loaded on demand and cached. The UI reads only from the in-memory store, so interactions never wait on the network.
- **Every change is an operation** from the Operation Registry. The client applies it optimistically and sends it to the server. The server runs it authoritatively, commits it to Postgres with a global `lastSyncId`, and broadcasts the resulting row changes (**deltas**) over WebSocket to every client that can see them.
- **One container plus Postgres** on a Linux VM. No other services are required.

```mermaid
flowchart LR
  subgraph Clients
    B1[Browser tab<br/>React + MobX store<br/>IndexedDB replica]
    B2[Browser tab]
    AI[AI client<br/>Claude Code / Cursor]
  end
  subgraph VM["Linux VM (Docker)"]
    RP[Reverse proxy<br/>Caddy · TLS<br/>optional]
    subgraph APP["surface (single image)"]
      HTTP[HTTP API<br/>Fastify]
      WS[Sync hub<br/>WebSocket]
      MCP[/mcp/]
      OPS[Operation Registry<br/>+ handlers]
      JOBS[Job worker<br/>pg-boss]
    end
    PG[(PostgreSQL)]
    VOL[(Volumes:<br/>uploads · backups)]
  end
  SMTP[(SMTP<br/>optional)]

  B1 & B2 -- HTTPS + WSS --> RP --> HTTP & WS
  AI -- MCP over HTTPS --> RP --> MCP
  HTTP & MCP --> OPS --> PG
  PG -- LISTEN/NOTIFY --> WS
  JOBS --> PG
  JOBS --> SMTP
  JOBS --> VOL
  HTTP --> VOL
```

---

## 2. Technology stack

| Concern | Choice | ADR |
|---|---|---|
| Language | TypeScript everywhere, strict mode | [0001](adr/0001-monorepo-typescript.md) |
| Repo | pnpm workspaces + Turborepo | 0001 |
| Runtime (server) | Node.js LTS (24.x) | 0001 |
| HTTP / WebSocket | Fastify + `@fastify/websocket` | [0005](adr/0005-api-surface.md) |
| Database | PostgreSQL 17+ | [0006](adr/0006-postgres-drizzle.md) |
| DB access & migrations | Drizzle ORM + drizzle-kit (raw SQL for the sync hot path) | 0006 |
| Validation & schemas | Zod (shared between client and server, exported to JSON Schema) | [0011](adr/0011-operation-registry.md) |
| Sync | Custom engine (this repo) | [0002](adr/0002-sync-strategy.md) |
| Client state | MobX observable object graph | [0003](adr/0003-client-state-mobx.md) |
| Web app | React 19 + Vite, TanStack Router, TanStack Virtual, Radix primitives, CSS Modules + CSS-variable tokens | [0004](adr/0004-web-stack.md) |
| Rich text | TipTap (ProseMirror), stored as JSON | [0009](adr/0009-editor-tiptap.md) |
| Search | Client (M2): MiniSearch in a Web Worker over the held issues, people, teams, views and labels. Server (M2): Postgres FTS (`english`) + `pg_trgm`, behind `issue.search`. MCP operations: MiniSearch. | [0031](adr/0031-search-partial-replica.md) (supersedes [0008](adr/0008-search.md)) |
| Background jobs | pg-boss (runs on Postgres), hyphenated queue names | [0010](adr/0010-jobs-pg-boss.md), [0024](adr/0024-job-queues.md) |
| Auth | Sessions in Postgres, argon2id, HTTP-only cookies, SMTP via Nodemailer | [0007](adr/0007-auth.md) |
| Files | Local volume behind a `BlobStore` interface, streaming, issue-owned, previews by a job | [0021](adr/0021-issue-files.md) (supersedes 0014) |
| MCP | Two structured tools on the official MCP TypeScript SDK. *Changed 2026-11-30 (SPEC-061 §4.1, M6 gate; not built yet):* SDK v2 (`@modelcontextprotocol/server`), both protocol generations from one endpoint without sessions, JSON answers only, API keys only | [0012](adr/0012-mcp-shape.md), [0033](adr/0033-mcp-transport.md) |
| Packaging | One Docker image, `docker-compose.yml` (app + db), optional Caddy | [0013](adr/0013-deployment-docker.md) |
| Logs / metrics | pino (JSON to stdout), optional Prometheus `/metrics` | 0013 |
| Tests | Vitest, fast-check (property tests), Playwright (e2e + perf) | §9 |

---

## 3. Monorepo layout

```
surface/
├─ apps/
│  ├─ web/                 React SPA (served as static files by the server)
│  └─ server/              Fastify: HTTP API, sync hub, MCP, auth, jobs, operation handlers
├─ packages/
│  ├─ domain/              Entity types, enums, invariants, filter engine, fractional indexing
│  ├─ operations/          Operation definitions (name, schemas, permission, keywords, examples,
│  │                       optimistic() for the client), shared by client and server
│  ├─ sync-client/         IndexedDB store, MobX object pool, mutation queue, rebase, WS client
│  ├─ sync-react/          React hooks over the sync store, and the sync inspector (ADR-0017)
│  ├─ sync-protocol/       Wire types (bootstrap frames, delta packets, mutation batches) + codecs
│  ├─ ui/                  Design system components and tokens
│  ├─ editor/              TipTap config, extensions (mentions, issue chips), JSON ↔ text
│  └─ config/              tsconfig, eslint, vitest presets
├─ docker/                 Dockerfile, compose files, Caddyfile example
└─ docs/
```

**Dependency rule:** `domain` ← `operations` ← (`sync-client`, `apps/server`). `sync-react` depends on `sync-client`, `ui` and `domain` (ADR-0017). `apps/web` depends on `sync-client`, `sync-react`, `ui`, and `editor`. The server never imports UI packages, and the client never imports server code.

---

## 4. Runtime components (inside the one container)

| Component | Responsibility |
|---|---|
| **HTTP API** | Auth routes, `POST /api/ops/:name`, `POST /sync/mutate`, `GET /sync/bootstrap`, `GET /sync/content`, file upload and download, static web app, `/healthz` and `/readyz` |
| **Operation executor** | Authenticate → scope check → resolve references → permission check → run handler in a DB transaction → append sync log and event outbox → commit |
| **Sync hub** | One WebSocket per tab. Sends catch-up deltas, then live deltas filtered by the user's sync groups. Also relays ephemeral presence messages. |
| **MCP endpoint** | `/mcp`: `search_operations` (MiniSearch over the registry) and `execute_operation` (calls the operation executor). *Changed 2026-11-30 (SPEC-061 §4, §4.8, M6 gate; not built yet; [ADR-0033](adr/0033-mcp-transport.md)):* served by the official MCP SDK through a Fastify adapter, with a read-only twin at `/mcp/readonly`. Both answer only to an API key ([ADR-0032](adr/0032-api-keys.md)), keep no session between requests, and are on only while `MCP_ENABLED` and the workspace switch are on |
| **Job worker** | pg-boss queues ([ADR-0024](adr/0024-job-queues.md)): cycle transitions, rollover, notification fan-out, emails, webhooks, auto-archive and auto-close, trash purge, file previews, file clean-up and sweep, update reminders, backups, sync-log and idempotency pruning <br>*As built in M1:* `all` and `worker` run the jobs. Every role starts pg-boss as a producer, `web` too, because `attachment.createFile` queues `files-preview` in its own transaction (SPEC-014 §4.4, SPEC-004 §8). `files-preview` is a `stately` queue keyed by file id (one queued and one running per file), 3 retries with backoff and a 10-minute expiry. The daily lifecycle jobs (`trash-purge`, `auto-archive`, `auto-close`) share `jobs/daily-batch.ts`: batches of 100, at most 5,000 a run, a `singletonKey`, an expiry, and a catch-up run after downtime (SPEC-015 §6.3). |
| **Outbox consumers** | Turn domain events into history, notifications, webhooks, and audit entries ([events.md](../03-domain/events.md)) |

`SURFACE_ROLE` = `all` (default) | `web` | `worker` allows the components to be split into separate containers later. A single process is the default.

---

## 5. Key flows

### 5.1 Startup of a client
1. The SPA loads (static, cacheable) and reads the IndexedDB metadata (`schemaHash`, `lastSyncId`). Pages come from the server first; when it can't answer, the service worker answers with the cached build ([ADR-0019](adr/0019-offline-app-cache.md), secure contexts only). The app then asks the server who is signed in, and opens the last session's replica if it can't answer ([ADR-0018](adr/0018-offline-start.md)).
2. **Warm start:** the in-memory store hydrates from IndexedDB, the UI is interactive, and the WebSocket connects with `since=lastSyncId` to receive catch-up deltas.
3. **Cold start** (no local data, or a schema mismatch): `GET /sync/bootstrap` streams the metadata of the user's home groups (with the issues of the teams they are a member of) as NDJSON into IndexedDB and memory progressively, then the WebSocket connects and subscribes the client's other teams ([sync-protocol §6.1](sync-protocol.md#61-team-subscriptions-v08)).

### 5.2 A user changes an issue's priority
```mermaid
sequenceDiagram
  participant UI
  participant Store as Client store (MobX)
  participant Q as Mutation queue (IDB)
  participant S as Server (executor)
  participant PG as Postgres
  participant Hub as Sync hub
  participant Other as Other clients
  UI->>Store: issue.update({id, priority: 1})
  Store->>Store: optimistic apply (overlay)
  Store->>Q: persist mutation (clientId, seq)
  Q->>S: POST /sync/mutate [batch]
  S->>PG: BEGIN · checks · UPDATE issue · INSERT sync_log (lastSyncId=N) · INSERT outbox · COMMIT
  S-->>Q: {seq, ok, lastSyncId: N}
  PG-->>Hub: NOTIFY sync N
  Hub->>Store: delta N (row) → base updated, mutation confirmed, overlay removed
  Hub->>Other: delta N
```

### 5.3 MCP and API calls
`execute_operation` and `POST /api/ops/:name` call the **same executor**. Deltas reach every open client exactly as if the change had been made in the UI. The actor is recorded as `mcp` or `api`.

### 5.4 Time-based automation
The cycle job runs hourly: complete, roll over, activate, generate (idempotent steps), all through the executor with `actor = system`. *Added 2026-11-24 (M1):* the issue lifecycle jobs `auto-close` (03:17 UTC), `auto-archive` (03:29) and `trash-purge` (03:53) run daily the same way: each issue is one operation (`issue.autoClose`, `issue.autoArchive`, `issue.purge`) through the executor as `system`, re-checked under the issue lock on the app clock (SPEC-015 §6.3).

---

## 6. Data architecture

- **Postgres tables** mirror the [domain model](../03-domain/domain-model.md). Every synced table has a `sync_groups text[]` column (GIN-indexed), computed by the repo layer. Server-only tables (`files`, `blob_release`, `client_mutations`, search text) are never synced.
- **Repo layer (architecture rule 2).** Only `apps/server/src/sync/repo.ts` writes synced tables, and it records a `sync_log` row for every row it writes, in the same transaction. Bulk writes use `repo.updateWhere` (with `touchUpdatedAt`) and `repo.deleteWhere`, which log one row per changed row, inserted in chunks of at most 5,000. `apps/server/src/sync/bulk.ts` builds the repo's bulk statements, and only `repo.ts` imports it (dependency-cruiser `bulk-only-from-repo`). The groups of an Issue and of its children come from the issue row the handler locked, not from a team-row read ([sync-protocol §7](sync-protocol.md#7-server-algorithm-executor), SPEC-011 §4.8). **Three stated exceptions**, and only these, write synced rows without a `sync_log` row each:
  - purging an issue deletes its content rows with no `D`; the Issue's own `D` and the client's "content of an absent Issue is dropped" rule remove them ([ADR-0022](adr/0022-purge-content-unlogged.md));
  - a document schema migration rewrites stored documents (`issue_content`, `comments`) in the migration, which is safe only because the same release changes `schemaHash` and every client resyncs ([ADR-0023](adr/0023-document-migration-unlogged.md)).
  - `surface restore` replaces every synced table from a backup, with Surface stopped, and resets the sync log in the same transaction, so every client loads again ([ADR-0041](adr/0041-restore-unlogged.md)).
- **`sync_log`** holds `sync_id bigint PK`, `model`, `model_id`, `action`, `data jsonb`, `groups text[]`, `client_id`, `client_seq`, and `created_at`. It is the source of deltas. Its ordering guarantee is described in [sync-protocol §3](sync-protocol.md#3-server-ordering-lastsyncid).
- **`event_outbox`** stores domain events consumed by pg-boss jobs.
- **Server-side full-text:** `tsvector` columns on issues, comments, and documents, plus `pg_trgm` on identifiers and titles.
- **Retention:** `sync_log` is pruned after 30 days; clients older than that re-bootstrap. The outbox is pruned after processing plus 7 days. The audit log is kept 1 year.

---

## 7. Client architecture

```
React components ──observe──► MobX object pool (models by id, computed indexes)
        │                              ▲
        │ dispatch(op, input)          │ base rows ⊕ pending overlay
        ▼                              │
 Operation runner ──optimistic()──► Store ◄── deltas ── WebSocket client
        │                                                     ▲
        ▼                                                     │
 Mutation queue (IDB) ── POST /sync/mutate ──► server ────────┘
        │
 Undo stack (inverse ops)        Search worker (MiniSearch)      IDB writer worker
```

- **Object pool:** typed model classes with observable fields and computed back-references (e.g. `team.issues`, `issue.children`).
- **Secondary indexes** are maintained incrementally: by team, status, assignee, cycle, project, and label. Views evaluate filters against these indexes instead of scanning all issues.
- **Lazy content** (descriptions, comments, history, doc bodies) is fetched per parent with `GET /sync/content` and cached in IDB. It is **prefetched** for issues the user is likely to open, in subscribed teams only: assigned to them, hovered, or visible in a list (the current cycle joins in M3). Limits are in [sync-protocol §9](sync-protocol.md#9-limits--tuning-initial-values).
- **Workers:** a dedicated worker writes to IndexedDB and another runs the search index (MiniSearch over the held issues, people, teams, views and labels; a same-origin module, SPEC-023 §4.1; [ADR-0031](adr/0031-search-partial-replica.md)), keeping the main thread free.
- **Multiple tabs:** each tab has its own WebSocket and memory store, and all tabs share IndexedDB; per-row versions keep them consistent. Content eviction uses Web Locks, so no tab loses an issue it has open. A `BroadcastChannel` that tells other tabs to reload changed rows, and a SharedWorker-based single connection, are later optimisations, if measured (SPEC-011 Q16).

---

## 8. Cross-cutting concerns

| Concern | Approach |
|---|---|
| **Authorisation** | Sync groups for visibility, plus the permission matrix in the executor ([permissions.md](../03-domain/permissions.md)) |
| **Validation** | Zod at the edge, plus invariants inside DB transactions (FK, unique, check constraints, and handler checks) |
| **Idempotency** | `(clientId, seq)` dedupe on `/sync/mutate`. `clientMutationId` on the API and MCP. Job steps keyed by entity and step. |
| **Errors** | Typed codes: `INVALID_INPUT`, `NOT_FOUND`, `FORBIDDEN`, `CONFLICT`, `RATE_LIMITED`, `CLIENT_OUTDATED`, `INSUFFICIENT_STORAGE` (uploads, M1), `INTERNAL` (full list: SPEC-003 §9) |
| **Rate limits** | Per IP on auth. Per session and per API key on mutations. |
| **Security headers** | Strict CSP (no inline scripts except the theme bootstrap, allowed by its hash: SPEC-004 §15), HSTS behind the proxy, `X-Content-Type-Options: nosniff` on every response, SameSite=Lax cookies, CSRF token on cookie-auth POSTs |
| **Observability** | Request and operation logs with duration and actor. Metrics: op latency, sync lag (commit → broadcast), WS connections, job queue depth, bootstrap size and time. |
| **Config** | Only environment variables (`SURFACE_URL`, `DATABASE_URL`, `SESSION_SECRET`, `SMTP_URL`, `UPLOAD_MAX_MB`, `MCP_ENABLED`, `BACKUP_SCHEDULE`, `BACKUP_RETENTION`, `SURFACE_ROLE`) |
| **Versioning** | SemVer. Each release bumps `schemaHash` when synced models change. The server rejects outdated clients with `CLIENT_OUTDATED`, and the client reloads. |

---

## 9. Testing architecture

| Suite | What it proves |
|---|---|
| **Domain unit** | Invariants, state machines, filter engine, fractional indexing |
| **Operation contract** | Each operation's examples validate and run against a seeded DB. Permission matrix tests. |
| **Sync simulation** | An in-process server plus N simulated clients with a controllable network (delay, drop, reorder, disconnect). **Property test (fast-check):** after random operations and network chaos, every client's store converges to the server state. Pending mutations are never lost or applied twice. <br>*As built in M1:* the real-server harness (`tests/sync-sim`) judges "caught up" per user: a socket has caught up when it has seen the newest `sync_log` row its user may see (`headFor(userId)`), since `Draft` rows reach only their owner (PLAN-012 S5). Content models are covered by `packages/sync-client/test/content.prop.test.ts` (fake hub) and the sim's comment, reaction, description, attachment and lifecycle cases. `pnpm sim:deep` runs the 1,000-case suite (PLAN-011 S8). |
| **Isolation** | The private-team leak checklist ([permissions §5](../03-domain/permissions.md#5-leak-checklist-must-be-covered-by-tests)) |
| **E2E (Playwright)** | PRD journeys J1–J8, keyboard-driven, with two browsers for real-time checks |
| **Performance** | A seeded reference-scale workspace (NFR-10). Budgets are asserted in CI: interaction p95, warm start, bootstrap time, sync lag. |
| **Install** | A clean-VM `docker compose up` smoke test on every release |

---

## 10. Deployment (reference)

```
/opt/surface/
├─ docker-compose.yml      services: app (surface image), db (postgres:17); optional profile: proxy (caddy)
├─ .env                    SURFACE_URL, SESSION_SECRET, DATABASE_URL, SMTP_URL …
└─ volumes: pgdata, uploads, backups
```

- `docker compose up -d`, then open `SURFACE_URL` and complete first-run setup.
- **Upgrade:** bump the image tag, then `docker compose up -d`. Migrations run on start, guarded by an advisory lock.
- **Backup:** a nightly job runs `pg_dump` plus a tar of the uploads into the `backups` volume (14 kept by default). **Restore:** `docker compose run app surface restore <file>`.
- **Minimum VM:** 2 vCPU, 2 GB RAM, 20 GB disk (NFR-12).

---

## 11. Change log

| Date | Change |
|---|---|
| 2026-11-30 | M6 acceptance gate (SPEC-061 §12; **not built yet**). §2 and §4: the MCP endpoint, its SDK and the read-only address ([ADR-0033](adr/0033-mcp-transport.md)); API keys stay server-only ([ADR-0032](adr/0032-api-keys.md)). |
| 2026-11-30 | M2 acceptance gate (SPEC-023 §12; **not built yet**). §2 and §7: search is MiniSearch in a worker on the client and Postgres FTS with `pg_trgm` on the server, replacing FlexSearch ([ADR-0031](adr/0031-search-partial-replica.md), which supersedes ADR-0008). |
| 2026-11-12 | M1 acceptance gate. §1, §5.1, §7: issues load per subscribed team, and archived and deleted issues are not stored on the client ([ADR-0020](adr/0020-partial-issue-sync.md)); prefetch is per subscribed team, with no current cycle until M3. §6: the repo layer's rule (rule 2), its bulk writes, groups from the locked issue row, and its two stated exceptions ([ADR-0022](adr/0022-purge-content-unlogged.md) purge, [ADR-0023](adr/0023-document-migration-unlogged.md) document migrations). §7: BroadcastChannel is a later optimisation; content eviction uses Web Locks (SPEC-011 Q16). §2, §4: files follow [ADR-0021](adr/0021-issue-files.md), and queues [ADR-0024](adr/0024-job-queues.md). §8: `INSUFFICIENT_STORAGE`. |
| 2026-11-12 | PLAN-011 S1. §6: `sync/bulk.ts` builds the repo's bulk statements; only `repo.ts` imports it. |
| 2026-11-24 | M1 docs catch-up. §4: pg-boss produces in every role, the `files-preview` queue policy and the shared daily lifecycle batch (PLAN-014 S4b, PLAN-015 S2/S3). §5.4: the lifecycle jobs. §9: the sync sim's per-user "caught up" (PLAN-012 S5) and where the content properties live. |
