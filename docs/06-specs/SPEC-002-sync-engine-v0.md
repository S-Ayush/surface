# SPEC-002: Sync engine v0

Status: **Accepted** (2026-11-06) · Milestone: **M0** · Date: 2026-11-06
Implements: ADR-0002 · [sync-protocol.md](../04-architecture/sync-protocol.md) §1–5, 7–10 · NFR-01, 02, 03, 06, 07, 08, 09
Depends on: SPEC-003 (Operation Registry & executor), SPEC-004 (repo and DB skeleton)
Unblocks: SPEC-001 and every later feature

---

## 1. Problem & goal

Every Surface feature assumes data is **local, live, and offline-tolerant**. v0 delivers the engine end to end for **eager models**, with the M0 demo as the bar:

> Rename a team in tab A, and tab B shows it in under 150 ms. Go offline, rename it again, reload the page (still offline), and the change persists. Come back online, and the change reaches the server and tab B.

## 2. Scope

**In scope (v0)**
- Server: `sync_log` with commit-ordered `sync_id`, the repo write layer, `client_mutations` idempotency, NOTIFY-driven hub
- `GET /sync/bootstrap` (full, NDJSON, eager models)
- `GET /sync/ws`: catch-up, live deltas, ping/pong, `resync`
- `POST /sync/mutate`: ordered, idempotent batches
- Sync groups `workspace` and `user:<id>` (the `team:<id>` plumbing is present and unit-tested; it is exercised in M7)
- Client: object pool (MobX), model registry and schema hash, IndexedDB persistence (worker), mutation queue, optimistic overlay and rebase, reconnect with backoff, offline mode, rejection handling
- **Sync inspector** dev panel
- **Simulation test harness** and the convergence property test

**Out of scope (later)**
| Item | Arrives in |
|---|---|
| Lazy **content** models (`/sync/content`, prefetch) | M1: delivered by SPEC-011 (IssueContent, IssueHistory, the `/sync/content` contract, hydration, cache) and SPEC-013 (Comment, Reaction) |
| Undo / redo | M2 ([SPEC-022](SPEC-022-selection-bulk-undo.md) §4.3; not built yet) |
| Presence messages | M4 |
| `G` packets on a group change | M7 (private teams). The partial bootstrap itself arrives in M1, for team subscriptions (SPEC-011 §5.7, ADR-0020, sync-protocol v0.8) |
| BroadcastChannel cross-tab notifications | Later (an optimisation, if measured; SPEC-011 Q16). Each tab keeps its own socket; the shared IDB with per-row versions keeps tabs consistent |

## 3. Flows

### 3.1 Cold start
1. Open IndexedDB `surface-<workspaceId>-<userId>`. It is missing or `schemaHash` differs.
2. `GET /sync/bootstrap` streams rows to the IDB worker in chunks of 1,000 rows, and populates the object pool.
3. On `end`, mark the store `ready`, then connect the WebSocket with `since = meta.lastSyncId`.

### 3.2 Warm start
1. IDB exists and `schemaHash` matches. Hydrate the object pool from IDB (in the worker; objects are transferred in chunks).
2. Re-apply the overlay from persisted pending mutations.
3. The UI becomes interactive, then the WebSocket connects with `since`. Catch-up deltas arrive, then the queue is flushed.

### 3.3 Local mutation
`dispatch(op, input, options?)`:
1. Validate the input with the operation's Zod schema (client-side, fast fail).
2. Assign `seq = ++clientSeq` (persisted) and store the pending mutation in IDB.
3. Run `optimistic(store, input)` to update the overlay. MobX re-renders.
4. The flusher sends batches, one in flight at a time, in seq order.

*Changed 2026-11-16 (SPEC-010 §5, E8; PLAN-010 S5).* `optimistic` may refuse the change by throwing `OptimisticRefusal` (from `@surface/operations`) when the replica already shows the server would refuse it, as `status.delete` does for a status with an issue on it. The prediction runs before the mutation is queued, so `dispatch` then throws that refusal synchronously, like an input that fails step 1: nothing is queued, nothing is stored in IDB or sent, the overlay is unchanged, and the seq is not used (the next dispatch gets it). Any other error from `optimistic` keeps its existing meaning.

`options.reportRejection` (a function, asked when the server rejects the mutation) says whether the app's rejection handler (the toast, §3.5) should hear of it. A form that shows the refusal on its own field answers `false` while it is still waiting for the answer, and `true` once it stopped waiting (closed, or queued offline), so the user hears of a refusal once. The default, and the answer when it throws, is `true`. It isn't stored: a mutation sent again after a reload is reported.

*Changed 2026-11-30 (SPEC-022 §4.3, M2 gate; not built yet; [ADR-0030](../04-architecture/adr/0030-undo-redo-inverse-operations.md)).* Undo has to find and change a queued mutation, and the seq can't name it (it changes when an entry is withdrawn or renumbered), so the queue gains these:
- Every entry has a stable **`localKey`** (a UUIDv7 made at dispatch and stored in its `PendingRecord`), which survives renumbering. `onQueued` gives `{clientId, seq, localKey}`. Whatever tracks a pending mutation (the undo stack, SPEC-012's description saver) uses `localKey`, never `(clientId, seq)`.
- `dispatch(op, input, {onResult})`: `onResult(result)` is called **synchronously** when the result is applied, before the next flush and before the overlay is rebuilt, with `{status: 'ok', skipped}` or `{status: 'rejected', error}`, whether it came by the response or by a replay after a reload.
- **`revise(localKey, input | null)`** replaces the input of a call that was never sent, or withdraws it (`null`). Only an entry dispatched by this queue instance, with `sentAt` undefined, not in the batch in flight and not acked, and with every later entry the same, can be revised; an adopted entry (E5) never can, because its history is unknown. The new input is validated like a dispatch. The queue sends nothing while a revision runs, and the old records are replaced by the new ones in one storage transaction, so after a crash the client reloads either all the old records or all the new ones. A withdrawal gives its seq to the next never-sent entry, so the seqs stay consecutive. Answer `'refused'` when any condition fails; the call then stays as it is. Details: SPEC-022 §4.3.

### 3.4 Delta received
Apply packets in strict `id` order (detect gaps; see §8) → upsert/archive/delete into base and IDB → confirm the acked pending mutations → recompute the overlay for the affected models → update `meta.lastSyncId`. *Changed 2026-11-30 (SPEC-022 §6.2 item 4, M2 gate; built in PLAN-022 S6, tests not run yet; [ADR-0029](../04-architecture/adr/0029-bulk-issue-operations.md)):* for an operation that declares `skips` (SPEC-003 §3.1), an ack drops the entry's optimistic layer, because the replica already holds the commit, but the entry and its promise stay until the mutation's **result** arrives, whichever comes first, so the skipped elements are never lost (§3.5).

### 3.5 Rejection
The mutation result has `status = error`. Remove it from the queue, recompute the overlay (the optimistic effect disappears), show a toast with `error.message` (unless the dispatch's `reportRejection` said its caller shows it, §3.3), and log it in the inspector. When the server sends `error.issues` (sync-protocol v0.6, §4.4: `[{ path, message, hint? }]`, `path` of strings and non-negative integers), the dispatch's outcome and the rejection carry them, so a form can show each on the field its `path` names. They are the issues the operations API returns for the same error (SPEC-003 §9) and follow the same visibility rule: a row in a private team the user isn't in gets `NOT_FOUND` with the result a missing row gets, and no issue reveals that it exists (permissions.md §5).

*Changed 2026-11-30 (SPEC-022 §4.3, §6.2 item 4, M2 gate; not built yet).* The outcomes of a mutation grow by one and carry more:
- **`withdrawn`** is a new outcome: the call was revised away before it was sent (§3.3). The promise settles `{status: 'withdrawn'}`, the overlay is rebuilt without the call, nothing is sent, and no toast shows. It never stays pending.
- **`confirmed`** carries `skipped: [{index, code, message, path?}]` when the result has it: the elements an operation left unchanged (SPEC-003 §6, the skip channel). The caller reports them. When the server no longer had the result, it carries `resultLost: true` and **no** `skipped` (the change was applied; the caller reads the data again). **Exception to the rule above that a `CONFLICT` answer removes the entry and rolls back its overlay (added 2026-12-01, describes PLAN-022 S6):** an entry whose **ack** arrived is never rejected for it, because an ack proves the commit; it ends `confirmed` with `resultLost`. An entry that was not acked stays a rejection (OPEN question for the user, sync-protocol §5.1).
- **`PendingRecord`** gains `localKey`, `skipped` and `acked`. `acked: true` with no result yet means the ack beat the response (§3.4). After a reload such an entry is **sent again** and the server answers from its stored result, `skipped` included (§4.4), so the mutation is not applied twice.

### 3.6 Offline and reconnect
- The socket closes or pings fail, so the state becomes `offline`. Mutations keep queueing (state `queued`).
- Reconnect uses backoff from 0.5 s to 30 s with jitter, and retries immediately on the `online` event.
- On reconnect: `since = lastSyncId` → catch-up, and the queue flushes as soon as the socket is open. A mutation is confirmed only once the replica reaches its commit (or its `ack` arrives), so sending during catch-up is safe.

### 3.7 Sign-out
*Changed 2026-11-12 (SPEC-012 Q3, §3.12).*
- An **explicit sign-out** (Log out in the avatar menu) deletes the replica database `surface-<workspaceId>-<userId>`: its rows, hydration marks, team subscriptions and the mutation queue. The client calls `POST /auth/logout`, closes its socket, deletes the database and goes to the sign-in page.
- When the queue isn't empty, Log out first warns: "N changes haven't been sent yet. Signing out discards them." (Cancel / Log out). Offline, that is the only way the queue can be non-empty, and Log out still deletes the database after the warning.
- Other tabs close their database connection when they see the session end, so the delete isn't blocked.
- A session that **expires or is revoked** deletes nothing: the next sign-in of the same user reuses the replica and sends the queue (E14 still keeps it from another user).
- The next sign-in finds no database and cold-starts (§3.1).

## 4. Server design

### 4.1 Tables
```sql
CREATE TABLE sync_log (
  sync_id     bigint PRIMARY KEY,           -- assigned under SYNC_LOCK, gap-free
  model       text   NOT NULL,
  model_id    uuid   NOT NULL,
  action      char(1) NOT NULL CHECK (action IN ('I','U','A','V','D')),
  data        jsonb,                        -- full row for I/U/A/V; null for D (Q4)
  groups      text[] NOT NULL,
  client_id   uuid,                         -- origin, for acks
  client_seq  bigint,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_log_groups_gin ON sync_log USING gin (groups);

CREATE TABLE sync_state (id int PRIMARY KEY DEFAULT 1, last_sync_id bigint NOT NULL);  -- single row

CREATE TABLE client_mutations (
  client_id   uuid PRIMARY KEY,
  user_id     uuid NOT NULL,
  last_seq    bigint NOT NULL,
  last_results jsonb NOT NULL,              -- results of the last batch, for idempotent replay
  updated_at  timestamptz NOT NULL
);
```
Every synced domain table has a `sync_groups text[] NOT NULL` column.

### 4.2 Repo write layer (the only writer of synced tables)
```ts
repo.insert(tx, Model, row)    // computes groups, writes row, buffers ('I', row)
repo.update(tx, Model, id, patch)  // writes, reads back full row, buffers ('U', row)
repo.archive / unarchive / purge
// at end of executor transaction:
repo.flushSyncLog(tx, {clientId, seq})
  → SELECT pg_advisory_xact_lock(SYNC_LOCK)
  → UPDATE sync_state SET last_sync_id = last_sync_id + n RETURNING last_sync_id
  → INSERT INTO sync_log … (ids last-n+1 … last)
```
- `flush` with nothing buffered takes no lock and writes nothing, so queries and no-op mutations never wait on `SYNC_LOCK`.
- When an update changes a row's groups, the repo logs `D` with the **old** groups, then `U` with the new ones, under consecutive ids (Q5). Clients filter packets by `groups && clientGroups` only, so that is how users who lose sight of the row drop it and users who gain it get it.
- The lock is held from `pg_advisory_xact_lock` to commit. The executor records the hold time as `surface_sync_lock_hold_seconds` (§10).

A lint rule (`surface/no-synced-table-writes`) forbids direct `db.insert/update/delete` and raw SQL writes on synced tables outside `repo`, and in tests a write audit fails any mutation that wrote a synced row it didn't log (AC-12).

### 4.3 Broadcast hub
- After commit, `NOTIFY sync, '<last_sync_id>'` reaches the hub. `flush` queues it in the writing transaction (`pg_notify`), and Postgres sends it at commit and drops it on rollback, so the hub never reads ahead of the log.
- The hub keeps `broadcastedUpTo`. On notify, it reads `sync_log` from `broadcastedUpTo` up to `sync_state.last_sync_id`, so each delivery ends at a transaction boundary. For each connection it filters by `groups && connection.groups`, batches up to 500 packets, and attaches `ack` entries for that connection's `clientId` to the last message of the delivery, after all of its packets.
- A batch (and a catch-up page) never separates a `D` from the packet for the same row that directly follows it, so a groups change (Q5) reaches users who keep the row in one batch.
- Rows go out with `syncGroups` intersected with the connection's groups, in bootstrap and in deltas (Q6).
- **Catch-up for a new connection:** stream from `since` to the current `broadcastedUpTo` (with the same filter, plus the connection's own mutations for their acks, read without their data or groups), a page at a time, then join live delivery. Each page is its own short read, so a slow client holds no database connection; every row up to `broadcastedUpTo` is committed, so no snapshot needs to span the pages. After each page the hub checks that the log still holds the next row (a prune that overtook it → `resync(too_old)`). Live packets that arrive during catch-up are buffered for that connection to avoid races. Catch-up goes at the client's pace: it waits while more than 1 MiB is queued on the socket.
- If `since + 1` < the oldest retained `sync_id`, or `since` is ahead of the server's head (Q10) → `resync(too_old)`. If the client's `schemaHash` ≠ the server's → `resync(schema)`. After a `resync` the hub sends nothing more on that connection but pings; the client closes it.
- **Who:** as bootstrap (Q9). While the server starts or stops → `503` with `Retry-After`; an `Origin` header other than `SURFACE_URL`'s origin → `403` (browsers don't apply CORS to WebSockets, so this stops another site from opening the socket with the user's cookie; clients that send no `Origin` are judged by their credentials alone); an API key → `403`; invalid connect parameters → `400`, all before the upgrade. Nobody signed in → the upgrade is accepted and closed with `4001` (E10). Then, in this order (E14): no `userId` → accepted, answered `resync(schema)`, then only pings (an idle connection with no user, groups or `clientId`: no catch-up, no deltas); a `userId` other than the session's user → accepted and closed with `4001`; a `clientId` another user registered → `403`. The last two are never registered with the hub.
- **Liveness and limits:** a `ping` every 25 s; no `pong` within 10 s ends the connection. Each ping round also reads the log, so a lost notification (or a failed read) delays delivery by at most 25 s. A live client with more than 8 MiB queued on its socket is ended without a closing handshake (the client sees `1006`); a client whose live backlog passes 50,000 rows while it catches up is closed with `1013`. Both reconnect and catch up. On shutdown every connection is closed with `1012`.
- **Retention:** the daily `synclog-prune` job deletes the oldest rows, up to the first row younger than 30 days. It deletes a prefix of the log, never rows in between (row times are not strictly in id order), so catch-up never skips a hole. It always keeps the newest row, whose id tells the hub how far back catch-up can reach.

### 4.4 Mutate endpoint (PLAN-002 S5)
- Authenticate the session (an API key gets `403`, as for bootstrap, Q7). A body without `userId` → `426 CLIENT_OUTDATED`; a `userId` other than the session's user → `401`, before anything runs or a `clientId` is registered (E14). Then check that `schemaHash` matches (`426 CLIENT_OUTDATED` if not). *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §4.3, §5.2, M6 gate; not built yet; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* an invalid API key gets `401` here, and a valid one still gets `403`. The sync path refuses an operation with `secretOutput` (such as `apiKey.create`) with `INVALID_INPUT` before it runs, so a queued call can't make a key and throw away its secret. Other session-only operations can still use the queue, which accepts only browser sessions.
- A signed-in browser sends the CSRF token in `X-CSRF-Token` (SPEC-001 §6.1, Q7; the server checks it since PLAN-001 S3). `403 CSRF_INVALID` makes the client renew the cookie through `GET /auth/session` and resend once; refused again, or with no session to renew, it backs off like any failure (sync-protocol.md §4.4).
- A `clientId` belongs to the user whose mutation first used it (`client_mutations.user_id`). Another user's request with that `clientId` gets `403`, and so does a WebSocket opened with it, which would see that client's acks.
- Mutations with `seq ≤ last_seq` get their stored result without running again (idempotent). Processing starts at `last_seq + 1`. A gap (`seq > last_seq + 1`) → `400 SEQ_GAP` with `lastSeq`, and the client resends from `last_seq + 1`. The results of the last 100 seqs are kept (Q11). *Changed 2026-11-30 (SPEC-022 §6.2 item 4, M2 gate; not built yet):* a kept result includes `skipped` when the operation declares it (SPEC-003 §3.1), so a replay returns it (sync-protocol §4.4, v0.9). If the result was evicted, the replay has none and the client says so (SPEC-022 E52).
- Each mutation runs in its own executor transaction, which first locks the client's `client_mutations` row, so concurrent resends of a seq run one after the other and the second replays the first's result. `client_mutations` is updated in the **same transaction** as the mutation, so the dedupe record is never out of step with the data.
- A mutation the server rejects (any error of the operation, including an unknown operation, invalid input, or a query sent as a mutation) is rolled back to a savepoint and recorded with its error in the same transaction, so the queue moves on; a resend gets the same error. Not recorded, so the batch is sent again: a rate limit (Q12; *changed 2026-11-30, SPEC-023 §5.2, M2 gate, not built yet:* except the `recent` bucket, whose refusal **is** recorded, as a final `RATE_LIMITED` rejection under its `(clientId, seq)` with no `Retry-After`, so the batch goes on and a replay returns the same result), and faults of the connection or the database (a serialization failure or deadlock reruns the transaction first).
- A mutation that changes no row is confirmed at the newest `sync_id` its connection receives (a row in one of the user's sync groups, of a model the server syncs; 0 when there is none). The client's `lastSyncId` moves only on rows it receives, and no ack comes for a mutation that logged nothing, so the global head could leave it pending for good. Every row another client committed that this client would see has an id at or below it, so a value set meanwhile never flickers back.

### 4.5 Bootstrap endpoint (PLAN-002 S3)
- **Who:** signed-in users only. Nobody signed in → `401`; while the server starts → `503` with `Retry-After`; an API key → `403`, because its team limits (permissions.md §3.5) are not sync groups (Q7). No `?userId=` → `426 CLIENT_OUTDATED`; a `userId` other than the session's user → `401`, before anything is streamed (E14). `?groups=` (partial bootstrap) → `400` until group changes arrive in M7.
- **Snapshot:** one `REPEATABLE READ READ ONLY` transaction. `lastSyncId` is `sync_state.last_sync_id`, which equals `max(sync_id)` in the snapshot because both change in every writing transaction. The rows are counted (`meta.rows`), then streamed through a server-side cursor, 1,000 per fetch, as fast as the response is written. A client that hangs up ends the transaction.
- **Rows:** the eager models of the sync registry, filtered by `sync_groups && actorGroups` in SQL. Each row is projected to the client model: its declared fields only, instants as ISO strings with milliseconds, and the declared `groups` field cut to the actor's groups (Q6). Archived rows carry `"archived": true`.
- **Registry:** built from the shared definitions in `@surface/domain/model`, so the server's `schemaHash` is the client's. Engine fixtures (`DebugItem`) are in it only when a test asks for them (`startServer`'s `syncFixtures`), in every environment (Q8, changed 2026-11-07; approved by the user). A declared field without a column fails at startup.
- **Encoding:** gzip when `Accept-Encoding` allows it (`node:zlib`), `Cache-Control: no-store`.

## 5. Client design

### 5.1 Packages and modules
```
packages/domain/src/model/   defineModel(name, {load, fields, refs, indexes}): shared with the server registry
packages/sync-protocol/      computeSchemaHash(models), wire codecs
packages/sync-client/
  pool.ts, instance.ts  Map<model, Map<id, ModelInstance>>; per-field observable, frozen instances, base + overlay (ADR-0015)
  indexes.ts            incremental secondary indexes (declared per model, or implied by a backRef)
  storage/              SyncStorage: IndexedDB (worker.ts, rpc.ts), memory fallback; stores: rows per model, meta, pending
  bootstrap.ts          NDJSON stream reader → storage chunks → pool
  hydrate.ts, store.ts  warm start; start-up sequence and status
  persistence.ts        storage failure handling: fenced generation vs lost storage (E5, E6)
  locks.ts              cross-tab replica lock (Web Locks: shared to hydrate, exclusive to bootstrap; E5)
  socket.ts             WS lifecycle, ping/pong, silence watchdog, backoff, online event, close codes
  deltas.ts             delta apply plan: gap (E1), duplicates (E2), G → resync; rows validated first
  queue.ts              pending mutations, seq, flusher, results handling
  overlay.ts            base ⊕ optimistic(pending) recomputation
  dispatch.ts           dispatch(op, input) entry point, typed from packages/operations
  observe.ts            subscribe/getSnapshot adapters over the store, for any UI framework (ADR-0017)
  inspect.ts            selectors for the UI hooks and the inspector
packages/sync-react/    React hooks (useConnectionState, usePendingCount, …) and the inspector panel (ADR-0017)
```

*Changed 2026-11-12 (SPEC-012 Q3):* the replica database is deleted on an explicit sign-out (§3.7); nothing else deletes it.

*As built in M1 (2026-11-24; routed from the M1 coordination log):*
- **New modules:** `content.ts` (content hydration, cache and eviction, SPEC-011 §5.3–§5.4), `prefetch.ts` (content prefetch), `partial.ts` and `subscriptions.ts` (team subscriptions and the partial bootstrap, SPEC-011 §5.7), `status-gone.ts` (the refusal message for a status deleted meanwhile, SPEC-010 §3.1).
- **Additive store API:**
  - `SyncStore.queueLost` (PLAN-012 S4b): true once another tab took this tab's unsent changes over (lease mode). Nothing this store dispatched before is answered here, and nothing more is sent until a reload. Unlike a failed resync, which retries, it stays. Observable.
  - `PendingView.input` and `PendingView.clientId` (PLAN-012 S4b): a pending mutation's dispatched input and the `clientId` it was queued under (with `seq`, its key, as the dispatch's `onQueued` gives it), so a page can tell whose change is still unconfirmed. The input is never sent or stored from there.
  - `Rejection.clientId` (PLAN-012 S4b): the `clientId` a rejected mutation was queued under, since an adopted queue's id may differ from the store's.
  - `SyncStore.destroy()` and `countPending()` (PLAN-012 S7a): sign-out deletes the replica database, and the unsent count covers every tab's queue (§3.7).
  - `seenDeleted(model, id)` (PLAN-010 S5): the session's memory of deleted WorkflowStatus rows, for the refusal message above.
  - `followedTeams` (PLAN-011 S4c) and `AppliedPacket.teamId` (PLAN-015 S4): the subscribed teams, and the team of an applied upsert, read from the packet so the archive page can refresh per team.
- **`OptimisticRefusal`** (PLAN-010 S5): see §3.3 and SPEC-003 §8.

### 5.2 Base vs overlay
- `base: Map<id, Row>` holds only server data. It is persisted to IDB.
- `overlay` is computed by running the pending mutations' `optimistic()` against a **draft** of the touched rows.
- Model instances read `overlay ?? base`. Recomputation is scoped to the IDs touched by the pending mutations and the incoming packets.

### 5.3 Model definition (example)
```ts
export const Team = defineModel("Team", {
  load: "eager",
  fields: { key: str(), name: str(), icon: str().nullable(), color: str(), timezone: str(), private: bool() },
  refs: { memberships: backRef("TeamMembership", "teamId") },
  indexes: ["key"],
});
```

### 5.4 Sync inspector (dev builds, plus `?debug=sync` in prod for Admins)
Shows connection state, `lastSyncId`, server lag, the pending queue (op, seq, state, age), recent packets, rejections, row counts per model, IDB size, and a "Force resync" button.

- **Server lag** is the time from the last send to confirmation of this tab's most recent confirmed mutation. Time spent queued offline does not count, and a mutation this tab did not send (confirmed after a reload or a queue adoption, E5) is not timed. Packets carry no server time, so a lag in time can only be measured on the client's own changes; a replica that stops advancing shows as a connection problem instead.
- **Recent packets** are the last 50 applied, newest first: id, action, model and row id (not the row). A delta with more than 50 is kept whole until the next one, so a page can tell why its row left (SPEC-045 E-6).
- **IDB size** is the origin's storage usage (`navigator.storage.estimate()`), where the browser reports it.
- *Changed 2026-11-30 (SPEC-022 §6.2 item 4, M2 gate; `acked` built in PLAN-022 S6, `localKey` in PLAN-022 S7):* the pending queue also shows each entry's `localKey` and lists an entry whose ack came before its result as `acked`. A withdrawn call (§3.5) is not listed: it never reached the server.

## 6. Operations used by v0 demos
`team.update` (rename) and `user.updateProfile`, with their `optimistic()` implementations. v0 includes a test-only operation `debug.touch` to drive the simulation.

## 7. UI
Minimal: an **offline indicator** (top bar pill "Offline · N changes pending"), a **rejection toast**, a **"Surface was updated, reload"** banner on `CLIENT_OUTDATED`, and a **bootstrap progress** bar on cold start (rows / total).

## 8. Edge cases

| # | Case | Behaviour |
|---|---|---|
| E1 | A delta gap is detected (packet id ≠ last + 1 for the user's filtered stream) | Filtered streams legitimately skip IDs, so the hub sends `prev` (the previous id *for this connection*) on each batch. If `prev > lastSyncId`, the client missed packets: it applies nothing from that message, closes, and reconnects with `since = lastSyncId`. If `prev ≤ lastSyncId`, the message overlaps what the client has: it skips packets with `id ≤ lastSyncId` (E2) and applies the rest (sync-protocol.md §4.3). |
| E2 | Duplicate packet after reconnect | Ignored (`id ≤ lastSyncId`) |
| E3 | Server restart while a batch is in flight | The client retries the same batch. The server dedupes by seq. |
| E4 | The client crashes after sending but before the ack is persisted | On restart the pending mutations are resent and deduped, and the stored results are returned |
| E5 | Two tabs of the same user | Separate `clientId`s and queues. Both receive all deltas. A queue outlives its tab: another tab adopts a queue no open tab owns, so a reload resends under the same `clientId` (E4). With Web Locks (a lock per queue) the next tab to start adopts it at once. Without them (plain-HTTP origins) the owner renews a lease every 5 s; a queue whose lease lapsed (15 s) is adopted only if it still has pending mutations, at start or on a later renewal by a tab whose own queue is empty, so a reload picks its queue up within 15 s. A tab whose queue was adopted while it was still open (its timers were frozen) starts a new queue if it had nothing pending, and otherwise stops and asks for a reload. *Changed 2026-11-30 (SPEC-022 §4.3, M2 gate; not built yet):* an adopted entry may have been sent by the tab that owned it, so `revise` (§3.3) never changes or withdraws one, and an adopted entry's `localKey` is the one stored with it. |
| E6 | IDB quota exceeded or IDB unavailable (private mode) | Fall back to a memory-only store, with a warning banner. Offline persistence is disabled. |
| E7 | `schemaHash` changes on deploy | Connected clients get `resync(schema)`, show the "reload" banner, and on reload the IDB is cleared and bootstrapped again |
| E8 | A very long offline period (> 30 days) | `resync(too_old)` → re-bootstrap, then **flush the queue**. Pending mutations survive the re-bootstrap. |
| E9 | A mutation references a row deleted by the server meanwhile | Rejected with `NOT_FOUND` → rollback and toast |
| E10 | A session is revoked mid-session, or while the client is offline | Socket closed with `4001` → redirect to login. On reconnect without a valid session the hub accepts the upgrade and closes with `4001` too (sync-protocol.md §4.3). The queue is kept (keyed by user). A session ended on one replica closes its sockets on every replica, through `NOTIFY session_revoked` (PLAN-001 S3); a replica whose listen connection is down at that moment misses it, and those sockets stay open until they disconnect. A session revoked while its socket is being admitted (after the session was read, before the hub registered the socket) is caught by a second read of the session once the socket is registered (PLAN-001 S9). Catch-up starts meanwhile, so that socket may receive a page of its own user's rows before the `4001`: nothing another user couldn't already see. |
| E11 | Clock skew on the client | Irrelevant: ordering comes only from the server's `sync_id`, and `at` is informational |
| E12 | A row fails client validation although `schemaHash` matches (a server/client disagreement) | Nothing from that message is applied, and the client reconnects. After 3 rejections at the same `lastSyncId` it re-bootstraps. If the snapshot has the bad row too, the store goes `failed`, keeps the error for the inspector, and stops retrying until a reload. |
| E13 | The server accepts the bootstrap request but never answers (a hung proxy, a stalled server) | After 30 s without a response the client gives up (sync-protocol.md §4.1). A cold start fails with "The server did not answer within 30 seconds. Check your connection and try again.", and the app offers to try again; a resync retries once the socket reconnects. Rows that have started streaming have no deadline. |
| E14 | Another user signs in on the same browser while a tab still holds the first user's queue or replica (a session that expired and someone else signed in, a shared machine) | The client names the user its replica and queue belong to (`userId`) on bootstrap, on every mutate request and on the socket (sync-protocol.md v0.5). The server compares it with the session's user before anything else: on bootstrap and mutate a mismatch gets `401` (nothing is streamed, run or registered); on the socket the upgrade is accepted and closed with `4001`, before the socket is registered (E10). The client treats both as a signed-out session: the queue stops sending and is kept, and the app checks the session (SPEC-001 E14), so the first user's changes are sent only once that user signs in again, and the other user's rows never reach that replica. The `userId` check comes before the `clientId`-owner check (`403`), which the browser can't read on the socket. A client without `userId` (from before v0.5) gets `426 CLIENT_OUTDATED` on bootstrap and mutate, never a `400` that would reject its queue mutation by mutation, and on the socket an accepted connection that receives only `resync(schema)`, which it turns into the reload banner (E7). A later client treats a bootstrap `426` as outdated too. A `userId` that is present but invalid is a `400`. How the app answers the `401` and the `4001` (a new store or not, and how soon): SPEC-005 §3. *Built in two parts (both 2026-11-12):* the codecs, the client naming its user and the server checks first; the queue stopping on `401`/`4001` and the real-server leak test second (PLAN-002, E14 follow-up). |

## 9. Acceptance criteria

> **Held (2026-11-06): tests that need a browser, a running stack or Postgres are not written for now** (D1 in §11): criteria whose test is `e2e`, `e2e perf`, `perf`, `smoke`, `manual / e2e` or `integration` are held until the hold is lifted. Still written: unit and property tests, the sync property suite (SPEC-002 AC-2/AC-3) and private-team leak tests (SPEC-002 AC-11, `permissions.md` §5).

| AC | Criterion | Test |
|---|---|---|
| AC-1 | **Ordering:** 20 concurrent writers × 500 mutations each produce `sync_id`s that are gap-free and in commit order (verified by replaying `sync_log`). | integration (stress) |
| AC-2 | **Convergence property:** fast-check with 3–6 simulated clients, random ops, and random network faults (delay, drop, reorder, disconnect, server restart). After quiescence, every client's base state equals the server DB, and its overlay is empty. Runs 1,000 cases in CI. | simulation |
| AC-3 | **Exactly-once:** across random client crashes and resends, every dispatched mutation that was stored in the replica (§3.3 step 2) is applied exactly once (verified via the `debug.touch` counter). A crash before that may lose it. | simulation |
| AC-4 | **Real time:** a rename in tab A is visible in tab B in **< 150 ms p95** (LAN, 100 trials). | e2e perf |
| AC-5 | **Optimistic:** the UI reflects a local rename in **< 16 ms** (the same frame) after dispatch. | e2e perf |
| AC-6 | **Offline persistence:** offline (or the server stopped), then rename, then reload while still offline: the app loads from the browser's copy of its own files ([ADR-0019](../04-architecture/adr/0019-offline-app-cache.md)) and the rename is shown. Online again: the server gets it and tab B updates. **Secure contexts only** (HTTPS, or `localhost`): browsers run no service worker on plain `http://` elsewhere, so an offline reload there does not load the app. The rename is still kept, and is shown and sent at the next load once the server answers (within 15 s, without Web Locks; E5). | e2e (held); by hand on the built image (ADR-0019) |
| AC-7 | **Rejection:** a mutation the server rejects reverts in the UI within one round-trip and shows a toast. The base state is unchanged. | e2e |
| AC-8 | **Warm start** with 10k rows is interactive in **< 1.5 s**. **Cold bootstrap** of the reference-scale eager data (≈ 150k rows) completes in **< 10 s** on a LAN. | perf |
| AC-9 | **Catch-up:** a client offline for 1,000 server changes catches up correctly on reconnect, with no duplicates and no gaps. | integration |
| AC-10 | **Resync:** a schema mismatch and a too-old `since` both trigger re-bootstrap, and pending mutations survive it. | integration |
| AC-11 | **Group filtering:** with a fixture that has rows in `team:X`, a client without that group receives none of them in bootstrap, catch-up, or live deltas. | integration |
| AC-12 | **Repo enforcement:** a CI test fails if any code writes to a synced table outside `repo`. | CI |
| AC-13 | The sync inspector shows the queue, `lastSyncId`, and connection state accurately during AC-6. | manual / e2e |

## 10. Metrics & performance

| Metric | Budget | Where |
|---|---|---|
| Commit → broadcast lag | p95 < 20 ms | Server metric `surface_sync_broadcast_lag_seconds` (notification received → rows handed to every connection) |
| `/sync/mutate` server time | p95 < 30 ms per mutation | Server metric |
| Delta apply (100 packets) on the client | < 5 ms | Client perf mark |
| Sync-log lock hold time | p95 < 2 ms | Server metric `surface_sync_lock_hold_seconds`; no automated test (D2) |
| Bootstrap throughput | ≥ 20k rows/s on the client | Perf suite |

## 11. Decisions (open questions resolved with the proposed defaults, 2026-11-06)

| # | Question | Decision |
|---|---|---|
| Q1 | Should mutations go over the WebSocket instead of HTTP POST? | HTTP in v0 (simpler retries and debugging). Revisit if latency matters. |
| Q2 | Should the sync-log `data` column hold full rows or diffs? | Full rows (idempotent upserts). Revisit if log size becomes a problem. |
| Q3 | Should the hub run per process or as a dedicated role? | Per process, with NOTIFY fan-out, so a multi-process setup works too |
| Q4 | (2026-11-06, PLAN-002 S2) What does `data` hold for archive and unarchive? | The full row, like I and U. An unarchive must be able to re-insert a row a client dropped (archived rows need not be in the eager set), and full rows keep every non-delete packet an idempotent upsert. |
| Q5 | (2026-11-06, PLAN-002 S2) How does a change of a row's groups reach clients? | Two packets with consecutive ids: `D` with the old groups, then `U` with the new ones. Users who see both delete and re-insert (one batch); users who only saw the old groups delete; users who only see the new groups upsert. This keeps the hub's filter a plain `groups && clientGroups`. |
| Q6 | (2026-11-06, PLAN-002 S2 review) Which of a row's groups does a client receive? | Only the ones it is in: bootstrap and the hub send `syncGroups` intersected with the connection's groups. The client needs a row's groups to purge it when it leaves a team (sync-protocol §6) and for `p.canSee`, and the intersection answers both. The full list could name a private team the user isn't in (a project shared by several private teams). `sync_log.data` keeps the full list: it is server-only. |
| Q7 | (2026-11-07, PLAN-002 S3) Who may bootstrap? | Signed-in users only; an API key gets `403`. Sync filters by sync groups, and an API key limited to some teams sees public teams' rows through `workspace`, so a bootstrap would hand it rows outside its teams (permissions.md §3.5, §5 item 8). Keys read through the operations API, which applies the team limit. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §4.3, §5.2, M6 gate; not built yet; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* that stays true for a **valid** key. An invalid key (malformed, unknown, revoked or of an inactive owner) gets `401`, like a missing credential. |
| Q8 | (2026-11-07, PLAN-002 S3) How does a row's visibility reach the client, and which models count in the schema hash? | A model that declares a `groups` field receives the row's `sync_groups` there, cut to the connection's groups (Q6); other models get no groups. The registry, and so the hash, includes engine fixtures (`DebugItem`) only outside production, matching `allowInternal`, so a production client's model list never needs the fixture. **Changed 2026-11-07 (approved by the user):** only when a test asks (`startServer(config, { syncFixtures: true })`), in every environment. The web app syncs the production models only, so a dev server whose hash counted the fixture refused it as outdated (session C's check against `pnpm dev`). Internal operations still run outside production; the hub skips their `DebugItem` rows when the fixture isn't synced. |
| Q9 | (2026-11-07, PLAN-002 S4) Who may open the WebSocket? | The same actors as bootstrap (Q7): signed-in users. An API key gets `403` before the upgrade, because its team limits are not sync groups. Only a missing session is answered after the upgrade, with `4001` (E10), because a browser can't read a refused upgrade's status. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §4.3, §5.2, M6 gate; not built yet; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* an invalid key on `/sync/ws` is handled like a missing session today: the upgrade is accepted, then closed with `4001`. A valid key is still `403` before the upgrade. |
| Q10 | (2026-11-07, PLAN-002 S4) What if a client's `since` is ahead of the server's head? | `resync(too_old)`. It happens after the database is restored from a backup, when the client holds rows the server no longer has; a full bootstrap makes it match the server again. A `since` ahead of `broadcastedUpTo` but not of the head is normal (the bootstrap read a newer head than the hub has delivered) and is not a resync. The check is best effort: once the restored database has written past the client's `since`, the ids overlap and it can't tell. A database epoch id in `sync_state`, checked on connect, would close that gap (Later). |
| Q11 | (2026-11-07, PLAN-002 S5) How many results does `client_mutations` keep for replay? | The results of the last 100 seqs, the largest batch, so a resent batch always finds all of its results (the plan said "the last batch"; this also covers a resend that overlaps two batches). An older seq, which a client that follows the protocol never resends, gets an error result, `CONFLICT`, saying it was already processed. Approved by the user (2026-11-07). |
| Q12 | (2026-11-07, PLAN-002 S5) What if a mutation in a batch is rate-limited? | The batch stops, and the whole request gets `429 RATE_LIMITED` with `Retry-After`. Mutations before it are committed and are replayed when the batch is resent; the rest are not rejected. **Exception (2026-11-30, SPEC-023 §5.2, M2 gate; not built yet):** for an operation whose `rateBucket` is `recent` (`recent.record`, `recent.remove`; SPEC-003 §9), `executeSynced` records `RATE_LIMITED` as that mutation's final rejected result under its `(clientId, seq)` (no `Retry-After`), the batch goes on, and a replay returns the same result; the client's queue treats it as any rejected mutation. Every other bucket keeps the `429`, and `recordable()` still excludes `RATE_LIMITED` of those (and the `RespaceNeeded` rerun of SPEC-003 §6). The limit is the operations API's (SPEC-003 §9: 120 mutations a minute per user, from one bucket shared with `/api/ops`), counted per mutation, so a client that comes back with more than 120 queued changes needs about a minute per further 120. Approved by the user (2026-11-07). |
| Q13 | (2026-11-07, PLAN-001 S9 security review M1 and its review; the fix chosen by the user) What does a connection do when its user's groups change, before `G` packets (M7)? | It gets `resync(groups)`, then nothing more, and the client bootstraps again with its current groups, which also drops the rows of a team it left. A connection's groups are read once, before the upgrade, so without this a member removed from a private team went on receiving its rows, and one removed while away kept them. The hub resyncs: **(a)** a connection whose user is named by a new membership row of a private team, live or in catch-up, whatever its groups (catching up across its own join, the replica lacks the team's earlier rows); **(b)** every connection in a private team's group when one of its memberships is deleted (a deleted row has no data, Q4, so the hub can't tell whose it was); **(c)** at connect, a connection for which a private team outside its groups lost a member after its `since`, up to the head (it may be the user, removed while the socket was closed: asleep, in backoff, during a deploy; the removal is invisible to their new groups). Membership changes are rare, so the cost is an occasional extra bootstrap for people who weren't affected; it grows with bootstrap size and is worth revisiting when issues make bootstraps heavy. |
| D1 | (2026-11-06) Write e2e (Playwright), smoke and integration tests now? | No, by decision of the user, for faster development; they are added later. Tests that need a browser, a running stack or Postgres (`e2e`, `e2e perf`, `perf`, `smoke`, `manual / e2e`, `integration`) are **held**: no test is written for them yet, and the slice notes in "As built" whether the behaviour was checked by hand. Not held: unit and property tests (including the unit parts listed for held criteria), the sync property suite (SPEC-002 AC-2/AC-3) and private-team leak tests (SPEC-002 AC-11, `permissions.md` §5), which may use Postgres. Existing integration tests are kept. See [plans README §6](../07-plans/README.md#6-testing-hold-e2e-smoke-and-integration). |
| D2 | (2026-11-07, by decision of the user) Keep the test that asserts the sync-lock budget (`sync-lock.perf.int.test.ts`)? | No, it was removed. It failed in a full `pnpm test:int` while several sessions shared the machine (0–55 % of holds under 2 ms) and passed when run alone. The budget in §10 stands and is read from the server metric. |
| D3 | (2026-11-12, M1 gate, SPEC-011 §5.5) How does archive state reach the client? | `archivedAt` is a synced field on models that archive, and the client derives `$archived` from it. `A` and `V` packets carry the full row (already in `sync_log.data`, Q4), sent through `clientRow` so groups are cut as in Q6; a `V` for a row the client doesn't hold inserts it. Restore emits `V`; no edit changes archived state. Sync-protocol v0.7. |
| D4 | (2026-11-12, M1 gate, SPEC-015 Q2, the user's decision) Does purging an issue log a `D` for each content row? | No. Its eager rows (the Issue, its Attachments) log a `D` each; its content rows log none, and the client drops content whose Issue is absent after a batch (sync-protocol §4.2). A stated exception to architecture rule 2 ([ADR-0022](../04-architecture/adr/0022-purge-content-unlogged.md)); the per-row path stays in the code, off by default. |
| D5 | (2026-11-12, M1 gate, SPEC-012 Q3, the user's decision) Is the local replica deleted on sign-out? | Yes, on an explicit sign-out, after a warning when changes are unsent; a session expiry or revoke keeps it (§3.7). |

### Changes after acceptance

| Date | Change | Why |
|---|---|---|
| 2026-11-06 | **E1:** `prev > lastSyncId` is a gap (reconnect); `prev ≤ lastSyncId` skips packets with `id ≤ lastSyncId` and applies the rest. It used to say `prev ≠ lastSyncId` means reconnect. **E10:** also covers a session revoked while offline: the hub accepts the upgrade and closes with `4001`. **E12** added. | PLAN-002 S7 reviews. An overlapping or resent message is harmless, so reconnecting on it only adds churn. A browser cannot see a refused upgrade's status, so a `401` would make the client retry forever. A bad row used to make the client reconnect forever with no visible error. Protocol side: [sync-protocol.md](../04-architecture/sync-protocol.md) v0.4. Approved by the user. |
| 2026-11-06 | **§3.6:** the queue flushes once the socket is open, not after catch-up. **E5:** queues are adopted by the next tab (Web Lock, or a 15 s lease). | PLAN-002 S8. The protocol has no "caught up" signal, and confirmation already waits for the replica to reach each commit, so the order does not matter. Without adoption, a reload would leave its queue behind, and E4's resend under the same `clientId` could not happen. Decided at the start of S8 (the user chose Web Locks + lease). Approved by the user after the S8 review. |
| 2026-11-06 | **E5:** without Web Locks, only queues with pending mutations are adopted, also on later lease renewals; a tab whose empty queue was taken carries on with a new one. **AC-6:** qualified for plain-HTTP origins (within 15 s). | PLAN-002 S8 review (M1). A reload there may not end its lease, so the reloaded tab first starts a new queue; adopting on renewal makes the offline rename reappear within 15 s instead of never in that session. Adopting empty queues fenced frozen tabs for nothing. Approved by the user after merge (2026-11-07). |
| 2026-11-07 | **§4.5** (bootstrap) added; decisions **Q7** (API keys get `403` on bootstrap) and **Q8** (a row's groups travel in the model's `groups` field; engine fixtures count in the registry and schema hash only outside production). | PLAN-002 S3. §4 did not say who may bootstrap or how a row's visibility reaches the client, and the hash had to match a client whose model list leaves the fixture out in production. Approved by the user after the S3 review (2026-11-07). |
| 2026-11-07 | **AC-3:** qualified to mutations stored in the replica. | PLAN-002 S9 review (m1). The simulation now crashes tabs between storage calls, also after a dispatch but before its mutation is stored; no engine can keep a mutation it never wrote down. A stored mutation is never lost or applied twice. Approved by the user (2026-11-07). |
| 2026-11-07 | **E13** added: a bootstrap with no response within 30 s is abandoned. | PLAN-002 S9 second review. The sync simulation found a hung bootstrap leaving a tab loading for good: a cold start never failed, so the app's "Try again" never showed, and a stuck resync blocked every later start and resync. Same deadline as a mutate request. Approved by the user (2026-11-07). |
| 2026-11-07 | **§4.4:** the mutate request carries the CSRF token; `403 CSRF_INVALID` renews it once. | PLAN-001 S3 adds CSRF to every cookie-authenticated unsafe request (SPEC-001 §6.1, Q7, proposed by session A). Without the header every mutation would be refused and retried forever once S3 and S5 are on `main`. Client side in the PLAN-002 S8 follow-up (CSRF). Approved by the user (2026-11-07). |
| 2026-11-07 | **§5.1:** the inspector panel and the UI hooks live in a new package, `@surface/sync-react`; `sync-client` exports framework-free adapters. **§5.4:** server lag, recent packets and IDB size defined. | PLAN-002 S10. `sync-client` is headless and `ui` may import only `domain`, so neither can hold a React panel ([ADR-0017](../04-architecture/adr/0017-sync-react-package.md)). Packets carry no server time, so lag is measured on the tab's own confirmed mutations, from their last send (S10 review: from dispatch, a change made offline showed hours of lag). Package chosen and §5.4 definitions approved by the user (2026-11-07). |
| 2026-11-07 | **§4.5 Registry, Q8:** engine fixtures (`DebugItem`) are synced only when a test asks (`syncFixtures`), no longer in every non-production server. Approved by the user. | Session C's check: the web app against `pnpm dev` always got `ClientOutdated`, since the dev server's schema hash counted the fixture and the client's doesn't. Session D's real-server test entry passes the option. |
| 2026-11-07 | **§4.4:** the CSRF note no longer says "pending until PLAN-001 S3 is on `main`"; the server checks the token since S3. Status only, no behaviour change. | PLAN-001 S3 is on `main`. Approved by the user (2026-11-07). |
| 2026-11-07 | **§4.4** rewritten for `POST /sync/mutate` as built: API keys `403`; a `clientId` belongs to its first user (`403` for anyone else, on the socket too); per-mutation transactions lock the client's row first; rejected mutations are recorded and not run again; a mutation that changes nothing is confirmed at the newest `sync_id` the user receives (first written as the global head, which a client may never reach: S5 review M1). Decisions **Q11** (keep the last 100 results) and **Q12** (a rate limit stops the batch with `429`). | PLAN-002 S5. §4.4 did not say what happens to a rejected mutation, who owns a `clientId`, or how concurrent resends are kept apart. Q11 and Q12 approved by the user (2026-11-07). |
| 2026-11-07 | **Q13** added: `resync(groups)` when a private team's membership may change a connection's groups, including a removal or join while the socket was closed. **E10:** a session revoked during the upgrade still closes the socket. | PLAN-001 S9 security review (M1, L2): a removed member's open socket kept receiving the team's rows, and a sign-out during the upgrade left the socket open. Server only; the client already handles `resync`. Fix chosen by the user (2026-11-07). |
| 2026-11-07 | **AC-6:** the offline reload loads the app from the offline app cache (ADR-0019). Secure contexts only: on plain `http://` (not `localhost`) there is no offline reload, and the 15 s qualifier (E5) moves to the next online load there. | The PLAN-005 S8 review found the built image had no offline reload (only the dev stack did). PLAN-005 S9 (C) adds the service worker; C checked AC-6 by hand on the built image (server stopped, rename, reload, rename shown, saved 8 s after restart). Approved by the user. |
| 2026-11-12 | **E14** added: the client names its user on bootstrap, mutate and the socket, and the server refuses another session's user (`401`, or `4001` on the socket) before doing anything, and before the `clientId`-owner check; no `userId` gets `426`, or `resync(schema)` on the socket (§4.3, §4.4, §4.5). | A real-server repro (session D2): a tab's queue and socket carried on under whoever signed in next on the browser. With a `clientId` nobody had registered, the next user's cookie committed the first user's offline changes as the next user and opened a socket with the next user's deltas into the first user's replica (a leak, permissions.md §5). A registered `clientId` got `403` forever instead. Protocol side: [sync-protocol.md](../04-architecture/sync-protocol.md) v0.5. Approved by the user (2026-11-12), the `426` for old clients included. |
| 2026-11-12 | **§3.5:** a rejection carries the server's `error.issues` when it sends them (sync-protocol v0.6), in the dispatch's outcome and in `onRejected`. | E's handoff (PLAN-001 S6 review finding 8): a form couldn't show a server refusal on the field it names, though `/api/ops` returns the issues. Additive; the server part is A's (built 2026-11-12, PLAN-001 S6 follow-up). |
| 2026-11-12 | **§3.3, §3.5:** `dispatch` takes `options.reportRejection`; when it answers `false` at the rejection, the app's handler (the shell's toast) isn't called. The inspector still lists the rejection. | Approved by the user. PLAN-001 S8 known issue (C's handoff to D, PLAN-005 S7 follow-up): a refused "Create team" showed the shell's toast and the dialog's inline error. Forms that show the refusal themselves (create team, team General, profile, workspace name, avatar and logo) pass it while they wait. Additive. |
| 2026-11-12 | **M1 acceptance gate.** **§2:** content models are delivered by SPEC-011 and SPEC-013; BroadcastChannel moves to "Later"; the partial bootstrap arrives in M1 for team subscriptions (ADR-0020), `G` packets stay M7. **§3.7** (new) and **§5.1:** an explicit sign-out deletes the replica database (D5). Decisions **D3** (archive state on the wire, full `A`/`V` rows) and **D4** (a purge logs no `D` for content rows). | SPEC-011 §12 (Q16, §5.5), SPEC-012 §12 (Q3), SPEC-015 §12 (Q2). Protocol side: [sync-protocol.md](../04-architecture/sync-protocol.md) v0.7 and v0.8. Decided by the user (2026-11-12). |
| 2026-11-30 | **M2 acceptance gate** (SPEC-022 and SPEC-023 §12; **not built yet**). **§2:** undo / redo is specified by SPEC-022. **§3.3, §3.5:** queue entries get a stable `localKey`; `dispatch` takes `onResult`; the queue gains `revise`; outcomes gain `withdrawn`, and `confirmed` carries `skipped`; `PendingRecord` gains `localKey`, `skipped`, `acked`. **§3.4, §4.4:** an ack for an operation that declares `skips` keeps the entry until the result arrives; a kept result includes `skipped`. **§4.4, Q12:** a rate-limited `recent` mutation is a final rejected result, not a `429` for the batch. **§5.4, E5:** the inspector shows `localKey` and `acked`; adopted entries are never revised. | [ADR-0029](../04-architecture/adr/0029-bulk-issue-operations.md), [ADR-0030](../04-architecture/adr/0030-undo-redo-inverse-operations.md), SPEC-022 §12 and SPEC-023 §12, accepted at the M2 gate (2026-11-30). |
| 2026-11-30 | **M6 acceptance gate** (SPEC-060 §12; **not built yet**). **§4.4, Q7, Q9:** a valid API key still gets `403` on sync; an invalid one gets `401`, or `4001` on `/sync/ws`; the sync path refuses `secretOutput` operations. | SPEC-060 §4.3 and §5.2: [ADR-0032](../04-architecture/adr/0032-api-keys.md). |
