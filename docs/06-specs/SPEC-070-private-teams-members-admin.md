# SPEC-070: Private teams, member deactivation and workspace admin

Status: **Draft** · Milestone: **M7** · Date: 2026-12-30 · Covers: FR-TEAM-05, FR-TEAM-06, FR-MEM-03, FR-AUTH-06, FR-ADM-01, FR-ADM-03 · Plan: [PLAN-070](../07-plans/PLAN-070-private-teams-members-admin.md)

Precedent: Linear's private teams, member management, approved domains and recently deleted pages.

## 1. Problem and goal

The storage and sync rules for private teams exist, but nobody can make a team private. Admins can't deactivate a person, open signup to a company domain, set defaults for new teams, or purge a deleted project. This spec adds those operations and screens, and closes the leaks that a change of team privacy could open.

## 2. Scope

### 2.1 Already built: don't rebuild

| Done | Where |
|---|---|
| `teams.private`, and groups for each model from it | `apps/server/src/db/schema/workspace.ts`, `apps/server/src/sync/models.ts` |
| Membership check at connect, `resync(groups)` when a private membership changes | `apps/server/src/sync/groups.ts`, `hub.ts`, `hub-source.ts` |
| Last member of a private team can't leave | `apps/server/src/handlers/teams/shared.ts` |
| Invites add a private team only while the inviter is a member | `apps/server/src/handlers/invites/store.ts` |
| Moving issues in or out of a private team | `apps/server/src/handlers/issues/move-team.ts` |
| `users.active`, checked by sessions, keys, login and email links | `apps/server/src/auth/store.ts`, `auth/key-auth.ts`, `mail/link-tokens.ts` |
| Inactive people hidden from `UserRef` and shown as "Deactivated" in the directory | `packages/domain/src/refs.ts`, `apps/web/src/features/directory/model.ts` |
| Workspace name and logo | `apps/server/src/handlers/workspace/update.ts`, `apps/web/src/features/workspace/WorkspaceScreen.tsx` |
| Columns `signup_policy`, `allowed_domain`, `defaults`, synced on `Workspace` | `apps/server/src/db/schema/workspace.ts` |
| Recently deleted issues, with restore and Admin purge | SPEC-015, `apps/web/src/features/archive/` |
| `project.delete`, `project.restore`, 30-day `project.expire` | `apps/server/src/handlers/projects/index.ts`, `jobs/project-expiry.ts` |

### 2.2 In scope

1. Create a private team. Change a team's privacy.
2. Admin list of private teams, with member management.
3. Enforce INV-18 everywhere.
4. Deactivate and reactivate a person.
5. Signup by email domain.
6. Defaults for new teams. The workspace URL, read-only.
7. Recently deleted projects, with an Admin purge. Documents when M4 has built them.

### 2.3 Out of scope

Guests, sub-teams, SSO, more than one signup domain, deleting a person, deleting a team, editing `SURFACE_URL` from the app. The audit page is [SPEC-071](SPEC-071-audit-log.md).

## 3. User flows

1. **Create private.** Create team, turn on "Make team private", save. Only the creator is a member.
2. **Go private.** Settings → Teams → ENG → General → "Make team private…". The dialog lists who loses access, how many open issues are unassigned, and what changes. The Admin confirms. Everyone outside the team loses it at once.
3. **Go public.** The same button reads "Make team public…". The dialog says that everyone will see every issue, comment, file and past change.
4. **Admin adds themself.** Settings → Teams → "Private teams" → SEC → "Add member". Adding yourself first warns: "You'll be able to see everything in SEC. This is recorded in the audit log."
5. **Deactivate.** Settings → Members → person → "Deactivate…" → confirm. They are signed out everywhere.
6. **Join by domain.** The login page shows "Sign up". The person enters an email, opens the emailed link, sets a name and password, and is a Member.
7. **Purge a project.** Projects → "Recently deleted" → "Delete permanently…" → confirm.

## 4. Domain changes

### 4.1 Teams

No new team column. `Team.private` changes only through `team.create` and `team.setPrivacy`.

### 4.2 INV-18, now enforced

The assignee of an **open** issue (status category triage, backlog, unstarted or started) in a private team is an active or deactivated member of that team.

- `issue.create`, `issue.update`: assigning a non-member is `INVALID_INPUT` on `assignee`: "Ana isn't a member of SEC. Add them to the team first."
- `issue.bulkUpdate` skips that issue with the same message.
- Leaving or being removed from a private team unassigns that person from its open issues, in the same transaction, with history. It also removes them from the members and lead of projects private to that team.
- Closed issues keep their assignee, as a record.

### 4.3 Going private: the privacy step

All in one transaction. Locks: the Team row first (`FOR NO KEY UPDATE`), then other tables in the accepted order (projects, then issues), each by ascending id.

1. Check the refusal in §4.4.
2. If the Admin isn't a member, add them.
3. Update the Team: `D` in `workspace`, `U` in `team:<id>`.
4. Regroup every row whose groups come from the team: memberships, statuses, labels, cycles, team views, `ViewDefault`, `ProjectTeam`, relations, and **every** issue, archived and deleted ones included. Stored groups must match the group builder exactly afterwards. This removes `user:<creator>` and `user:<assignee>` from issues. Issue children are already in `team:<id>` and don't change.
5. Unassign non-members from open issues, with history.
6. Clear `parentId` on issues of other teams whose parent is in this team, and on this team's issues whose parent is in another private team. Delete relations to issues in other private teams. A relation to a public team's issue is regrouped by its existing builder.
7. Recompute each project of the team:
   - It has another public team: it stays public. If this team was the lead team, the lead team becomes the public team that was added first. The private team's `ProjectTeam` row and issues stay, visible to its members only.
   - It has no other public team: it becomes private to this team. Rows for other private teams are removed and their issues leave the project. Project members who aren't in the team are removed, and so is a lead who isn't. Rewrite members, milestones and overview content with the new groups.
8. Run the **privacy steps** that later features register (`apps/server/src/handlers/teams/privacy-steps.ts`, append-only, the pattern of `issues/purge-steps.ts`). M4 models register notifications and subscriptions of non-members for deletion there.
9. Emit `team.privacy_changed { teamId, private }` and write the audit entry.

Personal rows (favorites, preferences, recents, drafts, `teamOrder`) don't change. They hold ids for their owner only, and an id that doesn't resolve is already hidden.

**Going public** does steps 3, 4 and 7 in reverse: rows regain public groups, and a private project led by the team becomes public. Assignments and parents stay.

### 4.4 Shared views that name the team

A shared view, or a shared default, outside the team may name the team, its statuses, labels or cycles, by id or in `hiddenColumns` by name. Removing part of a filter silently would change what it matches (SPEC-021 D33). So going private is refused with `CONFLICT`:

"2 shared views use ENG: "Release board", "Bugs". Change or delete them first."

The names of views the Admin can't see (views of another private team) are never shown. The message then names only the team, which an Admin may see: "A view in the private team SEC also uses ENG. Ask one of its members to change it."

### 4.5 People

`User.active` changes only through these operations. A private team's "last member" counts active members only.

**Deactivate**, one transaction. Lock every active Admin and the target in one statement by ascending id (the helper in `handlers/members/set-role.ts`, moved to `members/shared.ts`).

- `active = false`.
- Delete all sessions. Close their sockets with `4001` after commit.
- Revoke all API keys with `revokedById = null` (SPEC-060 §4.5). One audit line each, reason `deactivated`.
- Delete magic-link and reset tokens. Revoke pending invites they sent.
- Keep role, memberships, assignments, leads, comments and history.

**Reactivate** sets `active = true`. Sessions, keys and invites don't come back.

### 4.6 Signup by domain

- `signup_policy` is `invite_only` (default) or `domain`, with one `allowed_domain`.
- The domain is lower case, matched exactly against the part after the last `@`. A subdomain doesn't match.
- Public mail providers are refused from a constant list (`gmail.com`, `outlook.com`, `hotmail.com`, `live.com`, `yahoo.com`, `icloud.com`, `me.com`, `proton.me`, `protonmail.com`, `aol.com`, `gmx.com`, `mail.com`): "Anyone can get a gmail.com address. Use your company's domain."
- Email must be configured, because the link proves that the person owns the address.
- Storage reuses `invites`: new column `source text not null default 'admin'`, CHECK in (`admin`, `signup`). `invited_by_id` becomes nullable, with CHECK `source = 'signup' OR invited_by_id IS NOT NULL`. A signup invite has role Member and no teams.
- `invite.list` returns only `source = 'admin'`.
- Changing the policy or domain revokes all pending signup invites. Accept checks the policy again.

### 4.7 Defaults for new teams

`workspace.defaults.team` holds `{ timezone: string | null, estimateScale, autoArchiveMonths, autoCloseMonths: number | null }`, validated with the same schemas as `team.update`. `team.create` applies it. Missing or invalid values fall back to `NEW_TEAM_SETTINGS`. Existing teams don't change.

### 4.8 Project purge

`project.purge` and `project.expire` share one function, moved out of `handlers/projects/index.ts` to `handlers/projects/purge.ts`. It deletes the project and its rows, clears the project from issues, and emits `project.purged`.

## 5. Sync and permissions

### 5.1 Sync groups

No new synced model. `Invite` stays server-only.

### 5.2 A `D` on Team means "start again"

Teams are never deleted, so a `Team` `D` row in `sync_log` always means that a team's privacy changed. Rows logged before it may hold content that is now private, in groups that a non-member still has (`workspace`, `user:<id>`). The rules:

1. **Live:** when the hub sees such a row, it sends `resync(groups)` to every connection, members included, and sends nothing else on it.
2. **Catch-up:** when a client connects with `since` before such a row, the server answers `resync(groups)` and replays nothing. It checks again up to the head before the first delta, like `leftWhileAway`.
3. **Bootstrap** reads rows, not the log, so it is always correct.

A full bootstrap replaces the whole replica in one IndexedDB transaction. It needs no Web Lock, so it also covers plain HTTP, other open tabs (each has its own socket), teams loaded on demand, and people who left the team earlier. `fence()` stops a tab of the old generation from writing old rows back.

**Unsent changes** stay in the queue and are sent after the resync. For an issue the person can't see now, the answer is `NOT_FOUND`: the change is rolled back with the normal toast.

**Limit, stated in the dialog:** a device that is offline keeps what it has downloaded until it reconnects. Nobody can recall data from it.

### 5.3 Who may do what

| Operation | Member | Admin | API key |
|---|---|---|---|
| Create a private team | ✅ | ✅ | As `team.create` today |
| Change privacy | ❌ | ✅ if they can see the team | ❌ session only |
| List private teams, add or remove their members | ❌ | ✅ | ❌ session only |
| Deactivate, reactivate | ❌ | ✅ | ❌ session only |
| Signup policy | ❌ | ✅ | ❌ session only |
| Team defaults | ❌ | ✅ | Admin key for all teams |
| Purge a project | ❌ | ✅ if they can see it | Admin key with `allowDestructive` |

An Admin outside a private team sees its id, name, key, icon, color and members. Never its issues, counts, projects, views or labels. The role is checked on each request, never remembered on a socket.

### 5.4 Leak rules and their tests

Tests use Postgres and aren't held (`apps/server/test/team-privacy-leak.int.test.ts`, `admin-teams-leak.int.test.ts`).

- L1: after a flip to private, a non-member gets no row of the team by bootstrap, by catch-up from any older `since`, or live.
- L2: every ref and query (`issue.get`, `issue.list`, `issue.search`, counts, `/sync/content`, `GET /files/:id`) answers a non-member, a non-member Admin and a key limited to another team exactly as for an unknown id.
- L3: the creator and the former assignee of an issue, now outside the team, get nothing through `user:<id>`.
- L4: `team.listPrivate` and the preview hold no title, count or name beyond §5.3 and §6.
- L5: a Member who calls an Admin operation on a private team gets the same answer for a real id and an unknown id.
- L6: signup answers are the same for unknown, wrong-domain, active and deactivated addresses.

## 6. Operations

All follow the executor. "Session" means `sessionOnly`.

| Operation | Input → output | Permission and errors |
|---|---|---|
| `team.create` (changed) | adds `private?: boolean` (default false) | As today |
| `team.setPrivacy` | `{ team: TeamRef, private: boolean, confirm: true }` → `{ team }` | Admin, session, destructive. `NOT_FOUND` if not visible. `CONFLICT` §4.4. No change: success, writes nothing |
| `team.privacyPreview` | `{ team, private }` → `{ losesAccess: UserSummary[], openIssuesUnassigned, projectsMadePrivate, blockingViews: {id,name}[], blockingPrivateTeams: string[] }` | Admin query, session. Counts only what the actor sees |
| `team.listPrivate` | `{}` → `{ teams: {id, key, name, icon, color, memberIds}[] }` | Admin query, session |
| `team.adminAddMember` | `{ team: AnyTeamRef, user: UserRef }` → `{ teamId, userId }` | Admin, session. Already a member: success |
| `team.adminRemoveMember` | `{ team: AnyTeamRef, user: UserRefIncludingInactive }` → same | Admin, session, destructive. Last active member: `CONFLICT` as today. Applies §4.2 |
| `user.deactivate` | `{ user: UserRefIncludingInactive }` → `{ user }` | Admin, session, destructive. Self: `INVALID_INPUT` "You can't deactivate yourself. Ask another Admin." Last active Admin: `LAST_ADMIN_MESSAGE` |
| `user.reactivate` | same | Admin, session |
| `workspace.setSignupPolicy` | `{ policy: 'invite_only' } \| { policy: 'domain', domain }` → `{ workspace }` | Admin, session. No SMTP: `CONFLICT` "Signup by domain needs email. Set SMTP_URL first." |
| `workspace.update` (changed) | adds `teamDefaults?` | As today |
| `project.purge` | `{ project: ProjectRefIncludingDeleted }` → `{ id }` | Admin, destructive, `keyPermission: 'admin'`. Not deleted yet: `CONFLICT` "Delete the project first." |

`AnyTeamRef` resolves any team by id or key **for an Admin session only**. For anyone else it is `NOT_FOUND`. Use it only in the two operations above.

None of these are optimistic. They have no undo, except `user.deactivate` ↔ `user.reactivate`, which the toast doesn't offer.

**Events:** `team.privacy_changed`, `team.member_added`, `team.member_removed`, `user.deactivated`, `user.reactivated`, `workspace.updated`, `project.purged`. Payloads hold ids, never names.

**Routes**

- `POST /auth/signup { email }` → always `202 {}`, after the same work outline, with the email sent in the background. Limited by IP and email through the attempts store. Only while the policy is `domain`; otherwise `404`.
  - Matching domain, no account: a signup invite, valid 24 hours, replacing an earlier pending one.
  - Active account: a login link.
  - Deactivated, wrong domain: nothing.
- `POST` accept (existing invite route): the email is fixed. It fails if the policy changed: "This link no longer works. Ask an Admin for an invite."
- `GET /auth/capabilities` adds `signup: boolean`. The domain is not returned.

## 7. UI

No new chords (`docs/05-design/shortcuts.md`). Each action is also in `Mod+K` for Admins.

- **Create team dialog:** "Make team private" switch. Help text: "Only members can see this team and its issues."
- **Team → General:** a "Privacy" section, Admins only. The confirm button repeats the action ("Make ENG private"). While `blockingViews` isn't empty, the button is disabled and the views are links.
  - Preview list: names (first 10, then "and 12 more"), "8 open issues will be unassigned", "2 projects become private".
  - Fixed text: "Links and projects shared with other private teams are removed. Offline devices keep what they downloaded until they reconnect."
- **Settings → Teams:** for Admins, a "Private teams" group with teams they aren't in. A row opens a member list only, with add and remove.
- **Settings → Members:** filter Active (default) / Deactivated. Row menu "Deactivate…" and "Reactivate". The confirm says: "Ana is signed out and their API keys are revoked. Their issues and comments stay."
- **Deactivated people** keep name and avatar, dimmed with "Deactivated", on issues, history and comments. Pickers and mentions leave them out. Filters still offer them in a "Deactivated" group.
- **Settings → Workspace:** URL read-only, "Set by SURFACE_URL on the server". "Signup" radio (Invite only / Anyone with an email at …). "Defaults for new teams" with the four fields.
- **Login page:** "Sign up" link when `signup` is true. `/signup` has one email field. After sending: "Check your email. If this address can join, a link is on its way."
- **`/projects/deleted`:** name, deleted by, deleted when, days left. Restore; Admins also "Delete permanently…". Linked from the Projects page menu. Reads the replica. Empty: "No deleted projects."
- Loading, error and offline states follow the existing settings screens. Offline, these actions are disabled with "You're offline."

## 8. Edge cases

- E-1: Two Admins flip the same team at once. The row lock orders them; the second is a no-op or a real flip back.
- E-2: An issue is created or assigned during a flip. It waits for the Team lock and gets the new groups, or `NOT_FOUND`.
- E-3: A non-member has the team's issue open. The page shows the normal "not found" state after the resync.
- E-4: A flip of a team with 20,000 issues. Rows are written in the repo's chunks. Other teams' writes don't wait on the Team lock.
- E-5: A deleted issue of a team made private, restored later. It has team groups only.
- E-6: A project has only private teams left. §4.3 step 7 applies; no project row stays in `workspace`.
- E-7: Two Admins deactivate each other at once. The ordered lock leaves one active.
- E-8: Deactivated person's client is mid-request. The request fails with 401 and the socket closes with `4001`.
- E-9: Deactivating a private team's last active member: `CONFLICT` "Ana is the last member of SEC. Add someone else first." The Admin may see that team's name.
- E-10: A deactivated person uses an old invite or magic link. It fails like an expired one.
- E-11: Email in another case or with spaces. `normaliseEmail` first.
- E-12: SMTP is removed after the policy is set to `domain`. `signup` is false, and the settings page shows "Email isn't set up, so nobody can sign up."
- E-13: Purging a project that was restored in another tab: `CONFLICT`.
- E-14: A client with old code gets `resync(groups)`. It already starts over, so no protocol change is needed.
- E-15: `team.setPrivacy` replayed with the same idempotency key returns the stored result and flips nothing.

## 9. Acceptance criteria

- AC-1: A Member creates a private team. Only they see it.
- AC-2: Going private removes the team from a non-member's open client without a reload.
- AC-3: Leak rules L1–L3 hold after a flip, for a catch-up from every `since` before it.
- AC-4: After a flip in either direction, the stored groups of every row of the team equal what the group builder gives (property test).
- AC-5: Non-members are unassigned from open issues only, with history.
- AC-6: Parents, relations and projects follow §4.3 steps 6 and 7.
- AC-7: Going private is refused while a shared view outside the team names it, by id or by column name, and no hidden view's name is shown.
- AC-8: The preview matches what the flip does, for what the actor sees.
- AC-9: Going public makes everything visible to everyone.
- AC-10: An Admin outside a private team can list it and change its members, and still can't read its content until they join. (L4, L5)
- AC-11: INV-18 holds for create, update, bulk update, leaving and removal.
- AC-12: Deactivation ends sessions, sockets, keys, links and pending invites, and keeps assignments and history.
- AC-13: Nobody can deactivate themself or the last active Admin.
- AC-14: Reactivation restores login with the same role and teams, and no sessions or keys.
- AC-15: Deactivated people are missing from pickers and mentions, and shown with their name elsewhere.
- AC-16: With the domain policy, a matching address joins as a Member through an emailed link. Others can't.
- AC-17: Signup answers don't show whether an account exists or a domain matches. (L6)
- AC-18: Changing the policy stops links already sent.
- AC-19: New teams get the workspace defaults. Existing teams don't change.
- AC-20: Admins purge a deleted project. Members can't. Issues stay.
- AC-21: A privacy step registered by a later feature runs inside the flip transaction.
- AC-22: Unsent changes to a team that went private are rolled back, and the rest are sent.

## 10. Metrics

A flip of a team with 5,000 issues commits in under 5 s at the NFR-10 reference scale (`*.perf.test.ts`, ⏸ held).

## 11. Open questions

1. **Shared views that name the team: refuse or rewrite?** Recommended and used meanwhile: refuse, with the list (§4.4). Rewriting changes what other people's views show without telling them.

## 12. Changes to other docs (not applied)

- **New ADR (next free number), "Privacy changes regroup and may narrow projects".** Records §4.3 step 7 and §5.2. It amends ADR-0038's rule that project visibility never narrows: `team.setPrivacy` is the only exception.
- `docs/03-domain/domain-model.md`: INV-18, replace with "The assignee of an open issue in a private team is a member of that team. Leaving or being removed unassigns them from its open issues." §7: add `team.privacyPreview`, `team.listPrivate`, `team.adminAddMember`, `team.adminRemoveMember`, `workspace.setSignupPolicy`, `project.purge`. Invite: add `source`, make `invitedById` nullable.
- `docs/03-domain/permissions.md`: §2, replace the open note on privacy changes with §5.2 here. §3: add the rows of §5.3. §3.5: add the session-only operations. §5: add L1–L6 as items.
- `docs/06-specs/SPEC-002`: add the `Team` `D` rule to the `resync(groups)` conditions.
- `docs/06-specs/SPEC-003` and `SPEC-060` §5.2: extend the session-only list; add `project.purge` to the Admin operations.
- `docs/06-specs/SPEC-021` §5.3 item 7: point to §4.4 here.
- `docs/06-specs/SPEC-033` E-5: point to §4.3 step 7 here.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Any Member may create a private team; only Admins change privacy | Linear; a flip changes access for everyone |
| D2 | Resync everyone on a flip, not only non-members | One rule, no per-row reasoning; flips are rare |
| D3 | Separate Admin operations for private-team members | `TeamRef` stays "visible to me" everywhere else |
| D4 | One signup domain | The column and FR-AUTH-06 say one |
| D5 | Signup reuses `invites` | The accept page, token rules and tests exist |
| D6 | Deactivation keeps assignments | Linear; FR-MEM-03 keeps names on issues |
