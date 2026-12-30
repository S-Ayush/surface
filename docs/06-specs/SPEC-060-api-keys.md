# SPEC-060: Personal API keys

Status: **Accepted** (2026-11-30, M6 acceptance gate) · Milestone: **M6** · Date: 2026-11-30 · Revised 2026-11-30 (plan review: which user-row locks exist, §4.6; unit tests for checks that aren't about private teams, §5.5, AC-10 and AC-13; E17. No rule changed)
Implements: FR-API-02 (bearer access to the API that exists since M0), FR-API-03 · FR-MCP-04 (attribution, with SPEC-061) · NFR-13, 14, 16
Depends on: SPEC-003 (executor, key scope, idempotency, rate limits), SPEC-001 (sessions, CSRF, settings), SPEC-014 (files)
Unblocks: SPEC-061 (MCP)
Related: [ADR-0005](../04-architecture/adr/0005-api-surface.md) · [ADR-0007](../04-architecture/adr/0007-auth.md) · [permissions §3.5](../03-domain/permissions.md) · [domain-model §4.16](../03-domain/domain-model.md) · SPEC-021 to SPEC-023 (M2, accepted 2026-11-30, §5.4) · ADR-0032 (new, §12)

---

## 1. Problem & goal

Surface already publishes every operation at `POST /api/ops/:name`, but only a signed-in browser can call it. Scripts and AI clients need their own credential. This spec adds **personal API keys**: a person creates a named key, chooses what it may do and which teams it may reach, copies it once, and can revoke it at any time. Admins can see and revoke every key, and choose whether Members may create them.

A key acts as its owner and never sees or does more than the owner can. The central constraint is that **a leaked key must not become an account takeover**. A key can't create another key, change a password or a role, invite anyone, add anyone to a team, or make a reset link. A stolen browser session alone can't create a key either, because that needs the password (Q9).

## 2. Scope

**In scope**

- The `ApiKey` entity, its token format, and how it is stored.
- Bearer authentication on the operation and file routes (§4.3), and how it works with cookies and CSRF.
- `apiKey.*` and `apiSettings.*` operations (§6).
- **Session-only operations** (§5.2): operations that no key may call.
- Workspace-wide operations that a key limited to some teams may not call (§5.3).
- Uploads and downloads with a key (SPEC-014 D21 and D25 left these to M6).
- Settings → Account → Security (your keys) and Settings → Workspace → API (Admins).
- What happens to keys when their owner's password, role, teams or account changes.

**Out of scope**

- The MCP endpoint, its tools and its on/off setting: SPEC-061.
- Outgoing webhooks (FR-API-04): held. Architecture rule 5, FR-OPS-09 and NFR-16 allow outbound calls only to SMTP. They need the user's decision and an ADR first.
- CSV import and export (FR-API-05, 06): a later M6 spec.
- OAuth, service accounts, and keys that belong to no person.
- Sync with a key: `/sync/*` keeps answering `403` (SPEC-002 Q7).
- The audit log page, and deactivating users: M7. §4.5 states what M7 must do with keys.

## 3. User flows

### 3.1 Create a key

1. Open **Settings → Account → Security**. Linear keeps personal API keys on its equivalent page, "Security & Access". Or choose **Create API key…** in `Mod+K`, which opens that page with the dialog open.
2. In the **API keys** section, choose **New API key**. The dialog asks for:
   - **Name**: required, 1–64 characters after trimming. Two keys may share a name.
   - **Permissions** (Q8, §5.6), as in Linear: **Full access** or **Only selected permissions**: **Read**, **Write**, **Admin**, **Create issues** and **Create comments**. Surface shows Admin only to Admins. The form starts with only **Read** selected. Linear's docs don't give its default, so this is Surface's choice. At least one permission is required.
   - **Allow destructive actions**: Surface's own switch, off by default, with the help text "Delete issues, comments, labels and more." It is available with Full access, Write or Admin.
   - **Team access**: **All teams you can access** (default) or **Only selected teams**, with a team picker. At least one team is required, and at most 50 are allowed.
   - **Current password** (Q9). A wrong one shows "Your current password is not right. Check it and try again." and counts towards the sign-in lockout, as when changing a password.
3. **Create** shows the whole key once, with **Copy** and the text "Copy this key now. You won't be able to see it again." Closing the dialog discards it from memory. It is never written to the replica, IndexedDB, browser storage, the URL or a log.
4. The key appears in the list: name, `sfc_AbCd…`, permissions, team access, when it was created, and when it was last used ("Never used").

A key can't be edited (Q6). To change its permissions, create a new one and revoke the old one.

Keyboard: the dialog follows SPEC-005's dialog rules. Focus starts in Name, `Mod+Enter` creates, and `Esc` closes. Once the key is shown, focus moves to **Copy**, and `Esc` closes the dialog only after the key was copied; before that it asks "Close without copying the key?".

### 3.2 Revoke a key

**Revoke** on a row asks for confirmation: "Revoke "Deploy script"? Anything using this key will stop working." The key stops working from the next request (§4.4), and the row leaves the list. Revoking can't be undone.

### 3.3 Admins: Settings → Workspace → API

1. **Member API keys**: a switch, "Members can create API keys", on by default (Q2). As in Linear, it never applies to Admins. Turning it off stops Members creating keys. Existing keys keep working until someone revokes them (Q3).
2. **API keys**: every active key in the workspace: owner, name, prefix, permissions, team access, created and last used, with **Revoke**. The secret is never shown.
3. **MCP**: the switch that SPEC-061 adds.

When Members can't create keys, a Member's Security page says "An Admin has turned off API keys for Members." in place of the button. Their existing keys stay listed, and they can still revoke them.

### 3.4 Use a key

```sh
curl https://surface.example.com/api/ops/issue.get \
  -H "Authorization: Bearer $SURFACE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"input":{"issue":"ENG-42"},"fields":["identifier","title"]}'
```

The examples in `docs/ops/api.md` read the key from an environment variable. They never put it in a URL. The plan checks this example against `issue.get`'s input.

## 4. Domain & authentication

### 4.1 `ApiKey` (server-only)

> **Built in PLAN-060 S3a (see its note for test results):** the Drizzle tables `api_keys` and `api_settings` and the foreign key on `issue_history.api_key_id`, created by migration `0019_api_keys`. Choices this table left open are in PLAN-060 S3a's "As built" note: the foreign keys to `users` are `ON DELETE RESTRICT`, there is a partial index on a user's active keys, and the token and hash helpers are in `apps/server/src/auth/api-keys.ts`.

| Field | Type | Rules |
|---|---|---|
| `id` | uuid | UUIDv7, made by the server |
| `userId` | User | The owner. Never changes |
| `name` | text | 1–64 characters, trimmed |
| `prefix` | text | `sfc_` and the first 4 characters of the random part. For display only, never for lookup |
| `keyHash` 🔒 | text, unique | SHA-256 of the whole token, hex. Never in an output, an event or a log |
| `permissions` | `text[]` or null | **Null means full access.** Otherwise 1–5 different values from `read`, `write`, `admin`, `create_issues` and `create_comments` (a `CHECK` refuses an empty array and unknown or repeated values) |
| `allowDestructive` | bool | Only with full access, `write` or `admin` (a `CHECK` constraint) |
| `teamIds` | `uuid[]` or null | **Null means every team.** Otherwise 1–50 ids (a `CHECK` refuses an empty array) |
| `createdAt` · `lastUsedAt?` | instant | |
| `revokedAt?` · `revokedById?` | instant, User | Set together, except after a password reset or deactivation (§4.5), when `revokedById` is null. A password change that revokes keys sets it to the owner |

- **Server-only, not synced (Q1, ADR-0032).** domain-model §2 lists ApiKey as user-scoped. But every write to a synced row is logged and broadcast, and `lastUsedAt` changes whenever a key is used (SPEC-001 keeps password hashes in their own table for the same reason). So keys follow Session and Invite: they are read through operations and never reach the replica. This also leaves the schema hash alone while M2 adds its models.
- **Null and empty must never be confused**, in `teamIds` or `permissions`. `ApiKeyScope.teamIds` used an empty list for "every team" until PLAN-060 S1 (2026-11-30), so only null may map to it. No cleanup may remove ids from `teamIds`: an emptied list would turn a limited key into an unlimited one. An id that no longer names a visible team simply matches nothing.
- **Rows are never deleted**, because history refers to them. `issue_history.api_key_id` gets the foreign key that SPEC-011 left for M6, with no `ON DELETE` action. That is a foreign key from a synced table to a server-only one. The stored **key id isn't a secret**: it can reach people who can see the issue's history, but it doesn't sign anyone in, and `ApiKeyRef` (§5.1) doesn't resolve it for other Members.
- At most **50 active keys** per user. The check runs under the lock on the owner's user row (§4.6), so two creates at once can't pass it.

### 4.2 The token

`sfc_` followed by 32 random bytes from `crypto.randomBytes` in base64url: 47 characters in all (ADR-0007). It has 256 bits of entropy, so a fast hash is enough, unlike for a password. The server finds a key by the unique index on its hash.

### 4.3 Which routes accept a key

> **Built 2026-12-23 (PLAN-060 S4):** every row except `/mcp` and `/mcp/readonly` (PLAN-061 S2). `HEAD` is treated like `GET`, because Fastify adds it to every `GET` route.

| Route | With `Authorization: Bearer sfc_…` |
|---|---|
| `POST /api/ops/:name`, `GET /api/ops` | Accepted. Actor kind `api` |
| `GET` and `HEAD /files/:id` | Accepted for a key that can read (§5.6), with SPEC-014 §4.2's visibility rule after narrowing |
| `POST /files/upload` | Accepted for a key with Write or full access that covers every team (§5.3) |
| `/mcp` and `/mcp/readonly` | SPEC-061. Actor kind `mcp` |
| `/sync/*` | `403`, as SPEC-002 Q7 says, for a valid key. `401` for an invalid one, except on `/sync/ws`, where an invalid key is handled like a missing session today: accepted, then closed with `4001` (SPEC-002 Q9) |
| Everything else (`/auth/*`, `/setup`, `/api/invite/*`, `/api/openapi.json`, pages, health and metrics) | The header is ignored |

**One request, one credential:**

1. On a route in the first five rows, a header with the scheme `Bearer` (any case) and a token starting with `sfc_` is a key. **The cookie is then ignored completely**, even when the key is invalid: the request never falls back to the session, never extends it, and never sets a cookie.
2. Any other `Authorization` header is treated as absent, on every route but `/mcp`. Some installs sit behind a proxy that adds `Basic` or its own `Bearer` token to every browser request. Those people must still be able to sign in. Cookie requests keep their CSRF check.
3. **The CSRF check is skipped exactly when rule 1 applies, and always on `/mcp` and `/mcp/readonly`**, which never use cookies (SPEC-061 §4.2). This is safe because the cookie isn't used in either case. One shared function decides, and both the CSRF hook and the actor resolver call it, so the two can't disagree. **It uses the route Fastify matched (`request.routeOptions.url`) and the method, never the raw URL**, so a differently written path can't skip the check on another route. It runs before any session lookup, because today's hook extends the session when it looks it up. An `sfc_` header on any other route, or on a path that matches none, doesn't skip the check.
4. Surface sends no CORS headers, so another site's page can't send the header.

**An invalid key** (malformed, unknown, revoked, or its owner is inactive) always gets the same answer: `401 UNAUTHENTICATED`, "This API key isn't valid. Check it, or create a new one in Settings → Account → Security.", with `WWW-Authenticate: Bearer realm="Surface"` and `Cache-Control: no-store`. A token with the wrong length or characters is refused without a database lookup. The order of checks doesn't change: while the server starts or before setup, the answer is still `503`.

**What has to change in the code:** today's `ActorResolver` returns an actor or nothing, so it can't tell "no credential" from "invalid key". The file routes use the session directly. Both need one shared resolver with three answers: an actor, no credential, or an invalid key. The operation, file, sync and MCP routes all use it.

Every response from an operation with `secretOutput` also carries `Cache-Control: no-store`, including to a browser. Responses to a request made with a key carry `Cache-Control: no-store`, except file downloads, which keep SPEC-014's `private, no-cache`, and add `Vary: Authorization, Cookie`.

### 4.4 Building the actor

One query per request reads the key, its owner, and the owner's current role, memberships and public teams, as the session query does. The owner must be active and the key not revoked. `userActor({ …, via: { kind, apiKey } })` builds the actor, and it has no `sessionId`.

So a revoked key, a role change, or leaving a private team applies **from the next request**. A request that has already passed authentication may finish.

`lastUsedAt` is updated at most every 5 minutes, by a conditional update that doesn't delay the request. If it fails, the server logs a warning without the token and the request continues. It is a server-only column, so no `sync_log` row is needed. This follows how sessions work and isn't a third exception to rule 2, which covers synced tables only.

### 4.5 When the owner changes

| Event | Effect on keys |
|---|---|
| Password **changed** in settings | None, unless the person ticks **Also revoke my API keys**, which is off by default (Q4). Then every key is revoked in the same transaction |
| Password **reset** through a link, emailed or made by an Admin | **Every key of the user is revoked** in the reset's transaction (Q4). A reset is how someone recovers an account, and a key made by an intruder must not survive it |
| Admin becomes Member | Keys keep working with a Member's permissions, even when Member API keys are off |
| Owner leaves a private team | The key loses that team from its next request |
| Owner joins a private team | A key for all teams gains it. A limited key gains it only if its id is already in `teamIds` |
| Team becomes private or public (M7) | Follows the owner's visibility. `teamIds` doesn't change |
| Owner deactivated (M7) | Keys fail at once, because the owner is inactive. M7 also revokes them ([state-machines §6](../03-domain/state-machines.md)), so reactivating the person doesn't bring them back |

The page for choosing a new password after a reset says: "This also signs you out everywhere and revokes your API keys."

### 4.6 Locking

> **Built in PLAN-060 S3a (see its note for test results):** rules 1, 3 and 4 for the password reset (`handlers/account/reset.ts`) and rule 1 for `user.changePassword` with `revokeApiKeys`. Rules 2, 5 and 6 (`apiKey.create`, `apiSettings.update`, `apiKey.revoke`) are built in S3b (2026-12-01, code and unit tests done, Postgres tests written and not run yet; see its note in PLAN-060). The race tests are in `apps/server/test/api-key-races.int.test.ts` and need migration `0019_api_keys`.

Mutations run at `READ COMMITTED`. Before PLAN-060 S3a, a password reset didn't lock the user row. Without that lock, a create running at the same time could still see the session that the reset is ending, and add a key after the reset had revoked the rest. **That key would survive the reset.** So these rules are required:

1. `apiKey.create`, a password reset, and a password change that revokes keys **first lock the owner's user row, with `FOR NO KEY UPDATE`**. `issueLink` and drafts already lock it this way. It doesn't block the foreign-key checks of other inserts, such as a new session.
2. **After it gets the lock, `apiKey.create` runs new queries** to check that its session still exists and hasn't expired, that its owner is active, and that the password is right. **It also reads the owner's role again.** That role, not the one from the start of the request, decides whether the key may have Admin and whether the Member setting applies. Otherwise, an Admin who was made a Member while waiting could still create an Admin key. If the session has ended or the owner is inactive, it fails with `UNAUTHENTICATED`. Then it locks the settings row (`FOR SHARE`, Members only), counts the keys and inserts the new one.
3. **A reset locks the user row before it uses the link.** It first reads the link's user id without locking anything, then locks the user, and only then runs `useLink`, which checks the link again. The order matters because `issueLink` locks the user and then deletes the user's links. A reset that used its link first would lock them the other way round, and the two could deadlock.
4. The reset sets the password, ends sessions and revokes keys while it holds the lock, in one transaction.
5. `apiSettings.update` locks the settings row with `FOR UPDATE`.
6. `apiKey.revoke` runs one `UPDATE … WHERE revoked_at IS NULL RETURNING`. Only the call that changes a row records an event and an audit line. It doesn't need the user lock.

7. *Changed 2026-12-01 (SPEC-001 E16, D15; the user's decision is quoted there; the lock modes and order here are implementation choices; the race outcomes below are from reading the lock rules and are checked only on a model, not on Postgres):* **using a magic link locks like password sign-in.** It reads the link's user without a lock, locks the user's row (`FOR NO KEY UPDATE`), then locks the `user_credentials` row `FOR SHARE` in a new statement, then runs `useLink`, which checks the link again; then it inserts the session and, last, deletes the browser's previous session, which can belong to another user. A reset and a password change **delete the user's unused magic links** after their own locks and checks (a change: after the password row's lock and the check), in the same transaction, for `revokeApiKeys` true, false or left out. **A password change without `revokeApiKeys` still doesn't lock the user's row** (rule 1). It waits for a link use at the password row instead: the link use holds that row `FOR SHARE`, the change takes it `FOR UPDATE`. If the link use goes first, the change then ends its session; if the change goes first, the link use finds its link deleted and makes no session. The exception is a link requested during the change: it can survive and sign in once the change has committed (the user's decision of 2026-12-16, SPEC-001 E16). A magic-link session alone still can't create an API key: rule 2 checks the current password.

*Changed 2026-12-16 (SPEC-001 E17, D16):* a password change also deletes the user's unused **reset** links, so a reset locks the password row (`FOR NO KEY UPDATE`) after the user's row and before it uses its link.

The lock order is always user, then password, then link, then settings, then keys. Using a magic link follows it too (rule 7): user, then password row, then its link row, then sessions. **This analysis of the magic-link locks comes from reading the code and has not been tested on Postgres** (the unit tests run on a model of the lock rules). A link use, a reset and a change with `revokeApiKeys` take the user's row first, so they wait for each other there before touching any link row. `issueLink` holds the user's row, then deletes and inserts link rows. A change that leaves keys alone holds the password row (not the user's row), then deletes link rows. So `issueLink` and that change can wait for each other on a link row, and neither holds a lock the other needs next: `issueLink` goes on to insert a new row and commit, and the change goes on to commit. **At most one link row per user and kind is possible:** `issueLink` is the only code that inserts one, under the user's lock, and it first deletes all of that user's rows of the kind (SPEC-001 E9), so a user has at most one at a time, rows from before this change included. The table has no unique index on `user_id`, so this is a rule of the code, not of the database, and a row added by hand would break it. With one row, two transactions can't delete several rows in opposite orders. A link use against a change that leaves keys alone is shown by the credentials lock: the link use holds the password row `FOR SHARE` before it touches its link row, so the change can't hold a link row while the link use waits for the password row. **This fits the project's one lock order (SPEC-011 §4.8).** That order doesn't include `users` rows. `apiKey.create`, the reset and the password change take none of the locks in it. Issue edits only take foreign-key locks on `users` rows, and `FOR NO KEY UPDATE` doesn't block those. Profile, preference and draft changes, and `issueLink`, also lock the person's own row with `FOR NO KEY UPDATE` (a profile change then takes `FOR UPDATE` on it when it saves, which also waits for foreign-key locks), and `user.setRole` locks every active Admin's row in id order. **Password sign-in** (since `838406a7`, SPEC-001 E15) locks the user's row with `FOR NO KEY UPDATE`, then, in a new statement, their `user_credentials` row with `FOR SHARE`. Then it inserts the session and, last, deletes the browser's previous session, which can belong to another user. `user.changePassword` without `revokeApiKeys` doesn't lock the user's row. It locks the password row with `FOR UPDATE`, so it and a sign-in wait for each other there, then it ends sessions. These wait for each other, but none of them then waits for a settings or key row, so they can't form a cycle with these locks. A password change with `revokeApiKeys` isn't in that group: it locks the user's row, then the password row, ends sessions and then locks key rows, in the same order as a reset. (This comes from reading the code.) `apiKey.create` checks the password while it holds the lock, so those changes may wait for that check. `apiSettings.update` is the only operation here that also takes a lock from that order: it locks the settings row first, then the workspace row (when `mcpEnabled` changes, SPEC-061). Nothing may take those two the other way round.

> **Note (PLAN-060 S3a, 2026-12-01; not run on Postgres):** from migration `0019_api_keys` on, an `issue_history` row made by a key also takes `FOR KEY SHARE` on that key's `api_keys` row (its foreign key), as it does on `users` rows. So a bulk revoke (`revokeUserApiKeys`) locks key rows `FOR NO KEY UPDATE`, never `FOR UPDATE`, which conflicts with that share lock and made a revoke wait for history inserts. `NO KEY UPDATE` still excludes another revoke of the same key (a revoke's own `UPDATE` takes the same lock) and doesn't block the foreign-key check. The rules above are unchanged.

The sign-in lockout saves each attempt on a second connection. `apiKey.create` reserves its attempt **before** it locks the user, so it never holds that lock while waiting for a connection to reserve it. Clearing the attempt after a correct password still uses a second connection, as `user.changePassword` does today. If a deadlock makes the operation run again, it reserves another attempt. A correct password then clears them all.

## 5. Sync & permissions

### 5.1 Who may do what

No model is synced and no sync group changes. The settings pages need a connection: offline they show "Available when online".

| Operation | Member | Admin |
|---|---|---|
| See and revoke your own keys | ✅ | ✅ |
| Create a key | ✅ while Member API keys is on | ✅ |
| See and revoke anyone's key, change API settings | ❌ | ✅ |

`ApiKeyRef` takes a uuid only. It resolves the actor's own keys, and any key for an Admin. Anything else is `NOT_FOUND`, worded as for an unknown id. Like `SessionRef`, it has no client resolver.

**Admins and private teams:** an Admin may see that a key exists, but not which private teams it reaches. Outputs give `teamAccess: 'all' | 'limited'`, and `teamIds` lists only the teams **the caller** can see. There is no count of hidden teams. If none is visible, the UI says "Limited access". Owners get the same rule for a team they have left.

### 5.2 Session-only operations

> **Built 2026-11-30 (PLAN-060 S1):** `sessionOnly`, the step 3 check, the catalog and suggestion filter, the OpenAPI marker, lint rule 10, the sync refusal of `secretOutput`, and the pinned lists, for the eight operations below that exist today. `apiKey.*` and `apiSettings.update` are session-only (built in S3b, 2026-12-01). `user.setRole` and `team.leave` are `destructive`. The `no-store` header is S4.

Without this rule, an Admin's key that can make changes could call `user.createResetLink`, `invite.create` or `user.setRole`, even without `allowDestructive`, because none of the three is flagged `destructive`. Each one can turn a leaked key into an Admin account. `allowDestructive` is also the wrong protection: someone who wants a script to delete issues isn't agreeing to let it change roles.

SPEC-003 gains the definition field **`sessionOnly: true`**:

- Only `user` actors (a signed-in browser) and the system actor may call the operation. A key gets `FORBIDDEN` at step 3, before its input is read: "user.setRole can't be run with an API key. Sign in to Surface to do this."
- It is left out of `GET /api/ops` for keys, out of MCP search, and out of "did you mean" suggestions for keys.
- OpenAPI marks it `x-surface-session-only: true`.
- **A registry test pins the exact list**, so adding or removing one is a deliberate change. A lint rule also requires `sessionOnly` on every operation with `secretOutput`, because showing a secret to a script is how it leaks.

| Operation | Why |
|---|---|
| `apiKey.create`, `apiKey.list`, `apiKey.listWorkspace`, `apiKey.revoke` | A key must not create a stronger key, find others, or disable them |
| `apiSettings.update` | Security settings |
| `user.createResetLink` | Takes over any account |
| `user.setRole` | Makes someone an Admin |
| `invite.create` | Returns a link that can create an Admin account (Q5) |
| `team.addMember` | Gives someone else access that **revoking the key doesn't take away**. A leaked key could add an attacker's account to a private team (Q10) |
| `user.changePassword` | Account security |
| `session.list`, `session.revoke`, `session.revokeOthers` | Account security, IP addresses included |

**Also fixed here:** `user.setRole` becomes `destructive: true`. SPEC-003 §3.1 already requires that for role changes, but the code says `false`. A test covers it. `sessionOnly` is what protects it from keys; the flag makes the code match the spec. **`team.leave` also becomes `destructive: true`** (Q10). It is a form of member removal, and someone who leaves a private team can't rejoin without help. The web command menu treats destructive commands differently, so wherever it offers these two operations, it will treat them the same way. That is intended.

A registry test lists every operation that gives **another person** access (today `invite.create`, `user.createResetLink`, `user.setRole` and `team.addMember`) and requires each one to be session-only.

**The sync queue must refuse `secretOutput` operations.** Today nothing stops `/sync/mutate` from running `apiKey.create`, which would make a key and throw away its secret. The executor's sync path rejects these operations with `INVALID_INPUT` before they run. Other session-only operations can still use the queue, which accepts only browser sessions.

### 5.3 Keys limited to some teams

> **Built 2026-11-30 (PLAN-060 S1):** `p.allTeamsKey(action)` on every operation in the table except the upload route (S4), and the pinned list of mutations with no team reference. `ApiKeyScope.teamIds` is `null` for every team; an empty list reaches no team.

SPEC-003 and permissions §3.5 already narrow references, lists and counts in SQL. They don't cover operations that aren't about a team. These now also require a key for all teams, through `p.allTeamsKey()`:

| Operation | Why |
|---|---|
| `team.create` | It would create a team outside the key's limit |
| `workspace.update`, `invite.list`, `invite.revoke` | They affect the whole workspace |
| `user.updateProfile` | It changes the owner's account, not a team's data |
| `POST /files/upload` | A limited key can't read an unclaimed upload (SPEC-014 D25), so it couldn't use it with `attachment.createFile`. D25 would still let it use an inline image, so this rule gives that up for one simple rule (Q12). D25's visibility rule doesn't change |

- `allTeamsKey()` takes the reason to show. Today's fixed text names workspace labels, which would be wrong here. The message becomes "This API key is limited to some teams, so it can't <action>. Use a key for all teams."
- Uploads with any key count towards its owner's SPEC-014 limits, so a leaked key could use up the owner's unclaimed upload allowance until it is revoked.
- `user.updatePreferences` follows SPEC-021 and SPEC-023 (§5.4).
- A new operation with no team reference must state whether a limited key may call it. A registry test lists every public, non-`sessionOnly` mutation that has no team-bound reference, each marked allowed or refused. A new one fails the test until it is added.
- Still allowed: `workspace.get`, `user.me`, `user.get` and `user.list`, because people are visible to everyone (permissions §2). Also `team.suggestKey` (SPEC-001 D2's accepted exception), and the owner's own drafts (ADR-0025).

### 5.4 Rules that M2 owns

M2's specs were accepted on 2026-11-30 but aren't built yet. **This spec links to these rules and doesn't restate them.** M2's shared-doc changes that mention API keys, MCP, rate limits, locks or skipped items were checked on `main` at 6ea4d8d, after the M2 gate. The rate-limit rule needs §12's change, and nothing else conflicts:

- which views, favorites, view preferences and recents a limited key can reach (SPEC-021 §4.4, §5.2, §5.3 and E19, and SPEC-023 §5.2). *A limited key can't use personal views at all, even its owner's, or favorites and preferences that point to one. Nothing here conflicts with that.*
- how `user.updatePreferences` handles `teamOrder` and `homeTeamId` for a limited key (SPEC-021);
- `RateLimiter.take` and `rateBucket` (SPEC-023). They merge before any M6 change to `rate-limit.ts`;
- bulk operations, lenient references and the typed channel for skipped items (SPEC-020, SPEC-022).

The §5.3 registry test must include every operation M2 adds. **AC-8, AC-16 and AC-24 can't be finished until M2's operations and SPEC-023's limiter change are on `main`.**

### 5.5 Leak checklist additions (permissions.md §5)

`api-key-leak.int.test.ts` covers items 1–3. Private-team leak tests are exempt from the testing hold. Items 4 and 5 aren't about private teams, so unit tests cover them.

1. A key never reads or changes a private team its owner isn't in. After the owner leaves a team, the next request gets `NOT_FOUND`, worded as for an unknown id.
2. A key limited to team A can't read or change team B, public or private, through any operation or file route. The same holds when A no longer exists or isn't visible: it never becomes a key for all teams.
3. `apiKey.list` and `apiKey.listWorkspace` never return the id, name or number of teams the caller can't see. Neither does filtering, sorting or counting.
4. Another person's key id is `NOT_FOUND` for a Member.
5. Invalid and valid keys on `/sync/*` get no data.

### 5.6 Key permissions (Q8)

> **Built 2026-11-30 (PLAN-060 S1):** `keyPermission`, the pure rules in `packages/domain/src/permissions.ts` and the pinned permission of every public operation. `ApiKeyScope.scope` is now `permissions`. **Built in PLAN-060 S2; see its note for test results:** keys that can't read (`createOnlyFields`, fixed errors, no `lastSyncId`). The fixed message for each code is in `apps/server/src/executor/create-only.ts`. Their wording is Surface's choice. `CONFLICT` says the request "changed nothing" and, if a `clientMutationId` was sent, to use the same one: every `CONFLICT` from step 7 on ends in a rollback (the handler's archived, deleted or gone checks, a foreign-key race, retries that run out, a failed commit), and a replay writes nothing new. The fixed error has only `code`, `message` and `correlationId`: `operation` and `retryAfter` are left out too, so no `Retry-After` header is sent. Logs and metrics keep the real code.

The names are Linear's. **Linear's docs don't say what each one allows, so these meanings are Surface's.** A permission never gives a key more than its owner has, and never allows session-only operations.

| Permission | Allows |
|---|---|
| **Read** | Every query except Admin ones, and file downloads |
| **Write** | Everything in Read, and every mutation except Admin ones. This includes creating issues and comments, and uploads (§5.3) |
| **Admin** | Everything in Read, and the Admin operations: today `workspace.update`, `invite.list`, `invite.revoke` and `issue.purge`. It **doesn't include Write**. Only an Admin can create a key with it, and it stops working while the owner isn't an Admin |
| **Create issues** | Only `issue.create` |
| **Create comments** | Only `comment.create`, replies included |
| **Full access** | Everything the owner can do with a key, including operations added later |

- Admin covers only operations that **nobody but an Admin** may run. Others, such as `team.update` and `status.*`, let team members or Admins run them. They need Write, and an Admin's key with Write can use them on any team it can see.
- Selected permissions add up. A **destructive** operation also needs `allowDestructive`, whatever the permissions, so `issue.purge` needs an Admin owner, Admin or full access, and `allowDestructive`.
- **In the registry:** `keyPermission` is `read` for queries and `write` for mutations, unless the definition says `admin`. `issue.create` and `comment.create` also name the create permission that allows them. A test pins the permission of every public operation that isn't session-only, so each new one, M2's included, is a reviewed choice.
- The check is step 3, before input is read. The message names what is missing, such as "This API key needs the Write permission to run issue.update." Catalogs, MCP search and suggestions use the same check.
- **In the code:** `ApiKeyScope.scope` becomes `permissions`. Test keys that use `read_write` today become full-access keys. *Done in PLAN-060 S1.*

**Keys that can't read** have only Create issues, Create comments or both. A create's normal answer, or its errors, could show them existing data. So:

- **Results:** `issue.create` returns only `id`, `identifier` and `url`, and `comment.create` returns only `id`. Each definition lists these as `createOnlyFields`. The result is cut after a replay is loaded and before `fields` is applied. Asking for any other field is `INVALID_INPUT`, and nothing runs.
- **Errors:** many messages contain stored values, such as label names or an issue's current identifier, so removing `candidates` isn't enough. For these keys, the executor **replaces every error from step 7 onwards** (references, permissions, the handler and later checks) with one fixed message per code. It removes `candidates`, `issues` and every other detail except `correlationId`. Errors from earlier steps keep their text, because they use only the request, the registry and the key: permission, rate limit, input validation and a reused `clientMutationId`.
- **`lastSyncId`** is left out. It is a counter for the whole workspace, so it would show activity elsewhere.
- **Limit of this rule:** error codes still reveal something. A valid reference works and an unknown one is `NOT_FOUND`, so the key can find out whether something its owner can see exists. `CONFLICT` or `INVALID_INPUT` can also reveal something about its state, such as that an issue is archived or deleted. Things its owner can't see always look unknown.
- **Retries after access shrinks** (SPEC-061 Q5) return no result. This kind of key can't look up what it created, so **a script that ignores the hint and creates the item again makes a duplicate**. The guide says to ask a person to check.

## 6. API

### 6.1 Operations (domain `platform`, all from a signed-in browser except `apiSettings.get`)

| Operation | Kind | Permission | Input → output |
|---|---|---|---|
| `apiKey.create` | m | any. A Member only while Member API keys is on | `{ name, permissions?, allowDestructive?, teams?: TeamRef[], currentPassword }` → `{ key: ApiKey, secret }`. `permissions` is `"full"` or a list of §5.6's values, and defaults to `["read"]`. `allowDestructive` defaults to `false`. Omitting `teams` means all teams. `secretOutput`, with the replay message "This API key was already created, and it is shown only once. Revoke it and create a new one." A wrong or locked password logs `auth.login_failed` with `method: api_key_create` (SPEC-001 §10). Its `ui` and `optimistic` metadata come with the form in PLAN-060 S5. *Added in PLAN-060 S3b (implementation choices).* |
| `apiKey.list` | q | any | `listInput` → your active keys, newest first. Filters: `permissions`, `createdAt`, `lastUsedAt`. Sorts: `createdAt` (default), `lastUsedAt` |
| `apiKey.listWorkspace` | q | 🛡 | `listInput` → everyone's active keys, each with its owner `{ id, name }`. Filters: `userId`, `permissions`, `createdAt`, `lastUsedAt`. Sorts: `createdAt` (default), `lastUsedAt` |
| `apiKey.revoke` | m | owner or 🛡 | `{ key: ApiKeyRef }` → `ApiKey`. `ApiKeyRef` also resolves revoked keys, so revoking one again succeeds, changes nothing and records nothing |
| `apiSettings.get` | q | any | `{}` → `{ memberKeysEnabled }`. SPEC-061 adds `mcpEnabled` and `mcpAvailable`. A key that can read may call it |
| `apiSettings.update` | m | 🛡 | `{ memberKeysEnabled? }` → the settings. SPEC-061 adds `mcpEnabled?`. No change records nothing |

- `ApiKey` is `{ id, name, prefix, permissions, allowDestructive, teamAccess, teamIds, createdAt, lastUsedAt, revokedAt }`. `permissions` is `"full"` or a list, and a key for all teams has `teamIds: []` (PLAN-060 S3b).
- **Refusals by `apiKey.create`:** an empty `teams` list, an empty or repeated `permissions` list, or `allowDestructive` without full access, Write or Admin, is `INVALID_INPUT` naming the field. `admin` requested by a Member is `FORBIDDEN` "Only Admins can create keys with the Admin permission." A Member while the setting is off is `FORBIDDEN` "An Admin has turned off API keys for Members." Its locks are in §4.6, so a create can't slip past a change to the setting. A wrong password is `INVALID_INPUT` on `currentPassword`, and too many are `RATE_LIMITED`. It uses the same checks, lockout and logging as `user.changePassword`, through shared code. The 51st active key is `CONFLICT` "You have 50 API keys. Revoke one you don't use first." A team the caller can't see is `NOT_FOUND`.
- `apiKey.create` and `apiKey.revoke` go over `POST /api/ops/:name`, as `invite.create` does, never the sync queue, which refuses `apiKey.create` (§5.2). The password is never stored, logged or hashed for replays (SPEC-061 §4.7). `apiKey.create` has `ui` (**Create API key…**) and an `optimistic` that predicts nothing (SPEC-001 D6).
- `user.changePassword` gains `revokeApiKeys?: boolean`, default `false` (Q4). *Built in PLAN-060 S3a (see its note for test results); the web checkbox is S5.*
- **Settings storage:** `api_settings`, a server-only table with one row, created by the migration. It holds `memberKeysEnabled`, which isn't a field on the synced Workspace model (Q1). The MCP switch isn't stored here: it stays in the existing synced field `Workspace.mcpEnabled` (SPEC-061 §3.3).

### 6.2 Events, audit and logs

- `apiKey.create` and `apiKey.revoke` emit `api_key.created` and `api_key.revoked` (events.md) and write audit lines after the commit: the key id, the owner, the actor, the permissions and `allowDestructive`, never the name, prefix, hash or secret. A reset that revokes keys writes one `api_key.revoked` line per key, with `reason` set to `password_reset` or `password_change`. `apiSettings.update` writes `api_settings.updated`, a new event name, with the old and new values. *Added 2026-12-30:* each of these lines is also a stored audit entry ([SPEC-071](SPEC-071-audit-log.md)).
- Operation log lines gain `apiKeyId`. `keyHash` and `secret` are redacted (`secret` already is), and a test checks that no log line contains the token, for both successful and failed requests.
- **Attribution:** issue history and the event outbox already store the actor kind and key id. **Comments store only the actor kind.** This spec doesn't add the key id to them, because that would change a synced model. People see "Ada via API". **The key's name isn't shown to other people**: it belongs to its owner, and mcp-design's "(key name)" is dropped (Q7).
- **Rate limits:** SPEC-003's limits apply per key and kind. **A key has one bucket of each name (`query`, `mutation` and M2's `recent`), shared by the API and MCP.** SPEC-003 §9 names buckets `<bucket>:<actorKind>:<who>`, so once MCP exists a key would get twice its limit. For keys, the name becomes `<bucket>:key:<key id>`. People's buckets don't change. This comes after SPEC-023's limiter change (§5.4).

## 7. UI

> **Built 2026-12-23 (PLAN-060 S5):** both screens, the dialog, the confirmations, the command menu entry and the password checkbox. The MCP row waits for PLAN-061. Not checked in a browser: AC-20 is by hand.

| Screen | Route | Contents |
|---|---|---|
| Security | `/settings/account/security` | A new **API keys** section below sessions: the list, New API key and Revoke |
| API 🛡 | `/settings/workspace/api` | Member API keys, all API keys and (SPEC-061) MCP. Members get not-found, as on other Admin pages |

- **States:** loading uses skeleton rows. Empty says "No API keys. Create one to use Surface from scripts and AI clients." An error shows a message with **Try again**. Offline says "Available when online". Creating and revoking show progress and can't be submitted twice. If creating times out, the page says "We couldn't confirm the key was created. Check the list, revoke it if it's there, then try again.", because the secret can't be shown again.
- **Small screens:** below 768 px, rows stack and Revoke stays visible. Nothing scrolls sideways at 375 px.
- **Accessibility:** "Key created" is announced without reading the key aloud. The key is in a read-only, selectable field labelled "API key". Copy announces "Copied". Each Revoke button names its key.

## 8. Edge cases

| # | Case | Behaviour |
|---|---|---|
| E1 | A valid key and a valid cookie for different people | The key's owner acts. The cookie is ignored |
| E2 | An invalid `sfc_` key and a valid cookie | `401`. Never the session |
| E3 | A proxy adds `Basic` or its own `Bearer` to a browser request | Treated as absent. The cookie and its CSRF check apply |
| E4 | `sfc_` on `POST /auth/logout` with a cookie and no CSRF token | `403 CSRF_INVALID`. The key doesn't turn off the check there |
| E5 | A key in a query string | Never accepted. `key` is already redacted from logged URLs |
| E6 | Two `Authorization` headers, or one with a comma-separated list | Never read as two credentials. Node keeps only the first of two headers, and a test pins that. A comma-separated value that starts as rule 1 describes is one malformed key: `401` |
| E7 | A key is revoked during a request | That request may finish. The next gets `401` |
| E8 | Two people revoke one key at once | One change, one event and one audit line |
| E9 | A limited key's teams have all become invisible | It reaches no team data. It never widens |
| E10 | `apiKey.create` is retried with the same `clientMutationId` | `CONFLICT` with the replay message. No second key is created, and the secret isn't stored |
| E11 | The response to `apiKey.create` is lost | The key is in the list. Revoke it and create another |
| E12 | An Admin turns Member API keys off while a Member is creating one | Whichever commits first wins (§6.1). The Member gets a key or `FORBIDDEN`, never an error |
| E13 | A password reset and `apiKey.create` at once | Both lock the owner's user row first (§4.6). If the create goes first, the reset revokes its key. If the reset goes first, the create then finds that its session has ended and fails with `UNAUTHENTICATED`. No key made before or during the reset survives it |
| E14 | A key lacks the permission for an operation, or `allowDestructive` for a destructive one | `FORBIDDEN` (SPEC-003 step 3) |
| E15 | The same `clientMutationId` through two keys of one person | Two separate ids: they are scoped per key (SPEC-003 §9) |
| E16 | A key uploads with `purpose=logo` | Its owner must be an Admin, as for a session |
| E17 | Restoring an old database backup | Keys revoked since the backup work again, and passwords changed since then are the old ones. `docs/ops/backup-manual.md` says to review keys after a restore, and to change or reset again any password that was changed because an account was at risk |
| E18 | A password reset and a request for a new reset link at once | Both lock the user first, so they can't deadlock. If the new link is made first, the old one no longer works |
| E19 | `apiKey.create` is sent to `/sync/mutate` | Rejected with `INVALID_INPUT`. No key is created |
| E20 | A stolen browser session tries to create a key | It needs the password. Wrong guesses count towards the sign-in lockout |
| E21 | The owner of a key with the Admin permission becomes a Member | The key can still read. Its Admin operations are `FORBIDDEN`, and work again if the owner becomes an Admin again |
| E22 | A key that can only create issues retries a create | The replayed result is cut to the same fields |
| E23 | A key that can only create uses an ambiguous assignee or label name, or comments on an archived issue | The fixed message for that error code, with no names, candidates or identifier (§5.6) |
| E24 | An Admin is made a Member while `apiKey.create` waits for the lock | The new role applies: a key with Admin is `FORBIDDEN`, and so is any key if Members can't create them |

## 9. Acceptance criteria

> **Held:** tests that need a browser, a running stack or Postgres are not written for now ([plans README §6](../07-plans/README.md#6-testing-hold-e2e-smoke-and-integration)), except private-team leak tests and the one file the user allowed (Q11). Unit tests use an in-process app and fake stores.

| AC | Criterion | Test |
|---|---|---|
| AC-1 | A token is `sfc_` and 43 base64url characters. Only its hash and 8-character prefix are stored, and no output except `apiKey.create`'s contains the token. | unit |
| AC-2 | §4.3's route table holds for every route, checked against the app's registered routes, so a new route fails until it is listed. Responses have §4.3's `Cache-Control` and `Vary` headers, including file downloads. `/sync/ws` answers as the table says. | unit |
| AC-3 | **Credential choice (property test):** over every mix of route, `Authorization` value, cookie and CSRF token, the request uses at most one credential. An `sfc_` key on a route that accepts keys never falls back to the cookie, and looks up, extends or sets no session. The CSRF check is skipped only there and on `/mcp` and `/mcp/readonly`. Paths include encoded, doubled-slash, trailing-slash and unmatched ones. | property |
| AC-4 | Malformed, unknown and revoked keys, and keys of inactive owners, get the same `401` body (apart from `correlationId`) and headers. A malformed key causes no lookup. | unit |
| AC-5 | Role, membership, revocation and owner status apply from the next request. `lastUsedAt` is written at most every 5 minutes, and a failed write doesn't fail the request. | unit |
| AC-6 | The session-only list is exactly §5.2's. Every one is `FORBIDDEN` for `api` and `mcp` actors, before input is read, whatever the key's scope. None appears in a key's catalog or suggestions. Every `secretOutput` operation is session-only, the sync path refuses it before it runs, and its responses are `no-store`. Every operation that gives another person access is session-only. | unit |
| AC-7 | `user.setRole` and `team.leave` are `destructive`. | unit |
| AC-8 | Every operation in §5.3 refuses a limited key with its own reason and accepts a key for all teams. Every public mutation with no team-bound reference is listed as allowed or refused. *Needs M2's operations (§5.4).* | unit |
| AC-9 | **Narrowing never widens (property test, all cases in every tier):** for any owner, teams and `teamIds`, the pure narrowing functions (sync groups, team references and file access) never give a key more than its owner has. A limited key reaches no team outside `teamIds`, and only null means all teams. AC-10 covers the SQL. | property |
| AC-10 | §5.5 items 1–3 hold against real Postgres. Items 4 and 5 hold in unit tests. | leak (`api-key-leak.int.test.ts`), unit |
| AC-11 | `apiKey.create` gives every refusal in §6.1 with its code, field and message. A replay returns `CONFLICT` and creates no key. | unit |
| AC-12 | Members can't create keys while the setting is off. Admins can, and existing keys keep working. | unit |
| AC-13 | Members see and revoke only their own keys. Admins see and revoke all of them, without learning about private teams (§5.1). | unit. Leak test only for what §5.5 item 3 lists |
| AC-14 | A password reset revokes all the user's keys in its transaction. A password change revokes them only when asked to. Unit tests pin the order of locks, checks and writes in §4.6, but can't prove that the locks work (AC-21). | unit |
| AC-15 | Creates, revokes and setting changes write the events and audit lines of §6.2 once, and only after the commit. No-ops write nothing. No log line contains a token or hash. | unit |
| AC-16 | A key's API and MCP requests share its rate limits. Two keys of one person don't share them. *Needs SPEC-023's limiter change (§5.4).* | unit |
| AC-17 | A key with Write or full access for all teams can upload and attach a file. Other keys can't upload. Downloads need a key that can read, and follow SPEC-014 §4.2. | unit. Leak test only for downloads |
| AC-18 | The secret exists only in the open dialog: never in the store, the sync queue, IndexedDB, browser storage or the URL, and it is gone once the dialog closes. | unit |
| AC-19 | Both screens show every state in §7, hide Admin controls from Members, and pass the axe check in Storybook. | unit, Storybook |
| AC-20 | Keyboard only: create, copy and revoke a key. Then a `curl` call with a key changes an issue, the change appears live in an open tab as "via API", and revoking the key makes the next call `401`. | e2e ⏸ (by hand) |
| AC-21 | Concurrent cases E8, E12, E13, E18 and E24, and the 50-key limit, hold on real Postgres with two connections. | integration (`api-key-races.int.test.ts`, the exception in Q11) |
| AC-22 | Every new operation passes `pnpm registry:lint`, and its examples follow the registry's example rules. | unit |
| AC-23 | `apiKey.create` needs the current password. Wrong, locked-out and correct passwords behave and are logged as for `user.changePassword`, except that the audit line has `method: api_key_create` and says it was creating an API key. The password never appears in a log, event, stored result or input hash. | unit |
| AC-24 | **Permissions (property test, all cases in every tier):** for any set of permissions, owner role and `allowDestructive`, a key can run exactly the operations §5.6 allows, and never more than its owner. Adding a permission never removes one, and full access is never narrower than a selection. The permission of every operation is pinned. *Needs M2's operations (§5.4).* | property, unit |
| AC-25 | **Keys that can't read (property test):** over any stored data, results (replays included) contain only the listed fields, and there is no `lastSyncId`. Every error from step 7 onwards is the fixed one for its code, whatever the resolver or handler said. Cases include ambiguous and deactivated users, ambiguous labels, and archived and deleted issues. | property |
| AC-26 | Operation logs include `apiKeyId`. OpenAPI marks session-only operations. The metric counts accepted and rejected keys, without labels for keys or people. Two `Authorization` headers behave as in E6. | unit |

## 10. Metrics & performance

- Authentication takes one indexed query. The target is under 5 ms p95 on a LAN at the reference scale, measured by hand like the other held timing budgets.
- `surface_api_key_auth_total{outcome}` counts `ok` and `rejected`. It has no key or user label.

## 11. Decisions

There are no open questions. On 2026-11-30 the user accepted every proposed default and asked for Surface to be similar to Linear. Q8's default differed from Linear, so it was asked again and the user changed it. Linear's docs also put personal API keys under Settings → Account → Security & Access (§3.1), and let keys be limited to teams. Where neither this paragraph nor the table mentions Linear, the Linear docs pages we read don't cover the point, and the choice is Surface's.

| # | Question | Decision (2026-11-30) |
|---|---|---|
| Q1 | Are keys and API settings synced? | **No.** They are server-only and read through operations (ADR-0032). Syncing would broadcast every `lastUsedAt` update. |
| Q2 | Can Admins stop Members creating keys? | **Yes**, as in Linear, and never for Admins. It starts on, which Linear's docs don't specify. |
| Q3 | What happens to Members' existing keys when it is turned off? | **They keep working** until revoked. Admins can see and revoke them all. |
| Q4 | What does a new password do to keys? | **A reset revokes them all.** A change keeps them unless the person ticks "Also revoke my API keys". Signing out other sessions never revokes keys. |
| Q5 | May a key create invites? | **No.** |
| Q6 | Can a key be edited, or expire? | **Neither in v1.** |
| Q7 | Do other people see which key made a change? | **No.** They see "Ada via API", as SPEC-011 says. |
| Q8 | Which permissions do keys have? | **Linear's** (full access, or a selection of Read, Write, Admin, Create issues and Create comments) **plus Surface's "Allow destructive actions" switch**, chosen by the user over the PRD's set. Linear's docs give only the names, so Surface defines what each allows (§5.6). |
| Q9 | Does creating a key need the current password? | **Yes.** A stolen session alone can't make a key. |
| Q10 | May a key add people to a team, or make its owner leave one? | **`team.addMember` is session-only, and `team.leave` needs `allowDestructive`.** |
| Q11 | May one Postgres test file for the concurrent cases be written during the testing hold? | **Yes: only `api-key-races.int.test.ts`**, for AC-21 and SPEC-061's AC-14. |
| Q12 | Two smaller limits | **At most 50 active keys per person, and no uploads with limited keys.** |

## 12. Changes to accepted docs on acceptance

These were applied at the M6 acceptance gate (2026-11-30), each marked as not built yet, except the `docs/ops` guides and the backup note. The plan slices write those when the features exist. The M2 changes described in §5.4 were checked on `main` at 6ea4d8d.

| Doc | Section | Exact change | ADR? |
|---|---|---|---|
| ADR-0032 (new) | — | **"API keys: server-only, one credential per request, session-only operations"**: Q1, §4.3's credential rule, §4.6's locking, §5.2, reset revoking keys (Q4), the password check (Q9), and the key permissions with their destructive switch (Q8, §5.6). It adds to ADR-0007 and doesn't supersede it. Add it to `adr/README.md`. | Yes |
| domain-model.md | §2, §4.16 | ApiKey becomes server-only. Fields as in §4.1 (`permissions` replaces `scope`, and null means full access; `teamIds` null means all teams; add `revokedById`). Add ApiSettings (one row, server-only). | ADR-0032 |
| domain-model.md | §7 | Platform: add `apiKey.listWorkspace`, `apiSettings.get` and `apiSettings.update`. | No |
| permissions.md | §2 | Remove "API key metadata" from `user:<id>`. | ADR-0032 |
| PRD | FR-API-03 | Replace "read / read-write" with §5.6's permissions. Team limits, `allow-destructive`, last-used time and revoking stay. | ADR-0032 |
| permissions.md | §1, §3.1, §3.5 | Replace `read` / `read_write` with §5.6's permissions, including the rules for keys that can't read. Admin operations need an Admin owner and the Admin permission or full access. Members create keys only while Member API keys is on. Add session-only operations and §5.3's list. | No |
| permissions.md | §5 | Add §5.5's items, unticked. | No |
| SPEC-003 | §2, §3.1, §5, §6 step 3, §9, §10, §11 | Bearer access is SPEC-060. Add `keyPermission` and `createOnlyFields` (§5.6), and `sessionOnly`, its check, catalog and suggestion rules, the OpenAPI marker and the registry rules. The sync path refuses `secretOutput` operations, and their responses are `no-store`. `allTeamsKey` takes a reason. §9: for keys, replace the bucket name `<bucket>:<actorKind>:<who>` with `<bucket>:key:<key id>`, so the API and MCP share each bucket. New lint rules are numbered from 10, after M2's rule 9. | ADR-0032 |
| SPEC-003 | §4 | Add `ApiKeyRef`. | No |
| SPEC-001 | §3.3, §3.5, §6.1, §6.2, §7, §10 | The CSRF check is skipped only as §4.3 says, based on the matched route. Reset locks the user before using the link (§4.6), and also revokes keys: `AccountStore` gains methods to find the link's user, lock the user and revoke keys. `user.changePassword` gains `revokeApiKeys`, and its form gains the checkbox. `team.addMember` is session-only and `team.leave` is destructive (Q10). §10 gains the audit events and fields of §6.2. `user.changePassword` and `session.*` are session-only, replacing the notes on what a key does with them. `invite.create`, `user.setRole` and `user.createResetLink` are session-only too, and `user.setRole` is destructive. | ADR-0032 |
| SPEC-002 | §4.4, Q7, Q9 | Q7 is unchanged for valid keys. Add: an invalid key gets `401`, or `4001` on `/sync/ws`. The sync path refuses `secretOutput` operations. | No |
| plans README | §6 | The exception the user granted on 2026-11-30 (Q11) for `api-key-races.int.test.ts`. | No |
| SPEC-011, 013, 015, 020, 022, 023 | their API key rules | Where they say a key needs `read` or `read_write`, say it needs the operation's permission (§5.6). `allowDestructive` is unchanged. | No |
| SPEC-011 | §4.8 lock order | Add §4.6's locks: user, then password or link, then settings, then keys. Say that the settings row comes before the workspace row. | ADR-0032 |
| SPEC-011 | §4.4, schema notes | `issue_history.api_key_id` gets its foreign key. | No |
| SPEC-010 | API key rule, E15 | The message for a limited key is §5.3's, because `allTeamsKey` takes a reason. (Row added at the gate.) | No |
| sync-protocol.md | §4.1 to §4.4 | A valid key still gets `403`. An invalid one gets `401`, or `4001` on `/sync/ws` (§4.3). (Row added at the gate.) | No |
| SPEC-014 | §4.2, §6, D21, D25 | Key uploads and downloads as in §4.3 and §5.3. D25's visibility rule stays. | No |
| SPEC-004 | §10 | `apiKeyId` in operation logs, `keyHash` redaction, and the new metric. | No |
| SPEC-005 | §3 routes | `/settings/workspace/api`. | No |
| events.md | `api_key.*` rows | Add `api_settings.updated` (audit only), and the payload rules of §6.2. | No |
| state-machines.md | §6 | Add a key state machine (Active → Revoked). A password reset revokes keys. | No |
| mcp-design.md | §6 | Attribution is "via MCP", without the key's name (Q7). Keys are created in Settings → Account → Security. | No |
| apps/server/src/db/README.md | table list | Add `api_keys` and `api_settings`, both server-only. | No |
| glossary.md | API key | Replace its read and read-write scope with §5.6's permissions. Add **Session-only operation** and **Limited key** (a key with `teamIds`). | No |
| docs/ops | `api.md` (new), `backup-manual.md` | How to use a key, and reviewing keys after a restore (E17). | No |
