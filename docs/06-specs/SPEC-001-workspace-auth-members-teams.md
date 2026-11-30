# SPEC-001: Workspace setup, authentication, members & teams

Status: **Accepted** (2026-11-06) · Milestone: **M0** · Date: 2026-11-06
Implements: FR-AUTH-01, 02, 03, 04, 05, 07, 08, 09 · FR-MEM-01, 02 · FR-TEAM-01, 02, 03, 04 (team creation seeds the workflow) · NFR-13
Depends on: SPEC-002 (sync v0), SPEC-003 (Operation Registry), SPEC-004 (packaging)
Related: [domain-model §4.1–4.4, 4.16](../03-domain/domain-model.md) · [state-machines §6](../03-domain/state-machines.md) · [ADR-0007](../04-architecture/adr/0007-auth.md)

---

## 1. Problem & goal

A team that has just run `docker compose up` must be able to claim the install, log in, invite colleagues, and create teams, **with or without an email server**. That covers PRD journey J1 up to "first team created". Everything else in Surface builds on the users, sessions, and teams defined here.

## 2. Scope

**In scope**
- First-run setup wizard, protected by a setup token
- Email + password login, magic-link login (when SMTP is configured), logout
- Password reset by email, or by an Admin-generated link
- Invites by link or email, with role and optional teams. Accepting an invite creates the account.
- Session listing and revocation, login rate limiting and lockout
- Profile (name, display name, avatar, timezone)
- Roles: Admin and Member. Promote and demote, guarding the last Admin.
- Teams: create (seeding default statuses), update general settings, join and leave, add and remove members
- Seed data: workspace labels *Bug*, *Feature*, *Improvement*

**Out of scope (later specs)**
- Deactivating users and the signup-by-domain policy (M7)
- Private teams (M7). The `private` column exists but is always `false` in M0.
- Workflow and label editing UI (SPEC-010), team triage and cycle settings (M3/M4)
- 2FA (v2), SSO (never)

## 3. User flows

### 3.1 First-run setup (no workspace exists)
1. On first boot, the server generates a **setup token** and logs it prominently:
   `Open https://surface.example.com/setup?token=XXXX-XXXX-… to …`, at `warn` and with the link in a `setupUrl` field (Q4). Alternatively, the operator sets `SURFACE_SETUP_TOKEN`. `surface setup-token` prints a fresh link.
2. Every route redirects to `/setup` until setup is complete (Q5). `/setup` without a valid token shows *"Find the setup link in the server logs"*.
3. **Step 1, Workspace:** workspace name.
4. **Step 2, Admin account:** name, email, password (twice).
5. **Step 3, First team:** team name. The key is auto-suggested (e.g. "Engineering" → `ENG`) and editable.
6. Submit. In one transaction the server creates the Workspace, the Admin user, the Team (with default statuses), the TeamMembership, and the seed labels. The setup token is invalidated, a session is created, and the user is redirected to the team's issues page.

Keyboard: `Enter` advances each step. `Esc` does nothing (setup can't be skipped).

### 3.2 Login
- `/login` shows email and password, plus a **"Email me a login link"** button (only when SMTP is configured).
- Password login: on success, create a session and redirect to `?next=` or home. On failure show the generic *"Email or password is incorrect"*.
- Magic link: `POST /auth/magic-link {email}` **always** answers *"If an account exists, we sent a link"*, so it can't be used to discover accounts. The emailed link opens the page `/login/magic?token=…`, which asks first (a focused **Log in** button, so Enter works) and then sends `POST /auth/magic {token}`, which creates a session (D4).
- *As built (PLAN-001 S4, 2026-11-07):* below the form, **"Email me a login link"** (only with SMTP; it uses the email typed above and goes to `/login/check-email`) and **"Forgot password?"** (always: without SMTP, `/forgot` says to ask an Admin). After signing in with a link the page loads the app again from `/`.

- *As built (PLAN-001 S3 web half, 2026-11-07):* the page shows a refused sign-in's message as the server sends it, the lockout's "Try again in N minutes" included (E13). A server failure or no answer says to check the connection and try again. The magic-link button arrives with PLAN-001 S4's routes.

### 3.3 Password reset
- **With SMTP:** `/forgot` takes an email and always answers the generic message. The email contains `/reset?token=…`, where the user sets a new password. Using it logs out all other sessions.
- **Without SMTP:** `/forgot` explains *"Ask an Admin for a reset link"*. Admin: Settings → Members → ⋯ → **Generate reset link** → copy. The link is valid for 1 hour and single-use. When no Admin can sign in, the operator runs `surface reset-password <email>` (SPEC-004 §9), which prints the same kind of link.
- *As built (PLAN-001 S4, 2026-11-07):* `/reset` asks for the new password twice. Setting it ends every session of the user (E10) and signs this browser in. A user's newest reset link is the only one that works, whoever made it (D5). *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §4.5, §4.6, Q4, M6 gate; not built yet; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* the reset also **revokes every API key of the user**, in the same transaction. It first reads the link's user without locking, then locks the user's row (`FOR NO KEY UPDATE`), and only then uses the link, so it can't deadlock with `user.createResetLink` or end up after a key made at the same time (SPEC-060 §4.6). `AccountStore` gains methods to find the link's user, to lock the user and to revoke keys. The page for the new password says: "This also signs you out everywhere and revokes your API keys."

### 3.4 Invites
1. Admin: Settings → Members → **Invite**. Fields: email (optional; without one, anyone with the link can join once, and enters their own email), role (Member by default), teams (optional, multi-select). Only the teams the Admin can see are offered, and the pending list shows only those (permissions.md §5).
2. The link is always shown once for copying. **With SMTP and an email given**, the invite is also emailed: the email is queued, and sending happens after the answer (E7, D7). The modal says which happened. Settings → Members lists the pending invites. **Invite member…** in the command menu opens the same modal.
3. The invitee opens `/invite/:token` (valid 7 days) and enters name, display name, and password. (Email is prefilled and locked if the invite has one; otherwise it is entered.) The display name is suggested from the name, or the email, until the invitee edits it (D9).
4. On submit: create the User, add the chosen team memberships (D10), mark the invite accepted, start a session, and land on home. A session the browser already had ends, as on sign-in (Q11).
5. Admins can **revoke** pending invites. Inviting an email again revokes its older pending invites (D13). Used, revoked or expired links show *"This invite is no longer valid. Ask an Admin for a new one."* (E4).

### 3.5 Account settings
- **Profile:** name, display name, avatar upload (≤ 2 MB and ≤ 25 megapixels, cropped square; stored as a 256 px WebP, D12; SPEC-004 E10), timezone (default: browser timezone at signup).
- **Security:** change password (requires the current password, and logs out the other sessions) and a **sessions** list (device, IP, last active, "this device") with *Revoke* and *Revoke all others*. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §3.1, §4.5, M6 gate; not built yet):* below the sessions, an **API keys** section (SPEC-060 §3.1). The change-password form gains an unticked checkbox, **Also revoke my API keys**.

### 3.6 Members (Admin)
- List of users: avatar, name, email, role, teams, joined date. Filter by role.
- Actions: change role (Member ↔ Admin), generate reset link. *Deactivate* comes in M7.
- *Changed 2026-11-30 (SPEC-022 §3.11, M2 gate; not built yet):* right-click on a member row, here and in a team's members list (§3.7), opens the `member` commands of SPEC-022 §3.11, built from the same sources and availability rules as `Mod+K`. The slice that builds the menu adds the missing `Mod+K` commands.

### 3.7 Teams
- **Create team** (any member): from the sidebar *+*, or `Cmd+K` → "Create team". Name, key (suggested), icon and color, timezone (defaults to the creator's). The creator becomes a member.
- **Team settings → General:** name, icon, color, timezone. The key is shown read-only (changing it is v2).
- **Team settings → Members:** list, plus *Add member* (members of the team, and Admins) and *Remove*.
- **Join / leave:** the team ⋯ menu offers *Join team* (non-member) or *Leave team* (member). The browse list at Settings → Teams shows all teams with a member count and a Join button. *Changed 2026-11-30 (SPEC-022 §3.11, M2 gate; not built yet):* right-click on a sidebar team opens the `team` commands of SPEC-022 §3.11, *Join team* or *Leave team* among them.

## 4. Domain changes

| Entity | Notes |
|---|---|
| Workspace | Created at setup. `signupPolicy = invite_only`. |
| User | `role`, `active = true`, `timezone`. The password hash is in **UserCredentials 🔒** (`userId`, `passwordHash`), a server-only table: a synced row's every write is broadcast (PLAN-001 S1). |
| Session 🔒 | `tokenHash`, `userAgent`, `ip`, `lastUsedAt`, `expiresAt` (30-day sliding) |
| Invite 🔒 | Adds **`teamIds uuid[]`** (an addition to domain-model §4.16) |
| MagicLinkToken 🔒, PasswordResetToken 🔒 | 15 minutes / 1 hour, single-use |
| SetupState 🔒 | **New:** `tokenHash`, `completedAt`. A singleton. |
| Team, TeamMembership | As in the domain model |
| WorkflowStatus | **Seeded per team:** Triage (triage) · Backlog (backlog, *default*) · Todo (unstarted) · In Progress (started) · In Review (started) · Done (completed) · Canceled (canceled) · Duplicate (duplicate, system) |
| Label | **Seeded at setup:** workspace labels Bug (red), Feature (violet), Improvement (blue). The palette has no purple (design-system §2.2). |

**Key suggestion algorithm:** take the initials of the words (up to 3); for a single word, the first 3 letters, uppercased (`Engineering` → `ENG`, `Mobile Platform` → `MP`). If the key is taken, append a digit-free variation (`ENGI`), else ask the user.
**Reserved keys:** `NEW`, `API`, `MCP`, `SYNC`, `AUTH`.

Invariants enforced: INV-01 (at least one active Admin), INV-02 (unique email and display name), INV-03 (key format and uniqueness), INV-04/05 (seeded statuses, default status).

## 5. Sync & permissions

| Model | Sync group | Notes |
|---|---|---|
| Workspace | `workspace` | |
| User (public fields: id, name, displayName, avatar, timezone, role, active) | `workspace` | Email is synced too: it is an internal tool and everyone is a colleague |
| User preferences | `user:<id>` | |
| Team, TeamMembership, WorkflowStatus, Label | `workspace` | `team:<id>` once private teams exist (M7) |
| Session, Invite, tokens, SetupState | server-only | Read through operations (`session.list`, `invite.list`) |
| File (avatars and the logo, M0) | server-only | Its bytes are read through `GET /files/:id`; the synced `users.avatarFileId` and `workspace.logoFileId` name it (D12) |

Permissions follow [permissions §3.1–3.2](../03-domain/permissions.md): invites, roles, workspace settings, and reset links are 🛡 Admin. Team member management is for team members and Admins. Anyone can create, join, or leave a team.

## 6. API

### 6.1 HTTP routes (outside the registry)

Answers use SPEC-003's HTTP shapes: `{ ok: true, result }` on success and `{ ok: false, error: { code, message, correlationId } }` otherwise. The bodies below are the `result`.

| Route | Purpose |
|---|---|
| `GET /setup/status` · `POST /setup` | Setup state and completion (needs the token). `GET /setup/status?token=` → `{ complete, tokenValid }`. `POST /setup` takes `{ token, workspace: { name }, admin: { name, email, password, timezone? }, team: { name, key } }` and answers `201` with the session cookie and `{ next: "/team/<key>" }`; `400 INVALID_INPUT`, `403 FORBIDDEN` (wrong or old token), `409 CONFLICT` (already set up, E1), `503 UNAVAILABLE` while starting |
| `POST /auth/login` | `{email, password}` → `200 { userId }` with the session and CSRF cookies. A session the browser already had ends, and its sockets close (Q11). `401 UNAUTHENTICATED` "Email or password is incorrect" for a wrong password and an unknown email alike (AC-5); `429 RATE_LIMITED` with `Retry-After` while locked (AC-6, E13, Q8); `403 FORBIDDEN` from another `Origin` (Q10); `400 INVALID_INPUT` |
| `POST /auth/logout` | Ends the current session, closes its sockets with `4001` on every replica, and clears both cookies. Needs the CSRF header like any cookie-authenticated POST. `200` even when already signed out |
| `GET /auth/session` | Who is signed in: `{ userId, workspaceId }`, and the CSRF cookie set again. `401 UNAUTHENTICATED` when signed out (Q9). The 401 leaves the cookies alone: it may answer a request sent with an old cookie after the browser stored a newer one (Q11; 2026-11-07, approved by the user: it used to clear a cookie that no longer works) |
| `POST /auth/magic-link` · `POST /auth/forgot` | `{email}` → `200 { }` for every well-formed address, answered before any lookup (D5); the link is emailed afterwards if an active account has that email. `400 INVALID_INPUT` for a malformed address (the same for everyone); `404 NOT_FOUND` without SMTP, saying what to do instead |
| `POST /auth/magic` | `{token}` → `200 { userId }` with the session and CSRF cookies; the browser's previous session ends, as on sign-in (Q11). `401 UNAUTHENTICATED` for an unknown, used or expired link; `403 FORBIDDEN` from another `Origin` (Q10). The emailed link opens the page `/login/magic?token=`, not this route (D4) |
| `POST /auth/reset` | `{token, password}` → `200 { userId }` with the cookies: sets the password, ends every session of the user (E10) and the browser's previous one, and signs in. `400 INVALID_INPUT` for a password that breaks AC-9 (the link stays usable); `401` and `403` as for `/auth/magic` |
| `GET /api/invite/:token` · `POST /api/invite/:token/accept` | Show and accept an invite (D8). `GET` → `{ workspaceName, inviterName, email, role }` (`email` null when the invitee enters it), `Cache-Control: no-store`. `POST` takes `{ name, displayName, password, email?, timezone? }` (`email` only when the invite has none; an unknown time zone becomes UTC) and answers `200 { userId }` with the session and CSRF cookies, ending the browser's previous session (Q11). A signed-in browser sends the CSRF header like any cookie-authenticated POST. A used, revoked, expired or unknown link is E4 before any field is checked, and before the password is hashed. A refusal about one field carries `issues: [{ path: [field], message }]`, checked in form order (email, name, display name, password); the email is checked only when the invite has none, and a typed one is otherwise ignored: `400 INVALID_INPUT`, `409 CONFLICT` for E3 ("… Log in instead.") and E5. Both answer `404 NOT_FOUND` with E4's message for a used, revoked, expired, unknown or over-long token, all alike; `403 FORBIDDEN` from another `Origin` (Q10). A refused accept (E3, E5, or the email a link invite needs) counts like a failed sign-in, per invite (5 in 15 minutes) and per address (20, shared with sign-in), and is forgotten once the invite is accepted: while locked, `429 RATE_LIMITED` with `Retry-After`, before the password is hashed (2026-11-12, PLAN-001 S9 security review; E3 tells whether an email has an account). Problems the form shows before sending don't count. The page is `/invite/:token` |
| `GET /auth/capabilities` | `{ smtp: bool, setupComplete: bool }`, so the UI can show or hide options. Open before setup too |
| `POST /files/upload?purpose=avatar\|logo` | Needs a session and the CSRF header (D12). The body is the image's raw bytes. Answers `201 { id, url, mimeType, size }`. The type comes from the bytes (PNG, JPEG, GIF, WebP), never from the name or header. The image is stored as a 256 × 256 WebP cropped from the centre, without metadata. Refusals: `413` over 2 MB (or a lower `UPLOAD_MAX_MB`) before the body is read; `400 INVALID_INPUT` for a missing purpose, another type, an image over 25 megapixels (read from its header, before decoding: "Images must be 25 megapixels or smaller, like 5000 × 5000. Choose a smaller image."), or bytes that don't decode; `401` signed out; `403` for a logo from a Member; `429 RATE_LIMITED` with `Retry-After` after 10 uploads in a minute by one user (PLAN-001 S9); `503` while starting, and `503 UNAVAILABLE` when the server can't process images (sharp failed to load; an error is logged, and nothing is stored as uploaded, since the original would keep its metadata), or, with `Retry-After`, when 16 uploads are already waiting for a decode (SPEC-004 E10). The upload changes nothing synced until `user.updateProfile` or `workspace.update` names it |
| `GET /files/:id` | Needs a session. Serves the file with its stored type, `inline`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, an `ETag` (`304` when it matches) and `Cache-Control: private, no-cache`. `404` for an unknown id and for someone else's upload that no user or the workspace uses yet; `401` signed out |

**CSRF (Q7).** Every cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` (the operations, `/sync/*`, `POST /auth/logout`) sends the header `X-CSRF-Token` with the value of the `surface_csrf` cookie, which the server sets at sign-in and setup, and again on `GET /auth/session`. Without it, or with another session's, the answer is `403 CSRF_INVALID` "This request is missing its security token. Reload the page and try again." The client then calls `GET /auth/session`, which sets the cookie again, and resends once: one retry per request, never nested (the sync client does it for `/sync/mutate`, the web app for its other requests). `POST /auth/login` and `POST /setup` need none: there is no session yet (sign-in checks the `Origin` instead, Q10). Requests without a session cookie aren't checked; they get `401`. API keys (M6) don't use cookies, so CSRF doesn't apply to them. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §4.3, SPEC-061 §4.2, M6 gate; not built yet; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* the check is skipped **only** for a request that uses an API key as SPEC-060 §4.3 says (a `Bearer sfc_…` header on a route that accepts keys), and always for the matched `/mcp` and `/mcp/readonly` routes, before any cookie or session lookup. One shared function decides, and both the CSRF hook and the actor resolver call it. It uses the route Fastify matched and the method, never the raw URL. An `sfc_` header on any other route, such as `POST /auth/logout`, doesn't skip the check.

**Sliding expiry.** A request whose session was last used 5 minutes ago or more extends it to 30 days from now, and its response sets both cookies again, so the browser keeps them as long as the server does. A response that sets or clears the session itself (sign-in, sign-out) is left alone.

### 6.2 Operations (registry)
| Operation | Kind | Permission | Notes |
|---|---|---|---|
| `workspace.get` / `workspace.update` | q / m | any / 🛡 | `update` takes `{name?, logo?}`; `logo` is a `FileRef` uploaded with `purpose=logo`, or null to remove it (PLAN-001 S6, D12). `update` has no `optimistic` (D6) |
| `user.me` / `user.list` / `user.get` | q | any | |
| `user.updateProfile` | m | self | `{name?, displayName?, avatar?, timezone?}`; `avatar` is a `FileRef` uploaded with `purpose=avatar`, or null to remove it (D12). E5 names `displayName`; changing the case of your own display name is allowed. The `optimistic` patches your own row |
| `user.changePassword` | m | self | `{currentPassword, newPassword}` → `{endedSessions}`. A wrong current password is `INVALID_INPUT` on `currentPassword` and counts as a failed sign-in of the account: while sign-in is locked (AC-6, Q8), it answers `RATE_LIMITED` with `Retry-After` without checking. Ends every other session and closes their sockets (E10); logs `auth.password_changed` (§10). A wrong or locked current password logs `auth.login_failed` with `method: password_change`, written at once so the rollback doesn't drop it. `destructive`: an API key (M6) has no session to keep, so it ends them all. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §4.5, §5.2, Q4, M6 gate; not built yet):* the input gains `revokeApiKeys?: boolean` (default `false`): when true, every key of the user is revoked in the same transaction, which first locks the user's row (SPEC-060 §4.6). It is **session-only**, so no key can call it (this replaces the note on what a key does with it) |
| `user.setRole` | m | 🛡 | Guards INV-01. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §5.2, M6 gate; built in PLAN-060 S1 on 2026-11-30):* session-only, and `destructive` (SPEC-003 §3.1 already asked for it; the code says `false`). *Built 2026-11-30, PLAN-060 S1: both flags are set.* |
| `user.createResetLink` | m | 🛡 | Returns a URL (shown once). *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §5.2, M6 gate; built in PLAN-060 S1 on 2026-11-30):* session-only. *Built 2026-11-30, PLAN-060 S1: the flag is set, and lint rule 10 requires it.* |
| `session.list` / `session.revoke` / `session.revokeOthers` | q / m / m | self | `list` pages your sessions, newest use first: `{id, userAgent, ip, createdAt, lastUsedAt, current}`. `revoke {session: SessionRef}` → `{revoked}`; another user's session is `NOT_FOUND` (SPEC-003 §4). `revokeOthers` → `{revoked: n}`, keeping this one; `destructive`, since with an API key (M6) it ends every session. Revoked sessions' sockets close with `4001` after the commit (AC-8). *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §5.2, M6 gate; not built yet):* all three are session-only, so this replaces what a key would do with them |
| `invite.create` / `invite.list` / `invite.revoke` | m / q / m | 🛡 | `create` takes `{email?, role, teams}` (keys or ids, at most 50) and returns `{invite, url, emailed}`: `url` is shown once (only its hash is stored); `emailed` means queued (E7, D7). Its `ui` is **Invite member…**, with an `optimistic` that predicts nothing, since invites never reach the replica (D6). `list` pages invites with status `pending`, `accepted`, `revoked` or `expired`. An invite's `teamIds` in `list` and `revoke` holds only the teams the caller can see: an invite into a private team shows that team to its members only (permissions.md §5). E3 names the `email` field in `issues`. `revoke` takes an `InviteRef` (SPEC-003 §4); revoking a revoked or expired invite changes nothing, an accepted one is `CONFLICT` Creating an invite for an email revokes that email's older pending invites, so only the newest link works (D13). `create`'s output is never stored for an idempotent replay: a repeated `clientMutationId` is `CONFLICT` (SPEC-003 §9, `secretOutput`); `user.createResetLink` likewise. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §5.2, Q5, M6 gate; not built yet):* `invite.create` is session-only, because its link can create an Admin account |
| `team.create` | m | any | `{id?, name, key?, icon?, color?, timezone?}` → seeds statuses, adds the creator. `id` is the client's UUIDv7 (SPEC-003 §8); `key` defaults to a suggestion |
| `team.update` | m | team member, 🛡 | name, icon, color, timezone |
| `team.join` / `team.leave` | m | any (public) / member | Joining as a member, or leaving as a non-member, changes nothing. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) Q10, M6 gate; not built yet):* `team.leave` is `destructive`: it is a form of member removal, and someone who leaves a private team can't rejoin without help |
| `team.addMember` / `team.removeMember` | m | team member, 🛡 | `removeMember` is flagged `destructive` for API keys. Adding a member or removing a non-member changes nothing. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) Q10, M6 gate; not built yet):* `team.addMember` is session-only, because it gives someone else access that revoking a key doesn't take away |
| `team.suggestKey` | q | any | `{name}` → `{key}`; `key` is null when the name suggests none |

## 7. UI

| Screen | Route | Notes |
|---|---|---|
| Setup wizard | `/setup` | 3 steps with a progress indicator |
| Login | `/login` | Magic-link button hidden when `smtp=false`; "Forgot password?" always |
| Magic link sent / Forgot / Reset | `/login/check-email`, `/forgot`, `/reset` | |
| Log in with a link | `/login/magic?token=` | Asks before using the link (D4) |
| Accept invite | `/invite/:token` | Shows the workspace name and who invited; field errors inline (E3, E5); E4 with a link to log in |
| Settings: Account | `/settings/account/profile`, `/settings/account/security` | *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §7, M6 gate; not built yet):* Security also lists the user's API keys |
| Settings: Members 🛡 | `/settings/members` | Invite modal (link shown once, with Copy), pending invites with Revoke, role menu, reset-link modal |
| Settings: Workspace 🛡 | `/settings/workspace` | Name, logo |
| Settings: Teams | `/settings/teams`, `/settings/teams/:key/general`, `/settings/teams/:key/members` | |

States: loading skeletons, inline field errors, a toast for network errors. Before the design system (SPEC-005) these screens use plain, functional styling; their layout is final.

## 8. Edge cases

| # | Case | Behaviour |
|---|---|---|
| E1 | Two people submit setup at once | Only the first succeeds (row lock on SetupState). The second gets "Setup already completed". |
| E2 | Email in a different case at login or invite | Emails are normalised to lowercase |
| E3 | Invite for an email that already has an account | `invite.create` → `CONFLICT: "A user with this email already exists"` |
| E4 | Invite accepted twice, or after revoke or expiry | "This invite is no longer valid. Ask an Admin for a new one." The same answer for an unknown token, so a link reveals nothing. Two people accepting one link at once: one succeeds (PLAN-001 S5) |
| E5 | Display name already taken | Inline error with a suggestion: "That display name is taken. Try iris2." Taken compares without case; the suggestion is the first free `name2`, `name3`, … (D9) |
| E6 | The last Admin demotes themselves | `CONFLICT: "Surface needs at least one Admin. Make someone else an Admin first."` The Members menu disables it and shows the same words (PLAN-001 S7) |
| E7 | SMTP configured but sending fails | The invite is still created, and the modal always shows the copyable link. `emailed: true` means the email was queued; sending happens later, with retries, and a send that still fails is logged as an error (D7; the System page alerts on it later). Magic-link requests fail silently to the user, but are logged and alerted on the System page later. |
| E8 | Magic link opened on a different device | Works (token-based). That device gets a new session. |
| E9 | Several magic links requested | Only the newest is valid. Older unused links are invalidated. A request within 60 s of an unused link sends nothing new, with the same answer (D5). |
| E10 | Password changed or reset | All other sessions are revoked. Their open sockets close with code `4001 session_revoked`, and the clients go to `/login`. |
| E11 | Team key collides, or is reserved or invalid | Inline error, plus the next suggestion for the name. Keys are unique across the workspace, so a private team's key reads as taken to non-members (D2) |
| E12 | The last member leaves a team | Allowed for a public team: it stays and can be joined. The last member of a **private** team cannot leave or be removed (`CONFLICT`) (D3) |
| E13 | Login attempts exceed the rate limit | 429 with a "Try again in N minutes" message. An audit entry is added (in M7). |
| E14 | The session expires while the app is open | The next request or socket gets 401, and the app redirects to `/login?next=<current>`. Queued offline mutations are kept until the same user logs in again. |

## 9. Acceptance criteria

> **Held (2026-11-06): tests that need a browser, a running stack or Postgres are not written for now** (D1 in §11): criteria whose test is `e2e`, `e2e perf`, `perf`, `smoke`, `manual / e2e` or `integration` are held until the hold is lifted. Still written: unit and property tests, the sync property suite (SPEC-002 AC-2/AC-3) and private-team leak tests (SPEC-002 AC-11, `permissions.md` §5).

| AC | Criterion | Test |
|---|---|---|
| AC-1 | On a fresh install the setup token appears in the logs. `/setup` without the token cannot complete. | e2e |
| AC-2 | Setup creates the workspace, Admin, first team with 8 seeded statuses (Backlog default), membership, and 3 workspace labels in one transaction. Killing the server mid-setup leaves no partial data. | integration |
| AC-3 | With `SMTP_URL` unset: the login page shows no magic-link option, invites return a copyable link, and the Admin can generate a working reset link. J1 completes. | e2e |
| AC-4 | With SMTP set (a MailHog-style test container): magic-link login, password reset, and emailed invites work end to end. | e2e |
| AC-5 | Wrong-password and unknown-email login responses are identical in body and status, and their timing is within ±50 ms. | integration |
| AC-6 | After 5 failed logins in 15 minutes for an account, a 6th correct login is refused until the lockout ends. | integration |
| AC-7 | Session cookies are `HttpOnly; SameSite=Lax`, plus `Secure` when `SURFACE_URL` is https, and only the hash of the token is stored in the DB. (Changed 2026-11-07, PLAN-001 S2: was always `Secure`, which a plain-http install allowed by SPEC-004 §7 could never sign in with.) | integration |
| AC-8 | Revoking a session closes that session's WebSocket within 1 s, and its next HTTP call returns 401. | e2e |
| AC-9 | Passwords are stored with argon2id (m = 19 MiB, t = 2, p = 1) and a minimum length of 10. | unit |
| AC-10 | `user.setRole` cannot leave zero active Admins. | unit + integration |
| AC-11 | `team.create` rejects a duplicate, reserved, or malformed key, and suggests a valid key for the given name. | unit |
| AC-12 | Creating a team in tab A shows it in tab B's sidebar within 150 ms on a LAN, without a reload (via SPEC-002). | e2e |
| AC-13 | Join, leave, add, and remove membership changes appear live in other clients. | e2e |
| AC-14 | Members cannot reach Admin routes or operations: the UI hides them, and the API returns `FORBIDDEN`. | integration |
| AC-15 | Profile changes (name, avatar) appear live for other users. | e2e |
| AC-16 | Every operation in §6.2 is registered with a summary, keywords, an example, and a permission (registry lint passes). | CI |

## 10. Metrics & performance

- `POST /auth/login` p95 < 300 ms. Argon2 dominates; that cost is intended.
- Setup to first screen < 2 s.
- Log events (audit-ready for M7): `auth.login`, `auth.login_failed`, `auth.password_reset`, `auth.password_changed` (PLAN-001 S6), `user.invited`, `user.joined`, `user.role_changed`. Each is one log line written by `audit()` (`apps/server/src/auth/audit.ts`, PLAN-001 S9): `"audit": true`, `event`, and only ids and facts (`userId`, `actorId`, `sessionId`, `ip`, `method`, `reason`, `retryAfter`, `from`, `to`). Never an email, password, token or cookie: an email typed into the password field would land in the log. Failures (`auth.login_failed`, and the failed reset S4 logs, `auth.password_reset_failed`) are `warn`, the rest `info`. An operation's handler records its line with `ctx.audit(event, fields, message)`; the executor writes it only once the attempt that recorded it commits, so a retried or rolled-back attempt logs nothing (`user.setRole`'s `user.role_changed` and `invite.create`'s `user.invited` use it, PLAN-001 S5). HTTP routes outside the executor call `audit()` after their transaction returns. `auth.login_failed` also covers a wrong or locked current password in `user.changePassword` (`method: 'password_change'`): the handler calls `audit()` itself, since the refusal rolls back and `ctx.audit` lines with it (PLAN-001 S9). *Added 2026-11-16 (PLAN-015 S2, SPEC-015 §4.5):* `issue.purged` (`info`), written by `issue.purge` through `ctx.audit` for an Admin's purge and for the `trash-purge` job alike, with `issueId`, `teamId`, `number` (when the issue had one) and `actorId` (absent for the system actor; the key's owner for API and MCP). It never holds the title or any content. *Changed 2026-11-30 ([SPEC-060](SPEC-060-api-keys.md) §6.2, M6 gate; not built yet; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* three audit events join them, written after the commit by the executor: `api_key.created` and `api_key.revoked` (fields: the key id, the owner, the actor, the permissions and `allowDestructive`, never the name, prefix, hash or secret; a reset or a password change that revokes keys writes one `api_key.revoked` line per key, with `reason` set to `password_reset` or `password_change`), and `api_settings.updated` (the old and new values).

## 11. Decisions (open questions resolved with the proposed defaults, 2026-11-06)

| # | Question | Decision |
|---|---|---|
| Q1 | Allow password-less accounts (magic link only) when SMTP is configured? | No: a password is always required in v1, and magic link is an *additional* way to log in |
| Q2 | Should email addresses be visible to all members? | Yes (internal tool) |
| Q3 | Should Admins be able to edit other users' profiles? | No: only roles and reset links |
| D1 | (2026-11-06) Write e2e (Playwright), smoke and integration tests now? | No, by decision of the user, for faster development; they are added later. Tests that need a browser, a running stack or Postgres (`e2e`, `e2e perf`, `perf`, `smoke`, `manual / e2e`, `integration`) are **held**: no test is written for them yet, and the slice notes in "As built" whether the behaviour was checked by hand. Not held: unit and property tests (including the unit parts listed for held criteria), the sync property suite (SPEC-002 AC-2/AC-3) and private-team leak tests (SPEC-002 AC-11, `permissions.md` §5), which may use Postgres. Existing integration tests are kept. See [plans README §6](../07-plans/README.md#6-testing-hold-e2e-smoke-and-integration). |
| D2 | (2026-11-07) May a non-member learn that a private team's key exists? | Yes, by decision of the user (PLAN-001 S8 review): keys are unique across the workspace (INV-03), so `team.create` with a private team's key is `CONFLICT` and `team.suggestKey` skips it. The answer names the key only, never the team's name, id or anything else. An exception to "private teams never leak", recorded in permissions.md §5. |
| D3 | (2026-11-07) Can the last member of a private team leave or be removed? | No, by decision of the user (PLAN-001 S8 review): nobody else can see a private team (Admins included, until M7), so nobody could rejoin it. `team.leave` and `team.removeMember` answer `CONFLICT` and ask to add someone first. A public team's last member may leave (E12). |
| Q4 | (2026-11-07, PLAN-001 S2; approved by the user) How is the setup token issued and shown? | 160 random bits as eight groups of four Crockford base32 characters; only its SHA-256 is stored, and it is compared in constant time. While setup is incomplete, each start issues a new one (the old link stops working), unless `SURFACE_SETUP_TOKEN` is set; `surface setup-token` issues a fresh one at any time. Completing setup clears it. The server logs the link at `warn` as one JSON line, in the message and in a `setupUrl` field: the one secret the logs carry, because the operator has no other way to get it. With more than one container serving HTTP, set `SURFACE_SETUP_TOKEN`: otherwise each start replaces the token and only the last logged link works. `surface setup-token` replaces even a configured token, until the next start. If the token changes while the wizard is open, Finish asks for the newest link and keeps what was typed. |
| Q5 | (2026-11-07, PLAN-001 S2; approved by the user) What does setup close until it is done? | `/api/`, `/sync/` (the WebSocket too), `/auth/`, `/files/` and `/mcp` answer `503 SETUP_REQUIRED`; a browser asking for any page is redirected to `/setup`. Health, readiness, metrics, static files and the setup routes stay open. Once setup is done, `/setup` redirects to `/`. |
| Q6 | (2026-11-07, PLAN-001 S2; approved by the user) What are the Admin's display name and time zone at setup? | The wizard asks only what §3.1 lists. The display name comes from the first word of the name (else the email's local part), as lowercase letters and digits (`Ada Lovelace` → `ada`); the Admin can change it in their profile. The browser's time zone is used for the Admin and the first team (UTC if it sends none). |
| Q7 | (2026-11-07, PLAN-001 S3; approved by the user) How is the CSRF token made and checked? | A signed double-submit token: HMAC-SHA256 of the session id under `SESSION_SECRET` (SPEC-004 §7), so nothing is stored and a token is good for one session only. The `surface_csrf` cookie carries it (`SameSite=Lax`, `Secure` on https, not `HttpOnly`, so the page can read it); the client copies it into `X-CSRF-Token`. Checked in constant time on every cookie-authenticated unsafe method (§6.1). A refusal is `403` with its own code, `CSRF_INVALID`, not `FORBIDDEN`: the sync client retries a `403` from mutate with backoff, so a stale token must be told apart, refreshed through `GET /auth/session` and resent once (session D's request). |
| Q8 | (2026-11-07, PLAN-001 S3; approved by the user) What exactly does the lockout count? | Failed sign-ins per account (the email as typed, normalised, whether or not an account has it, so a lockout reveals nothing) and per IP address (an IPv6 client by its /64, which it usually holds whole). 5 failures in 15 minutes lock an account, and 20 lock an address, until the oldest of them leaves the window. The address limit is higher by the user's decision (2026-11-07): a small team often signs in from one office or proxy address, where 5 typos would lock everyone out; the account limit is what protects a password. An attempt is recorded under a per-key lock **before** the password is checked, and stays as a failure unless the sign-in succeeds, so guesses sent at once count too: at most 5 are checked. Attempts while locked are refused without checking the password and aren't counted, so guessing can't keep an account locked. A successful sign-in clears the account's count (not the address's). Stored in `auth_attempts`, so restarts and replicas share it. |
| Q9 | (2026-11-07, PLAN-001 S3, session C's request; approved by the user) How does the web app learn who is signed in? | `GET /auth/session` → `{ ok: true, result: { userId, workspaceId } }` (the ids it opens its replica with), or `401`. **Offline start** (pointer, session C's PLAN-005 S8): when `/auth/capabilities` or `/auth/session` can't be reached (a network error, a 5xx other than `503 SETUP_REQUIRED`, or 10 s without an answer), the web app opens from the last session this device had and checks `/auth/session` again with backoff. Client only; see SPEC-005 D2 and ADR-0018. |
| Q10 | (2026-11-07, PLAN-001 S3; approved by the user) What protects sign-in itself, which has no session to check CSRF against? | A browser `Origin` other than `SURFACE_URL`'s is refused with `403` and logged at `warn` (SPEC-004 E3), so another site can't sign the browser into an account of its choosing. Requests without `Origin` (scripts, older browsers on same-origin requests) are allowed. |
| Q11 | (2026-11-07, PLAN-001 S3 review; approved by the user) What happens to the session a browser already had when it signs in again? | It ends: the row is deleted and its sockets close with `4001`, so it doesn't linger in the sessions list (§3.5) and no socket goes on as whoever signed in before. The browser's other tabs see that `4001`; the client then calls `GET /auth/session`, and if someone is signed in (the new cookie) it reconnects instead of going to `/login`. The sockets close once the sign-in response has gone out, and that `401` doesn't clear cookies, so a recheck sent with the old cookie can't sign the new session out (2026-11-07, after session C's check against the real server; the `401` part approved by the user). |
| D4 | (2026-11-07, PLAN-001 S4; by decision of the user) How does an emailed login link sign in? | Through a page that asks first, not a `GET` that signs in: mail scanners open links before the user does and would use up a single-use link, and a link sent by someone else could sign the browser into their account (login CSRF). The page `/login/magic?token=` shows **Log in**; it sends `POST /auth/magic {token}`, which refuses another `Origin` like sign-in (Q10). The page is not under `/auth/`, which is the server's API (Q5). Was `GET /auth/magic?token=`. |
| D5 | (2026-11-07, PLAN-001 S4; approved by the user) How do the link requests avoid revealing accounts or flooding a mailbox? | `POST /auth/magic-link` and `/auth/forgot` answer before looking anything up; the lookup, the link and the email follow, so the timing is the same with and without an account (AC-5). A request within 60 s of the user's last unused link of that kind sends nothing new. Issuing a link (by email, an Admin or the CLI) turns off the user's earlier ones of that kind, reset links included. A failure after the answer is logged, never shown. |
| D6 | (2026-11-07, PLAN-001 S7; approved by the user) Which mutations the web client sends may go without `optimistic`, which SPEC-003 §3.1 asks of them? | Only those whose row the client store can't find: `OptimisticStore` finds rows by id or reference. Today that is `workspace.update` (the one workspace row is named by neither in its input) and `team.leave` / `team.removeMember` (a membership is named by team and user; PLAN-001 S4). Their screens show the change once the server confirms it; offline, Settings → Workspace keeps the edit with a note until the queued change is sent. None of them has `ui`, so registry lint rule 3 (SPEC-003 D2) doesn't flag them, and none may gain `ui` before it predicts. Each gets `optimistic` once the store can find such rows (session D; for the workspace, a `$singleton` reference, deferred by the user on 2026-11-07, which will also need a SPEC-003 note). Amended 2026-11-12 (PLAN-001 S8 follow-up, approved by the user): `OptimisticStore.find` (SPEC-003 §8) names a membership by team and user, so `team.leave` and `team.removeMember` now predict (nothing for a private team's last member, E12) and have `ui` ("Leave team…", "Remove member…"); `workspace.update` is the one left. Amended 2026-11-12 (PLAN-001 S5 review, by decision of the user): a mutation whose rows never reach the replica (server-only data, today `invite.create`) may have `ui` with an `optimistic` that predicts nothing, since there is nothing in the store to predict; its screen waits for the server. |
| D7 | (2026-11-12, PLAN-001 S5; by decision of the user) What does `invite.create`'s `emailed` mean, when sending is asynchronous (ADR-0010)? | That the email was **queued**: the answer can't wait for SMTP. The modal always shows the link with Copy, saying the invite is being emailed or that this server doesn't send email. A send that still fails after its retries is logged as an error. E7 was "Email failed. Copy the link instead", which needs the job's outcome after the answer. |
| D8 | (2026-11-12, PLAN-001 S5; approved by the user) Where do the invite routes live? | `GET /api/invite/:token` and `POST /api/invite/:token/accept`: `/invite/:token` is the page the link opens, served by the web app, as `/login/magic` is (D4). Was `GET /invite/:token` · `POST /invite/:token/accept`. Tokens longer than 100 characters get the router's generic 404 (Fastify's parameter limit); real tokens are 43. |
| D9 | (2026-11-12, PLAN-001 S5; approved by the user) What is a valid display name, and what does E5 suggest? | 1–32 characters: letters, digits, dots, dashes and underscores, starting with a letter or digit ("Display name can use letters, digits, dots, dashes and underscores, like ada.l"). Unique without case. The invite page suggests one from the first word of the name (else the email) until the invitee edits it; E5 suggests the first free `name2`, `name3`, … (`@surface/domain` `display-name.ts`, for `user.updateProfile` in S6 too). |
| D10 | (2026-11-12, PLAN-001 S5; approved by the user) Which of an invite's teams does accepting join? | Those that still exist and aren't archived; a **private** team only while the person who sent the invite is still a member. They could add someone there themselves (`team.addMember`), and an invite must not open a private team they have left, or one that turned private after the invite. Creating an invite already resolves its teams with the Admin's visibility, so naming a private team they can't see is `NOT_FOUND` like an unknown one (permissions.md §5). |
| D11 | (2026-11-12, PLAN-001 S5 review; by decision of the user) Does a pending Admin invite still make an Admin after its inviter stops being one? | Yes. The invite carries the role an Admin chose when making it; demoting that Admin doesn't change it. Other Admins see it in the pending list and revoke it if it should no longer stand. Unlike D10, where a private team's membership follows the inviter, because only its members may add people there. |
| D12 | (2026-11-12, PLAN-001 S6; approved by the user) How are avatars and the logo stored and served in M0? | As a server-only `files` row (`storageKey`, `purpose` `avatar` or `logo`, `name`, `mimeType`, `size`, `uploaderId`) and bytes on the uploads volume (ADR-0014). Files aren't synced in M0; clients reach them through the synced `users.avatarFileId` and `workspace.logoFileId` and `GET /files/:id`. Only the 256 × 256 WebP is kept: no original, no other sizes, since nothing in M0 shows more (attachments in M1 will keep originals). The upload route is `POST /files/upload`, not `POST /files`, so it sits under `/files/` with the download. Operations name a file with a `FileRef` (`avatar`, `logo`), not a raw id (registry lint rule 4). A file is visible to its uploader until it is used, then to everyone, as the synced row naming it is. A logo can only be uploaded by an Admin. Amended 2026-11-12 (M1 acceptance gate, SPEC-014 §12): file purposes widen to `attachment`, `inline` and `preview`. The uploader-always-reads rule applies only to avatars and logos; issue files follow SPEC-014 §4.2 (unclaimed: the uploader only; owned by an issue: whoever can see the issue; detached: nobody). |
| D13 | (2026-11-12, PLAN-001 S9 security review; by decision of the user) What happens to an email's pending invite when it is invited again? | It is revoked: `invite.create` with an email revokes that email's pending invites (not accepted, revoked or expired ones) in the same transaction, before it creates the new one. Re-inviting is how an Admin corrects a mistaken invite, such as one with the Admin role, and the older link must not stay usable, as for login and reset links (E9). A link invite without an email replaces nothing; revoke it by hand. |
