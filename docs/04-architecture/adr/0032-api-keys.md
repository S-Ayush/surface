# ADR-0032: Personal API keys

Status: **Accepted** (2026-11-30, M6 acceptance gate, with SPEC-060) · Date: 2026-11-30 · Builds on [ADR-0007](0007-auth.md), [ADR-0005](0005-api-surface.md) and [SPEC-003](../../06-specs/SPEC-003-operation-registry-executor.md); no ADR is superseded.

## Context
Every operation is already available at `POST /api/ops/:name`, but only to a signed-in browser. Scripts and AI clients need a credential of their own. ADR-0007 set the token format (`sfc_` and 32 random bytes, only the hash stored). It left open where keys are stored, how a key and a cookie on one request interact, and what a leaked key can do.

When this was written, an Admin's key that could make changes would have been able to make a password reset link, invite an Admin or change a role, even with destructive actions off. Any of these could turn a leaked key into an Admin account. Full design: [SPEC-060](../../06-specs/SPEC-060-api-keys.md).

## Options
1. **Where keys are stored.** (a) Server-only, read through operations (chosen). (b) Synced to their owner, as domain-model said. Every last-used update would be logged and broadcast.
2. **Key permissions.** (a) The PRD's read and read-write. (b) Linear's: full access, or a selection of Read, Write, Admin, Create issues and Create comments. (c) Linear's, plus Surface's "Allow destructive actions" switch (chosen).
3. **Sensitive operations.** (a) Rely on `destructive` and `allowDestructive`. Someone who lets a script delete issues isn't agreeing to let it change roles. (b) Mark them **session-only**, so no key can ever run them (chosen).

## Decision
On 2026-11-30 the user decided Q1 to Q12 (SPEC-060 §11) and accepted SPEC-060. **Only the points marked with a Q number are the user's separate decisions.** The rest is the design in the spec they accepted. Section numbers below refer to SPEC-060.

- **Storage.** Keys and API settings are server-only (Q1). Rows are never deleted, so `issue_history.api_key_id` can have a foreign key. Null means "every team" in `teamIds` and "full access" in `permissions`. Both refuse an empty list, so clearing a list can never widen a key (§4.1).
- **One credential per request.** On a route that accepts keys, an `sfc_` bearer token is the only credential. An invalid one never falls back to the cookie, and no session is looked up or extended. The CSRF check is skipped only then, and always on `/mcp` and `/mcp/readonly`, which never use cookies. One shared function decides this from the **matched route**, never the raw URL. Any other `Authorization` value is treated as absent on every other route. `/mcp` and `/mcp/readonly` refuse it with `401` (§4.3).
- **Checked on every request.** The key, its owner's status and role, and the owner's teams are read each time, so revoking a key applies from the next request (§4.4).
- **Permissions.** Keys have Linear's permissions plus the destructive switch (Q8). Linear's docs give only the names, so **Surface defines what each permission allows**. Write and Admin each include Read, and Admin doesn't include Write. A destructive operation also needs `allowDestructive`. Each operation's permission is in the registry and pinned by a test (§5.6).
- **Keys that can't read** (only Create issues, Create comments or both) get a few fields of what they created, and no `lastSyncId`. Every error from step 7 onwards is replaced by fixed text for its code, because error messages can contain stored names (§5.6).
- **Session-only operations.** These are the API key operations and settings changes, password and session operations, and every operation that gives another person access: `invite.create` (Q5), `user.createResetLink`, `user.setRole` and `team.addMember` (Q10). Every `secretOutput` operation is session-only, and the sync queue refuses it. Tests pin the list (§5.2).
- **Keys limited to some teams** can't run workspace-wide operations, such as `team.create` (§5.3), or upload files (Q12).
- **Creating a key needs the current password**, so a stolen session alone can't make one (Q9).
- **Recovery.** A password reset revokes all the user's keys. A password change does so only when the person asks (Q4).
- **Locking.** `apiKey.create`, a password reset and a password change that revokes keys lock the owner's user row first, with `FOR NO KEY UPDATE`. Once it has the lock, `apiKey.create` checks the session, password, active status and role again. A reset locks the user **before** it uses its link, which is the order `issueLink` uses. The order is user, then password or link, then settings, then keys. `apiSettings.update` locks the settings row before the workspace row (§4.6).
- **Rate limits.** For a key, each bucket is named `<bucket>:key:<key id>`, so the API and MCP share it.

## Known limits
- A key that can't read can still find out whether something its owner can see exists. Error codes can also hint at its state, such as archived. Things its owner can't see always look unknown.
- If access shrinks before a retry, such a key gets no result ([SPEC-061 §4.7](../../06-specs/SPEC-061-mcp-server.md)) and can't look up what it created. A script that ignores the hint and creates the item again makes a duplicate.
- Restoring an older backup brings back keys revoked since then. Passwords changed since then also go back to the old ones. Admins must review keys after a restore.
- Other people never see which key made a change, but `issue_history.api_key_id` is synced. Someone inspecting their local data could tell two keys apart, but couldn't see either name.
- A request with an unknown but well-formed token costs one indexed lookup, and nothing limits how many are sent. A token can't be guessed, and the `surface_api_key_auth_total` metric shows rejected attempts.
- **Nothing had been built or run when this ADR was written.** The locking argument comes from reading the code. `api-key-races.int.test.ts` tests it on Postgres. The user granted this exception to the testing hold (Q11).

## Consequences
+ Keys use the same operations, permissions, history and sync as the web app, so there is no second write path.
+ A leaked key can't create other keys, change account security or give anyone access. Revoking it stops it from the next request.
+ The synced models and schema hash don't change.
− The registry gains `sessionOnly`, `keyPermission` and `createOnlyFields`, and `ApiKeyScope.scope` becomes `permissions`. SPEC-001, SPEC-002, SPEC-003, SPEC-011, SPEC-014, permissions.md, domain-model.md and the PRD change.
− `user.setRole` and `team.leave` become `destructive`. Scripts can't add people to teams or create invites.
− Keys can't be edited and don't expire in v1. Changing a key's permissions means creating a new key and revoking the old one.
