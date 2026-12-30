# SPEC-071: Audit log

Status: **Draft** · Milestone: **M7** · Date: 2026-12-30 · Covers: FR-ADM-02 · Plan: [PLAN-071](../07-plans/PLAN-071-audit-log.md)

Precedent: Linear's audit log (Admins, filter by event, person, date and IP).

## 1. Problem and goal

Security events are only lines in the server log. An Admin can't see them in Surface, and they go when the log rotates. This spec stores them for one year and gives Admins a page to read and filter them.

## 2. Scope

### 2.1 Already built: don't rebuild

| Done                                                                                                                                      | Where                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `audit()` with typed events and safe fields                                                                                               | `apps/server/src/auth/audit.ts`                                                                                                                                                |
| `ctx.audit(…)`, logged after commit                                                                                                       | `apps/server/src/executor/execute.ts`                                                                                                                                          |
| Lines for login, failed login, password change and reset, invite, join, role change, issue purge, API key create and revoke, API settings | `auth/routes.ts`, `setup/routes.ts`, `handlers/account/routes.ts`, `handlers/invites/routes.ts`, `handlers/users/password-check.ts`, `handlers/members/set-role.ts` and others |

Missing: storage, a query, a page, retention, client IP in operations, and the events marked "new" in §4.2.

### 2.2 In scope

A table, the missing events, `audit.list`, the page, a daily prune.

### 2.3 Out of scope

Webhook change events: outgoing webhooks are held, and they add their own events when they are designed. Streaming to other systems, alerts, an audit export, back-filling from old log files.

## 3. User flows

1. An Admin opens Settings → Audit log and sees the newest entries first.
2. They filter by event, person, source, date or IP. The filters are in the URL.
3. They open a row to see its details.

## 4. Domain changes

### 4.1 Table `audit_log` (server-only, never synced)

| Column        | Type        | Notes                                                                            |
| ------------- | ----------- | -------------------------------------------------------------------------------- |
| `id`          | uuid        | v7, primary key                                                                  |
| `occurred_at` | timestamptz | not null                                                                         |
| `action`      | text        | not null, one of §4.2                                                            |
| `actor_kind`  | text        | `user`, `api`, `mcp`, `system`, `anonymous`                                      |
| `actor_id`    | uuid null   | no foreign key                                                                   |
| `api_key_id`  | uuid null   | no foreign key                                                                   |
| `ip`          | inet null   | from the same trusted-proxy rule as the login limits                             |
| `target_type` | text null   | `user`, `team`, `issue`, `project`, `document`, `api_key`, `invite`, `workspace` |
| `target_id`   | uuid null   |                                                                                  |
| `team_ids`    | uuid[]      | not null, default `{}`; teams the event touches                                  |
| `data`        | jsonb       | not null, default `{}`; only the keys allowed per action                         |

Indexes: `(occurred_at desc, id desc)`, `(action, occurred_at desc)`, `(actor_id, occurred_at desc)`, `(target_type, target_id)`.

Rows are only inserted, and deleted by the prune job. No operation updates or deletes them. No foreign keys, so a purge never changes an entry.

### 4.2 Events

Names are `AuditEvent` in `auth/audit.ts`. "Data" is the complete list of allowed keys.

| Action                                                                       | Target                              | Data                                |                                                                                                                            |
| ---------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `auth.login`                                                                 | user                                | `method`                            | exists                                                                                                                     |
| `auth.login_failed`                                                          | user, if the account exists         | `reason`                            | exists                                                                                                                     |
| `auth.password_changed`, `auth.password_reset`, `auth.password_reset_failed` | user                                | `reason`                            | exists                                                                                                                     |
| `auth.reset_link_created`                                                    | user                                |                                     | new; `user.createResetLink` (the Admin, with `via`) and `surface reset-password` (actor `system`). Never the link or token |
| `user.invited`                                                               | invite                              | `role`                              | add the invite id                                                                                                          |
| `invite.revoked`                                                             | invite                              | `reason`                            | new                                                                                                                        |
| `user.joined`                                                                | user                                | `via` (`invite`, `signup`, `setup`) | add `via`                                                                                                                  |
| `user.role_changed`                                                          | user                                | `from`, `to`                        | exists                                                                                                                     |
| `user.deactivated`, `user.reactivated`                                       | user                                |                                     | new, SPEC-070                                                                                                              |
| `team.privacy_changed`                                                       | team                                | `private`                           | new, SPEC-070                                                                                                              |
| `team.member_added`, `team.member_removed`                                   | team                                | `userId`, `byAdmin`                 | new; private teams only                                                                                                    |
| `workspace.updated`                                                          | workspace                           | `changes` (field names only)        | new                                                                                                                        |
| `workspace.signup_policy_changed`                                            | workspace                           | `from`, `to`                        | new, SPEC-070                                                                                                              |
| `api_key.created`, `api_key.revoked`                                         | api_key                             | `reason`                            | exists                                                                                                                     |
| `api_settings.updated`                                                       | workspace                           | `changes`                           | exists                                                                                                                     |
| `issue.purged`, `project.purged`, `document.purged`                          | same                                |                                     | first exists                                                                                                               |
| `issues.exported`, `workspace.exported`, `issues.imported`                   | workspace or team                   | `kind`, `count`                     | new, SPEC-062                                                                                                              |
| `backup.restored`                                                            | workspace                           | `backupAt`                          | new, SPEC-072                                                                                                              |
| `operation.executed`                                                         | the changed record, if there is one | `operation`, `count`                | new                                                                                                                        |

`operation.executed` is written for each committed mutation by an MCP or API key actor that wrote at least one change. This covers "MCP mutations". If the operation also has its own event, only that event is written, with the actor kind and key id.

### 4.3 What is never stored

Emails, including one typed at a failed login. Passwords, tokens, links, key names, key prefixes and hashes. Operation inputs and outputs. Titles, names, descriptions, comments, queries, file names. The writer checks `data` against the per-action schema and drops the whole `data` if it doesn't match, with a log error that names only the action.

Names on the page come from the current rows at read time. A sentence about a subject that is gone or hidden uses a noun with its article ("Permanently deleted an issue", "Revoked the API key" becomes "Revoked an API key", "Removed a member from a team"). The Target field of the opened entry shows "Deleted issue".

### 4.4 Writing

- **In an operation:** the row is inserted in the operation's transaction. If the insert fails, the operation fails. The log line stays, after commit.
- **In a route** (login, reset, accept): right after the route's transaction, on its own connection. A failed insert is logged and never blocks sign-in.
- **Failed logins** are limited by the existing lockout, so they can't flood the table: a refused attempt during a lockout writes no row.
- **Dead magic and reset links** are counted like refused invite accepts, apart from password sign-in: 20 per address (IPv6 /64) in 15 minutes, then `429` and no row. A live link still works for a locked address.
- **In a query** (exports): the query's transaction stays read-only. Its entries are written on their own after it succeeds, and if that write fails the query is refused.
- **On the command line** (`surface reset-password`): on the link's own transaction, so there is no link without its entry.
- **After a restore** (`surface restore`): written into the restored database once it is migrated. A failed insert is logged and never fails the restore. `audit-prune`, like the other daily jobs, then waits for its schedule (SPEC-072).
- **The address** is stored without an IPv6 zone, and an IPv4-mapped one as plain IPv4.
- **Client IP:** the executor's origin gains `ip?: string`, set by the HTTP, sync and MCP entry points. Jobs have none.

### 4.5 Retention

The daily job `audit-prune` deletes rows older than 365 days, 5,000 at a time (`registerDailyJob`).

## 5. Sync and permissions

`audit_log` isn't synced and has no sync group. The page needs a connection.

Only Admins read it. The role is checked per request. With an API key, the owner must be an Admin and the key must have the Admin permission and cover all teams (`p.allTeamsKey('read the audit log')`).

**Private teams.** An Admin may see a private team's name, key and members, so entries about membership, privacy and people are shown in full. Entries about content (`issue.purged`, `project.purged`, `document.purged`, `operation.executed`, `issues.exported`, `issues.imported`) that touch a team that is private **now** and that the viewer isn't in are shown with `detailHidden: true`: time, person, source and event only. No target, data or team. The check uses `team_ids` at read time. An entry with content but unknown teams (a team row can't be found) is hidden the same way.

**Teams of an entry.** When an entry is written, the teams of every issue, project, document, cycle, view, label or milestone its changed rows point at are stored too, since a personal row (a favorite, a recent) is in no team's group.

**A removed favorite or recent.** `favorite.remove` and `recent.remove` delete the row without logging what it pointed at, so their `operation.executed` entry names no record and no team, and is not hidden, even when the record was a private team's (*decided 2026-12-30*). It says who removed one of their own rows, when, from where, with the operation's name and a count: nothing about the content, which is what a hidden entry keeps from the viewer. No filter ties it to a team or a record.

**Live and purged records.** While the record exists, the teams stored on the entry and the team the record is in now (a document's team, or its project's lead team) decide, so an entry written when an issue was public stays visible after the issue moves in and out of a private team, unless it is private now. Once the record is gone, two more entries are hidden: one with no stored team, and every entry of a record for which another entry names a private team (it moved there before it was purged). That is worked out once per record in the statement, not once per row.

**Time limit.** The statement is cancelled after 5 seconds, and the answer (`INVALID_INPUT`, so that the page shows its words) says to filter by date, person or event. The page's rows are picked by the date index before what each may show is asked, so a page costs what its rows cost. It runs with JIT off, which cost more than it saved on a busy record.

The `target` filter never matches a hidden entry. A filter by person, event, date or IP does, because it shows nothing about the content.

**Leak tests** (`apps/server/test/audit-leak.int.test.ts`, not held):

- L1: a content entry of a private team gives an outside Admin no target, data, team or name, on any page or filter.
- L2: filtering by a private issue's id gives an outside Admin the same answer as an unknown id.
- L3: when a team becomes private, its older entries are hidden too.
- L4: a Member gets `FORBIDDEN`, whatever the input.

## 6. Operation

`audit.list` · query · Admin · `keyPermission: 'admin'` · domain `platform` · not destructive.

Input: `actions?: AuditEvent[]`, `actor?: UserRefIncludingInactive`, `actorKind?`, `from?` and `to?` (ISO date-time, `to` exclusive), `ip?` (one address), `target?: { type, id }`, `cursor?`, `limit?` (1–100, default 50).

Output: `{ entries: [{ id, occurredAt, action, actorKind, actor: {id,name} | null, apiKeyId, ip, target: {type,id,label} | null, data, detailHidden }], nextCursor }`, newest first by `(occurred_at, id)`.

Errors: `INVALID_INPUT` for `from` after `to`, a bad IP, a bad cursor, or filters that take longer than the time limit of §5. The target's type is checked by an enum and its id is a plain uuid, with a stated exception to registry rule 4, because the target may no longer exist.

The query is not itself recorded.

## 7. UI

Route `/settings/workspace/audit-log`, Admin only, under Workspace in the settings navigation. `Mod+K`: "Open audit log". No chord.

- Columns: Time (local, UTC in the tooltip), Person, Event, Details, Source (Web, API, MCP, System), IP.
- Event text is a sentence: "Deactivated Ana Ruiz", "Made ENG private", "Failed login". One map from action to text in `features/audit/text.ts`.
- Failed login for an unknown account: person is "Unknown".
- Filter row: event (multi), person, source, date range (Today, 7 days, 30 days, custom), IP. "Clear filters".
- Hidden entries: "Details are hidden: private team."
- "Load more" at the end. Empty: "No entries match." Footer: "Entries are kept for one year."
- Uses the existing table row component, arrow keys and `Enter` to open the details.

## 8. Edge cases

- E-1: The transaction rolls back: no entry.
- E-2: A replayed idempotent call writes no second entry.
- E-3: A bulk operation through MCP writes one entry with `count`, and `team_ids` with every team touched.
- E-4: Two entries at the same millisecond: the id orders them, and paging skips none.
- E-5: A person is deactivated: their name still shows.
- E-6: A deleted key or team id: "Deleted API key", and content entries stay hidden (§5).
- E-7: The database is down at login: login fails as today.
- E-8: Behind a proxy that isn't trusted, the IP is the proxy's, as for the login limits.
- E-9: Unknown action in an old row after a downgrade: shown by its raw name.

## 9. Acceptance criteria

- AC-1: Each event in §4.2 writes one entry with the right actor, target and IP.
- AC-2: Every committed MCP or API key mutation leaves exactly one entry, with the operation or its own event.
- AC-3: An entry and its operation commit or roll back together.
- AC-4: Nothing listed in §4.3 can be stored: a property test puts secrets into every free-text input and finds none in the table.
- AC-5: Every filter works, alone and together, and paging is complete.
- AC-6: Only an Admin, or an all-teams key with the Admin permission, can read it.
- AC-7: Leak rules L1–L4 hold.
- AC-8: Entries older than 365 days are pruned. No operation changes an entry.
- AC-9: The page shows, filters and links as in §7.
- AC-10: A failed insert in a route doesn't block sign-in.

## 10. Metrics

A filtered page takes under 200 ms with 1,000,000 rows (⏸ held).

## 11. Open questions

None that need the user.

## 12. Changes to other docs (applied 2026-12-30)

- `docs/03-domain/domain-model.md`: add `AuditEntry` (server-only) with §4.1. §7: `audit.list` is a query for Admins.
- `docs/03-domain/permissions.md`: §3, add "Read the audit log: Admin". §5, add L1–L4.
- `docs/03-domain/events.md`, if it lists audit events: replace the list with a link to §4.2.
- `docs/06-specs/SPEC-003`: the origin has `ip`; `audit.list` is the exception to rule 4.
- `docs/06-specs/SPEC-060` and `SPEC-061`: their "audit log line" is now also a stored entry.

## Decisions

| #   | Decision                                       | Why                                                   |
| --- | ---------------------------------------------- | ----------------------------------------------------- |
| D1  | Store API key mutations as well as MCP         | Same actor type, same risk; one rule                  |
| D2  | Ids only, names at read time                   | A rename or purge can't leave names behind            |
| D3  | Privacy is checked at read time                | A team made private later is covered                  |
| D4  | Insert in the operation's transaction          | An unrecorded privileged change isn't acceptable      |
| D5  | Public-team membership changes aren't recorded | FR-ADM-02 doesn't ask for it; they give no new access |
