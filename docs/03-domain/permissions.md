# Surface: Permissions & Sync Groups

Status: **Draft v0.1** · Date: 2026-11-06 · Implements: FR-MEM, FR-TEAM-05, NFR-14

*Changed 2026-11-12 (M1 acceptance gate, SPEC-010 to SPEC-015 §12): issues and their children are in `team:<id>` for public teams too, with a public team's issue also in its creator's and assignee's `user:` groups ([ADR-0020](../04-architecture/adr/0020-partial-issue-sync.md)); drafts; team settings, workspace labels and Automations; restore, Recently deleted and purge; threads and issue reactions; attachments and file visibility; new leak checks for every M1 model, content route and read operation.*

*Changed 2026-11-30 (M2 acceptance gate, SPEC-020 to SPEC-023 §12): views, view defaults, view preferences, favorites and recents in the sync groups (§2) and their action rules (§3.4, §3.5); search in the enforcement table (§4); bulk edits (§3.3); new leak checks for the manual order, bulk operations, views, favorites, search and recents, and two accepted exceptions (the re-space estimate and the search timing channel) (§5); purge also deletes favorites and recents (§6). All of this is **M2** behaviour: the M2 slices build it, and every new check in §5 is unticked until its test exists.*

*Changed 2026-11-30 (M6 acceptance gate, SPEC-060 and SPEC-061 §12; **not built yet**; [ADR-0032](../04-architecture/adr/0032-api-keys.md), [ADR-0033](../04-architecture/adr/0033-mcp-transport.md)): API keys are server-only and no longer in `user:<id>` (§2); keys have the permissions of SPEC-060 §5.6 instead of `read` / `read_write` (§1, §3.5); session-only operations and the operations that need a key for all teams (§3.5); Members create keys only while an Admin allows it (§3.1); new leak checklist items (§5).*

Two questions decide every access check:
1. **Visibility:** *can this user's client receive this record?* This is decided by **sync groups** and enforced at the sync layer, the API, and MCP.
2. **Action:** *can this user perform this operation on a record they can see?* This is decided by the **permission matrix** and enforced by the Operation Registry.

A user can never act on something they cannot see.

---

## 1. Principals

| Principal | Description |
|---|---|
| **Admin** | Workspace administrator |
| **Member** | A regular user |
| **Team member** | A user with a TeamMembership in the specific team |
| **API key / MCP** | Acts *as its owner*, further narrowed by the key's scope (`read` / `read_write`), `teamIds`, and `allowDestructive`. *Changed 2026-11-30 (SPEC-060 §5.6, M6 gate; built in PLAN-060 S1):* the key's scope is its **permissions** (full access, or a selection of Read, Write, Admin, Create issues and Create comments), §3.5 |
| **System** | Automations and jobs. Not subject to checks, but always attributed in history. |

---

## 2. Sync groups (visibility)

| Sync group | Who receives it | What belongs to it |
|---|---|---|
| `workspace` | Every active user | Workspace, users (public fields), **public** teams and their memberships, statuses, labels, templates, cycles, workspace labels, initiatives, projects that include ≥ 1 public team, shared workspace views, **the views and defaults (`ViewDefault`) of public teams (M2)**, workspace documents |
| `team:<id>` | Members of **private** team `<id>`. For a **public** team: every connection whose client subscribes to the team (any active user may). | Issues and all issue children, for every team, public or private. For a private team also: the team and its memberships, statuses, labels, templates, cycles, team views and defaults (`ViewDefault`, M2), team documents. |
| `user:<id>` | Only user `<id>` | Preferences, personal views, view preferences, favorites, recents (`Recent`, SPEC-023, M2), subscriptions, notifications, drafts (`Draft`, SPEC-012), and the issues of **public** teams that user `<id>` created or is assigned (not their children) |

**Rules**
- **Issues** ([ADR-0020](../04-architecture/adr/0020-partial-issue-sync.md), SPEC-011 §5.7): a private team's issue is in `team:<id>` only. A public team's issue is in `team:<id>`, `user:<creatorId>` and, when assigned, `user:<assigneeId>`. A private team's issue never carries a `user:` group.
- **Children of an issue** (content, history, comments, reactions, attachments) carry the issue's `teamId` and are in `team:<teamId>` only, never in the issue's `user:` groups. Milestones, project updates, and their comments inherit the project's groups.
- **Team subscriptions** (SPEC-011 §5.7): a connection's groups are `workspace`, `user:<id>`, `team:<id>` for each private team the user is a member of, and `team:<id>` for each public team its client subscribes to. The server accepts a subscription to a public team, or to a private team the user is a member of. Anything else (an unknown id, a private team the user isn't in) is ignored the same way, and the partial bootstrap answers it with an empty stream.
- **Projects:** a project belongs to `workspace` if any of its teams is public. Otherwise it belongs to the union of its private teams' groups. Every member of any of those private teams sees the whole project, but only the issues from teams they can see.
- **Relations across scopes:** an `IssueRelation` is synced only to users who can see **both** issues. Its groups are the intersection of the two issues' groups.
- **Initiatives** are always `workspace`. Projects inside an initiative are filtered by the project's own visibility.
- **Notifications** that reference a record the user can no longer see are hidden on the client and removed by the server.
- **Group changes** (a user joins or leaves a private team, or a team changes privacy) emit `G` (sync-group change) deltas. On join, the client fetches the group's data. On leave, the client **purges** the group's data from IndexedDB and memory. An assignee change on a public team's issue changes the row's groups: the repo logs `D` with the old groups, then `U` with the new ones (sync-protocol §6).
- **Views and defaults (M2, SPEC-021 §4.1, §5.1):** a workspace view is in `workspace`; a team view and a team's `ViewDefault` are in the team's groups (a public team: `workspace`; a private team: `team:<id>`); a personal view is in `user:<ownerId>`. A scope change changes the row's groups (`D` with the old ones, then `U`). A personal view's owner never changes and only its owner or an Admin can turn a shared view personal, which makes the actor its owner, so a personal row never enters another user's group (SPEC-021 D22).
- **The scope check (M2, SPEC-021 §4.4):** a shared view or default reaches everyone in its scope, so its `filters` and `display` may name only teams, statuses, labels and label groups that the **whole scope** can see: for a workspace view or a public team's view or default, public teams, their statuses and labels, and workspace labels; for a private team's view, those plus that team and its statuses and labels. It covers **ids and names** (the tagged `hiddenColumns` keys, `status:<category>:<name>` and `label:<name>`), at every depth of a nested filter, and each condition is judged alone (an `or` doesn't excuse an id). The server checks every write that sets or changes a filter or display, and the client runs the same pure function first. **An id or a name that the actor can't see is answered exactly like an unknown one** (`NOT_FOUND`, same code, message, path and details; only `correlationId` differs), on `view.create`, `view.update` (a scope change included), `view.setDefaultDisplay` and `viewPreference.set`. One that the actor can see but the whole scope can't is `INVALID_INPUT`, and its message names only a team the actor is in. Personal views and `viewPreference.set` run the first check only, because only their owner reads them. Users can always be named.
- **Drafts** are in their owner's `user:<id>` group only. A draft respects no team permission: it is the owner's own data, and the server never resolves its `teamId` or `issueId` into anything visible.

**Private teams and Admins:** Admins see a private team's **metadata** (name, key, member list) in Settings → Teams through a non-synced admin query. They can add members, including themselves, and every such action is audit-logged. Admins do **not** receive a private team's content unless they are members.

---

## 3. Permission matrix (actions)

✅ allowed · ❌ not allowed · 👤 own records only · 🛡 Admin only

### 3.1 Workspace & people
| Operation | Member | Admin |
|---|---|---|
| View workspace, users, public teams | ✅ | ✅ |
| Update workspace settings, signup policy, MCP toggle | ❌ | ✅ *(Changed 2026-11-30, SPEC-061 §12, M6 gate; not built yet: the MCP toggle is also session-only, §3.5)* |
| Create / revoke invites | ❌ | ✅ |
| Change roles, deactivate / reactivate users | ❌ | ✅ |
| Update own profile and preferences | ✅ | ✅ |
| View audit log, manage webhooks, view System page | ❌ | ✅ |
| Create / revoke **own** API keys | ✅ *(Changed 2026-11-30, SPEC-060 §5.1, M6 gate; not built yet: Members create keys only while Member API keys is on; revoking their own always works)* | ✅ |
| Revoke **any** API key | ❌ | ✅ *(Changed 2026-11-30, SPEC-060 §5.1, M6 gate; not built yet: an Admin also sees every key and the API settings. The Admin does not see which private teams a key reaches)* |

### 3.2 Teams
| Operation | Non-member (public team) | Team member | Admin |
|---|---|---|---|
| View team and its data | ✅ | ✅ | ✅ (private: metadata only, unless a member) |
| Join / leave | ✅ join | ✅ leave | ✅ |
| Add / remove members | ❌ | ✅ | ✅ |
| Edit team settings: workflow statuses (create, edit, reorder, delete), default status, team labels (create, edit, archive, unarchive, delete, move to the workspace), estimate settings, Automations (auto-archive, auto-close), cycles, triage, templates | ❌ | ✅ | ✅ |
| Create a team | ✅ (any member) | — | ✅ |
| Change privacy (public ↔ private) | ❌ | ❌ | 🛡 |

*Private teams: non-members can do nothing (they cannot see the team at all).*

**Workspace labels** (SPEC-010 D9): every team uses them, so team membership doesn't apply. Every Member and Admin can read, create, edit, move between groups, archive, unarchive and delete them. A team label can move to the workspace; a workspace label never moves to a team (SPEC-010 D11). A label named by uuid is checked against **its own team**, whatever `team` the call names: a member of ENG who names ENG for a DES label gets `FORBIDDEN` (SPEC-010 D28).

### 3.3 Issues & children (on teams the user can see)
| Operation | Member | Admin |
|---|---|---|
| Create an issue | ✅ (non-members of the team: lands in Triage if enabled) | ✅ |
| Edit any property, move, set parent or relations | ✅ | ✅ |
| Triage actions (accept / decline / duplicate / snooze) | Team members only | ✅ |
| Delete an issue (it goes to Recently deleted) | ✅ | ✅ |
| Restore an archived or deleted issue | ✅ | ✅ |
| List recently deleted issues (`issue.listDeleted`) | ✅ | ✅ |
| Permanently delete (purge) a deleted issue | ❌ | 🛡 |
| Comment, reply, react (on a comment or on the issue) | ✅ | ✅ |
| Resolve or reopen a thread | ✅ | ✅ |
| Edit / delete a comment | 👤 | ✅ (delete only) |
| Attach a file or a link | ✅ | ✅ |
| Rename or remove an attachment | 👤 or team member | ✅ |

- **Archived and deleted issues are read-only** (SPEC-015 §4.3): every direct edit by a person, an API key or MCP (fields, description, labels, comments, reactions, attachments) is `CONFLICT` until the issue is restored. Nobody archives an issue by hand: archive is automatic only. Settings cascades and system jobs still write these issues.
- **Bulk edit, delete and restore (M2, SPEC-022):** `issue.bulkUpdate`, `issue.bulkDelete` and `issue.bulkRestore` follow the single operations' rules **per issue**: anyone who can see an issue may edit, delete or restore it, `issue.bulkDelete` is destructive (an API key needs `allowDestructive`), and archived and deleted issues are skipped with `CONFLICT` as for a single edit. Visibility is checked per issue under the actor's groups and a key's `teamIds`; an invisible issue is skipped exactly like an unknown one (§5).
- **System-only operations** (`issue.autoArchive`, `issue.autoClose`, `attachment.setPreview`) are run by the system actor only. No user, API key or MCP client can call them.

### 3.4 Planning, knowledge & views
| Operation | Member | Admin |
|---|---|---|
| Create / edit / delete projects, milestones, initiatives | ✅ | ✅ |
| Post a project update | ✅ | ✅ |
| Edit / delete a project update | 👤 | ✅ (delete only) |
| Create / edit / delete documents | ✅ | ✅ |
| Create a workspace, team or personal custom view (M2) | ✅ (a team view: anyone who can see the team) | ✅ |
| Edit a shared view | ✅ (anyone who can see it) | ✅ |
| Edit a personal view | 👤 owner | 👤 owner |
| Change a shared view's owner | ✅ anyone who can edit it. A team view's new owner must be able to see the team. | ✅ |
| Turn a shared view into a personal one | 👤 owner | ✅ (the view becomes the actor's) |
| Delete a shared view | 👤 owner | ✅ |
| Delete a personal view | 👤 owner | 👤 owner |
| "Set display as default for everyone" | ✅ (anyone who can see the team, or who can edit the view) | ✅ |
| Personal data (notifications, favorites, view preferences, recents, subscriptions, drafts) | 👤 | 👤 |

*Views (M2, SPEC-021 §5.2): an Admin can act only on views they can see, so a private team's views are not theirs to read or delete unless they are a member. A personal view's owner never changes (`owner` on a personal view is `INVALID_INPUT`), and turning a shared view personal by anyone but its owner or an Admin is `FORBIDDEN`. The caps are 500 view preferences and 100 favorites per user.*

### 3.5 API key / MCP narrowing
*Changed 2026-11-30 (SPEC-060 §5.6, M6 gate; partly built in PLAN-060 S1; [ADR-0032](../04-architecture/adr/0032-api-keys.md)):* `read` and `read_write` below are replaced by the key's **permissions**. Null means full access. Otherwise a key has 1–5 of Read, Write, Admin, Create issues and Create comments, and they add up. A permission never gives a key more than its owner has, and never allows a session-only operation. *Built 2026-11-30 (PLAN-060 S1):* the code uses `permissions` (null is full access), session-only operations, an Admin owner for Admin operations at step 3 (full access included), `p.allTeamsKey(action)`, and an empty `teamIds` list that reaches no team (only null is every team). No real keys exist yet. The `read`, `read_write` and "Admin operations" rows below are the old rule, kept for history: the code no longer has them, and the *Permissions* and *Admin permission* rows replace them. Keys that can't read, `/mcp/readonly` and the upload route are not built yet.

| Key scope | Effect |
|---|---|
| `read` *(replaced, see note above)* | Only operations with `kind = query`. Mutations return `FORBIDDEN`, and `search_operations` hides them. |
| `read_write` *(replaced, see note above)* | Queries plus non-destructive mutations |
| `allowDestructive` | Additionally allows operations flagged `destructive` (`*.delete`, `team.removeMember`, `user.deactivate`, …) |
| `teamIds` | The key sees and acts only on those teams' data, as a subset of what its owner can see. It narrows in SQL on every read path and ref (issues, statuses, labels, comments, attachments, files, `issue.listDeleted`), because any user may subscribe to a public team's group and a public team's issues also reach `user:` groups (SPEC-011 §5.6). |
| `teamIds` and workspace labels | A key narrowed by `teamIds` can't mutate workspace labels, or move a team label to the workspace (it creates one): `FORBIDDEN`. It can still read workspace labels and apply them on its teams' issues (SPEC-010 §5). |
| `teamIds` and views (M2, SPEC-021 §5.2) | Team views and team defaults of other teams are `NOT_FOUND`. A key can read workspace views but can't create, update, delete or set the default display of them, or move a view to the workspace (`FORBIDDEN`), as for workspace labels. **A narrowed key never reaches a personal view,** its owner's own included: `view.get`, `view.update`, `view.delete`, `view.setDefaultDisplay` and any `ViewRef`, by id or by name, answer `NOT_FOUND` identical to an unknown id, and `view.list` leaves personal views out (a personal view skips the whole-scope check, so its filters may name a private team). It can't create a personal view or make a view personal (`FORBIDDEN`). |
| `teamIds`, favorites, preferences and `teamOrder` (M2, SPEC-021 §5.2) | `favorite.list` leaves out favorites whose target the key can't see (another team's, a personal view's). `favorite.add`, `viewPreference.set` and `viewPreference.reset` naming a personal view or another team's view, team, label or issue are `NOT_FOUND`; so are `favorite.remove {favorite}` and `favorite.reorder` for a favorite whose target the key can't see. A narrowed key can't write `teamOrder` (`FORBIDDEN`), and `user.updatePreferences` returns `teamOrder` cut to the key's teams (and `homeTeamId` as null outside them). Recents are the user's own rows; `recent.record` of another team's issue through a narrowed key is `NOT_FOUND` (SPEC-023 §5.2). |
| Admin operations *(replaced, see note above)* | Allowed only if the owner is an Admin **and** the key is `read_write` (and destructive where flagged) |
| Permissions *(M6, SPEC-060 §5.6; built in PLAN-060 S1 for the code, with no real keys yet)* | **Read:** every query except Admin ones, and file downloads. **Write:** Read, plus every mutation except Admin ones (creating issues and comments, and uploads included). **Admin:** Read, plus the operations nobody but an Admin may run (today `workspace.update`, `invite.list`, `invite.revoke` and `issue.purge`). It does not include Write. Only an Admin can create a key with it, and it stops working while the owner isn't an Admin. **Create issues:** only `issue.create`. **Create comments:** only `comment.create`. **Full access:** everything the owner can do with a key, including operations added later. A destructive operation also needs `allowDestructive`. Members create keys only while Member API keys is on. |
| Admin operations and the Admin permission *(M6; built in PLAN-060 S1)* | Need an Admin owner **and** the Admin permission or full access (replaces the `read_write` rule above). The owner is checked at step 3 for every key, full access included, so a Member's key never lists them |
| Keys that can't read *(M6, SPEC-060 §5.6; not built yet)* | A key with only Create issues, Create comments or both gets only the fields listed in `createOnlyFields` (`issue.create`: `id`, `identifier`, `url`; `comment.create`: `id`), never `lastSyncId`, and a fixed message per error code from step 7 onwards, with no names, candidates or identifiers. Error codes still show whether something its owner can see exists. Things the owner can't see look unknown (`NOT_FOUND`). |
| Session-only operations *(M6, SPEC-060 §5.2; built in PLAN-060 S1 for the eight that exist today, `apiKey.*` and `apiSettings.update` follow in S3b)* | No key (`api` or `mcp` actor) may call them: `FORBIDDEN` before input is read. They are `apiKey.create`, `apiKey.list`, `apiKey.listWorkspace`, `apiKey.revoke`, `apiSettings.update` (which includes the MCP toggle), `user.createResetLink`, `user.setRole`, `invite.create`, `team.addMember`, `user.changePassword`, `session.list`, `session.revoke` and `session.revokeOthers`. Every operation that gives another person access is session-only. Operations with `secretOutput` are session-only too, and the sync queue refuses them. `user.setRole` and `team.leave` are destructive. |
| `teamIds` and workspace-wide operations *(M6, SPEC-060 §5.3; built in PLAN-060 S1 except `POST /files/upload`, which is S4)* | A key limited to some teams can't call `team.create`, `workspace.update`, `invite.list`, `invite.revoke` or `user.updateProfile`, and can't use `POST /files/upload`: `FORBIDDEN` with "This API key is limited to some teams, so it can't <action>. Use a key for all teams." Still allowed: `workspace.get`, `user.me`, `user.get`, `user.list`, `team.suggestKey` and the owner's own drafts. |
| `/mcp/readonly` *(M6, SPEC-061 §4.8; not built yet)* | The actor is marked read-only from the matched route. Every mutation is `FORBIDDEN`, and search and suggestions leave mutations out. The mark only takes access away. |

---

## 4. Enforcement points

| Layer | Check |
|---|---|
| **Sync bootstrap & deltas** | The server sends only records whose groups intersect the connection's groups, in bootstrap (full and partial), deltas (`A` and `V` included, with `syncGroups` cut to the connection's) and `/sync/content`. Tested by the private-team isolation suite (NFR-14). |
| **Operation Registry** | Before the handler runs: (1) authenticate the actor, (2) check the key scope, (3) resolve references and confirm they are **visible** to the actor, (4) check the permission matrix rule, (5) validate invariants inside the DB transaction. |
| **File downloads** | One rule on every request (`GET`, `HEAD`, `If-None-Match`, `?download=1`) and in `FileRef` (SPEC-014 §4.2), after key `teamIds` narrowing. An unclaimed `attachment` or `inline` upload is readable by its uploader only. A file owned by an issue (attachment or inline file, or a preview of one) is readable by whoever can see the issue, archived and deleted included, with no uploader exception. A detached file is readable by nobody. Avatars and the logo keep the M0 rule. Anything else is `404`, identical to a missing file. **One exception** (SPEC-014 D28, 2026-11-24): `attachment.createFile`'s `file` input (`FileRefIncludingDetached`) also resolves a detached `attachment` file whose issue the actor sees, so an undone removal can attach it again to the same issue. Downloads and every other `FileRef` never use it, so the download matrix is unchanged. |
| **Search (server-side, API / MCP)** | Results are filtered by visibility *before* ranking, so counts don't leak either. **M2 (`issue.search`, SPEC-023 §5.3):** (1) visibility is in SQL (`sync_groups && visibleGroups(actor)`, a key's `teamIds`) before matching is ranked, limited or counted, and a comment matches only through its issue; (2) ranking uses only each row's own properties, with no statistics over the table, so a private team's issues never change the visible results or their order; (3) a snippet is cut from the matched visible row and sent as plain text with highlight ranges; (4) no suggestion ("did you mean", word completion) is drawn from stored text; (5) the query text is never logged: the operation's log line holds its name, duration and outcome and, of the query, only its length and the result count, and request URLs of the app's own routes are logged without their query string. |
| **Client** | Hides UI for actions the user lacks. This is a convenience only and never the source of truth. |

---

## 5. Leak checklist (must be covered by tests)

*Updated 2026-11-24 (M1 docs catch-up):* items covered by a named test are ticked, with the test files (all in `apps/server/test/`, integration tests that the testing hold exempts). Unticked items belong to features that are not built yet, or have no named test.

- [x] Non-member bootstrap contains zero rows from private team X. *Covered: `sync-groups.int.test.ts`, `issue-leak.int.test.ts`, `content-leak.int.test.ts`, `attachment-leak.int.test.ts`, `draft-groups.int.test.ts`.*
- [ ] A private-team issue, mentioned as `X-12` in a public comment, renders as a plain "inaccessible issue" chip for non-members.
- [ ] A relation between a public issue and a private issue is not synced to non-members.
- [x] `issue.count` / `issue.groupBy` through the API exclude invisible issues. *Covered: `issue-leak.int.test.ts`, `lifecycle-leak.int.test.ts`.*
- [ ] A notification is never generated for a user who cannot see the record.
- [ ] After a user is removed from private team X, their client purges X's data and the server rejects their reads of it.
- [ ] Webhook payloads for private-team events are sent only if an Admin explicitly includes private teams (default: excluded).
- [ ] An API key with `teamIds=[A]` cannot read team B through MCP `search_operations` examples or errors. *Until MCP lands (M6), `lifecycle-leak.int.test.ts` checks `GET /api/ops`, where `search_operations` will take its examples, for the lifecycle operations. M6's MCP leak test reruns that catalog check against `search_operations` itself (PLAN-015 S5).* *Changed 2026-11-30 (SPEC-061 §12, M6 gate; not built yet): the M6 items below (`mcp-leak.int.test.ts`) replace this item.*
- [ ] **API keys** *(M6, SPEC-060 §5.5, `api-key-leak.int.test.ts`; not built yet; added 2026-11-30):* (1) a key never reads or changes a private team its owner isn't in, and after the owner leaves a team the next request gets `NOT_FOUND`, worded as for an unknown id. (2) A key limited to team A can't read or change team B, public or private, through any operation or file route, and when A no longer exists or isn't visible it never becomes a key for all teams. (3) `apiKey.list` and `apiKey.listWorkspace` never return the id, name or number of teams the caller can't see, including through filtering, sorting or counting. (4) Another person's key id is `NOT_FOUND` for a Member. (5) Invalid and valid keys on `/sync/*` get no data. *Items 4 and 5 aren't about private teams, so unit tests cover them.*
- [ ] **MCP** *(M6, SPEC-061 §5.2, `mcp-leak.int.test.ts`, on both `/mcp` and `/mcp/readonly`; not built yet; added 2026-11-30):* (1) `execute_operation` never shows a private team to someone outside it, or another team to a limited key, in results, counts, errors, candidates or suggestions, and an invisible item is worded as an unknown one (`NOT_FOUND`). (2) `search_operations` answers depend only on the registry and the key's permissions: two workspaces with different data give byte-identical answers for the same key settings, and examples use only fixture values. (3) Hidden operations don't affect search results, their order, counts or suggestions (a unit property test). (4) `RESULT_TOO_LARGE` measures only a result the caller is allowed to read. (5) Replaying a mutation stored before the owner lost access returns only what SPEC-061 §4.7 allows (`resultOmitted`, no `skipped` and no count).
- [x] **Team subscriptions** (SPEC-011): a subscription to an unknown team and to a private team the user isn't in are ignored identically, and the partial bootstrap `?groups=team:<id>` answers both with an empty stream. No `user:` group ever carries a private team's issue or any issue child row. *Covered: `subscribe-leak.int.test.ts`, `comment-leak.int.test.ts`, `attachment-leak.int.test.ts`.*
- [x] **Issue reads** (SPEC-011, SPEC-015): `issue.list`, `issue.count`, `issue.groupBy`, `issue.get`, `issue.listDeleted` and `IssueRef` never return or resolve a private team's issue for a non-member (`NOT_FOUND`, worded as for one that doesn't exist), and an API key's `teamIds` narrow them on public teams too. `issue.purge` by an Admin who isn't a member is `NOT_FOUND`. *Covered: `issue-leak.int.test.ts`, `lifecycle-leak.int.test.ts`, `resolvers.int.test.ts`.*
- [x] **`/sync/content`** leaves out unknown and invisible parents the same way (never an error), and never returns a private team's description, history, comments or reactions to a non-member. *Covered, including a parent cut by the byte budget (SPEC-011 D16): `content-leak.int.test.ts`, `comment-leak.int.test.ts`, `lifecycle-leak.int.test.ts`.*
- [x] **`A` and `V` frames** carry the full row through `clientRow`, with `syncGroups` cut to the connection's groups, like `I` and `U`. *Covered: `archive-wire-leak.int.test.ts`, `issue-leak.int.test.ts`.*
- [x] **History** never stores the name of a row that some viewer of the issue can't see (SPEC-011 §4.4). *Covered 2026-11-24: "never names a private team's status, label or user to someone who can read the issue" in `history-leak.int.test.ts` (`/sync/content`, socket catch-up and the activity lines). In M1 it holds by construction: an edit can't give an issue another team's status or label (`issue-leak.int.test.ts`, INV-06), users are visible to everyone, and attachments belong to the issue.*
- [x] **Statuses and labels** (SPEC-010): `status.list`, `label.list`, `label.usage`, `StatusRef` and `LabelRef` never return or resolve a private team's statuses or labels for a non-member. `label.usage` counts and `removedFromIssues` include only issues the actor can see. *Covered: `status-leak.int.test.ts`, `label-leak.int.test.ts`, `archive-wire-leak.int.test.ts`, `resolvers.int.test.ts`.*
- [x] **Comments and reactions** (SPEC-013): `comment.list` and `CommentRef` never return or resolve a private team's comment for a non-member (`NOT_FOUND`). *Covered: `comment-leak.int.test.ts`, `lifecycle-leak.int.test.ts`.*
- [x] **Attachments and files** (SPEC-014): `AttachmentRef`, `FileRef` and `GET /files/:id` (`GET`, `HEAD`, `If-None-Match`, `?download=1`) follow the visibility matrix of SPEC-014 §4.2: an invisible, detached or someone else's unclaimed file is `404`, byte-identical to a missing file apart from `correlationId`, and an uploader who leaves a private team loses access to its files. A saved document that names an invisible file is refused with one message for every case. *Covered: `files-leak.int.test.ts`, `attachment-leak.int.test.ts`, `lifecycle-leak.int.test.ts`; the one-message refusal also in `attachment-claim.test.ts` (unit).*
- [x] **Drafts** (SPEC-012): another user's drafts never reach a replica, and a draft for a team the user left holds nothing the user couldn't already see. *Covered: `draft-groups.int.test.ts`.*
- [x] **Archived and deleted issues** (SPEC-015; added 2026-11-24, PLAN-015 S5): every operation that takes an issue, comment or attachment ref answers an archived or deleted private-team issue like an unknown one, for a Member, an Admin outside the team (E12) and a key limited to other teams (E13), and writes nothing; `issue.listDeleted` and the lists and counts that take archived issues leave it out; `/sync/content` and `GET /files/:id` of such an issue are byte-identical to an unknown one; its lifecycle deltas never reach an outsider; `issue.purge` by a non-member Admin is `NOT_FOUND`. *Covered: `lifecycle-leak.int.test.ts`, `issue-leak.int.test.ts`.*

*Added 2026-11-30 (M2 acceptance gate, SPEC-020 to SPEC-023 §12). Every check below is M2 behaviour and **unticked**: none has its test yet. Test names are the ones the specs give; where a spec names none, the acceptance criteria are listed.*

- [ ] **Manual order** (SPEC-020): a `position` neighbour that is invisible to the actor is treated as absent, exactly like an unknown id, and the key computed for a **normal** move doesn't depend on invisible issues; the answer, the stored key and the rewritten rows are the same for an invisible and an unknown neighbour in both modes (normal and re-space). A re-space never sends a non-member an id or any field of an invisible issue, and each rewritten row's `U` goes only to that row's own groups. *Tests: `order-position-leak.int.test.ts` (SPEC-020 AC-14), `order-respace-leak.int.test.ts` (AC-25). What a re-space does reveal is the accepted exception below.*
- [ ] **Bulk operations** (SPEC-022): a bulk operation answers an invisible issue exactly like an unknown id (the resolver's `IssueRef` message, identical apart from the ref as given, over `POST /api/ops` and `/sync/mutate`), writes nothing, logs and delivers nothing for it, and never resolves a status or label name in an invisible team (a name is resolved only in its own element's issue's team); an Admin outside the private team gets the same; `skipped` never names a private team, issue, status or label, and a stored result replays identically; naming one invisible issue by identifier and by UUID gives two skips, never "Each issue can be named once.", which would tell it from an unknown one. *Tests: `bulk-leak.int.test.ts` (SPEC-022 AC-10, AC-11).*
- [ ] **Context menus** (SPEC-022 AC-34): a private team's team item, view, favorite, comment or issue that leaves the replica is no longer right-clickable and its open menu closes; a command naming it is `NOT_FOUND`, identical to an unknown id; no menu text carries a name or count of an invisible item. *Test: `context-menu-leak.int.test.ts`.*
- [ ] **Views and defaults** (SPEC-021 §5.3 items 1 to 6 and 8 to 15): a private team's CustomView and ViewDefault never reach a non-member (bootstrap, partial bootstrap, catch-up, deltas), and `view.get`, `view.list`, `ViewRef` and `view.setDefaultDisplay` answer them `NOT_FOUND`, identical to an unknown id; personal views, ViewPreference and Favorite rows reach only their owner; a workspace or public-team view or default can never store a private team's id, status or label, **or a status or label name that only private teams have**, at any depth of a nested filter, and a value the actor can't see is refused like an unknown one with the same answer on `view.create`, `view.update`, `view.setDefaultDisplay` and `viewPreference.set`; moving a view into a private team sends `D` to everyone who loses it; deleting a view deletes every user's favorites and preferences of it, each `D` only to its owner; personal views stay with their creator (`view.update {owner}` on one is `INVALID_INPUT`, turning a shared view personal by a non-owner Member is `FORBIDDEN`, and no sequence of calls puts a personal row into another user's group); a narrowed API key never reaches a personal view (§3.5): `view.*` and `ViewRef` answer `NOT_FOUND`, `view.list` and `favorite.list` leave it out, and `favorite.*` and `viewPreference.*` naming it are `NOT_FOUND`; no such answer contains the view's id, name or any filter or display value. *Tests: leak tests of SPEC-021 AC-9 to AC-11, AC-27, AC-32, AC-33 and AC-47 (file names not given by the spec).*
- [ ] **Favorites, team order and label pages** (SPEC-021 §5.3 items 4, 9, 10, 11, 13): `favorite.add`, `favorite.remove` and `viewPreference.set` naming an invisible issue, view, team or label (by uuid, key or name) are `NOT_FOUND`, identical to an unknown id; a Favorite row of any target reaches only its owner; `favorite.list` never returns a favorite whose target the actor can no longer see; `user.updatePreferences {teamOrder}` naming a private team the user isn't in is `NOT_FOUND`, identical to an unknown key, and the order is never sent to anyone else; `/label/:id` and `/team/:key/label/:id` for a private team's label render the same not-found state as an unknown id and send no request; purging an issue or deleting a label deletes each user's favorites (and a label's label-page preferences) of it, each `D` only to its owner.
- [ ] **A view's server part** (SPEC-021 §5.3 item 14, AC-33): the `issue.list` requests of a view's server part add only a `team` condition naming public teams the user can see; the user's own filter is sent as written, and an unknown or invisible team uuid in it matches nothing (the list answers, not `NOT_FOUND`); the new `scope` input is ANDed beside visibility and a key's `teamIds` and can't widen them, so the view never holds, counts or pages a private team's issue for a non-member, even when a `?filter=` link names that team; `issue.groupBy {by: 'team'}` returns only teams the actor can see; server rows live in memory only and leave the view in the same batch when their team leaves the user's visible set. Tests: `apps/server/test/issue-scope-leak.int.test.ts` (SQL part: `issue-list-scope.test.ts`, `issue-group-by-team.test.ts`), PLAN-021 S3.
- [ ] **Search** (SPEC-023 AC-14 to AC-16): for a non-member, `issue.search` never returns, counts, pages or snippets a private team's issue or a comment on one, archived or not, for any query (title, description or comment words, or its identifier); the answer to a query that matches only private rows is identical, apart from `correlationId`, to the answer to a query that matches nothing, and a query for a private team's identifier (`SEC-12`) answers like an identifier that doesn't exist; the visible results (ids, order, `matchedIn`, snippets, highlights, `totalCount`) are the same with and without a private team's matching rows present (a property test); an API key with `teamIds=[A]` gets only team A's issues; `issue.search {team}` naming a team the actor can't see answers like an unknown team; `GET /api/ops` examples name no private row; errors never name a row. *Tests: `search-leak.int.test.ts`.*
- [ ] **Client search surfaces** (SPEC-023 AC-10, AC-17): after the replica removes a private team (leaving it, an unsubscribe), no search surface shows its issues in the same batch (`Mod+K`, the Search page, recents, profile lists); profiles and the members directory show a private team and its memberships only to its members; a pre-filled create link naming a private team, its status, label or member reads exactly like an unknown value for a non-member.
- [ ] **Recents** (SPEC-023 §5.3 item 12, AC-28): a `Recent` row reaches only its owner (bootstrap, catch-up, deltas, an eviction's `D` included); `recent.record` of a private team's issue by a non-member (Member or Admin), of an unknown issue, and of another team's issue through a key with `teamIds=[A]` is `NOT_FOUND`, identical, and writes nothing; `recent.remove` with another user's `RecentRef` answers like an unknown id; purging an issue deletes every user's recents of it, each `D` only to its owner; a row never holds text (title, name or query). *Test: `recent-leak.int.test.ts`.*
- [ ] **Private-team privacy flip** (SPEC-021 §5.3 item 7, an **M7 obligation of `team.setPrivacy`**, public to private): the team's own views (`scope = team`) and `ViewDefault` rows are in `workspace` while the team is public, so the flip must rewrite each through the repo in the same transaction (`D` with the old groups, then `U` with `team:<id>`), so every non-member loses them; their owners who aren't members keep the owner field. And shared rows that name the team, or its statuses or labels, by id or by `hiddenColumns` name (workspace views, other public teams' views and their defaults) would leak: M7 must refuse the flip while any exists, or rewrite them, dropping those ids and names, in the same transaction. A name still passes if another team the row's scope can see has a status or label of that name. Not built in M2.

**Accepted exception (SPEC-001 D2, 2026-11-07):** team keys are unique across the workspace (INV-03), so a non-member can learn that a private team's key is taken (`team.create` answers `CONFLICT`, `team.suggestKey` skips the key). Nothing else about the team: the answer never carries its name or id. Every other reference to a private team by a non-member is `NOT_FOUND`, worded exactly as for a team that doesn't exist (`server/test/team-ops-leak.int.test.ts`).

**Accepted exception (SPEC-020 D14, corrected by D19, 2026-11-30): the estimate a re-space gives.** A re-space of the manual order rewrites the keys of up to 1,000 other issues around an insertion point (up to 1,250 rows in one bulk call, with the call's own issues), private ones included. A non-member sees which of their own issues were rewritten, and so has a rough idea of the run's size. The new keys are a uniform random sorted sample of the key range, so the gap between two issues they can see **gives an estimate of how many invisible issues lie between them**, in a re-spaced stretch (with 101 keys and 40 hidden issues, the gap is about 40% of the range, ±5%). D14 first said a gap never counts hidden issues: that was wrong. Nothing else about an invisible issue is sent: no id, title or other field (`order-respace-leak.int.test.ts`). In re-space mode the moved issue's insertion point can also lie after hidden rows between its visible neighbours (SPEC-020 §4.3 item 3); anyone who sees both neighbours and the issue still sees the right order. This holds for re-spacing only: a normal move's key never depends on an invisible issue. **The user accepted this on 2026-11-30 ([ADR-0027](../04-architecture/adr/0027-shared-manual-order.md)).**

**Accepted exception (SPEC-023 Q9, D1, 2026-11-25): the search timing channel.** The answer time of `issue.search` can depend on how many invisible rows match before the visibility filter drops them. SPEC-023 judges it coarse (many probing queries needed) and a count at most, never text, and bounds it with a 3 s statement timeout. The user accepted it as a residual risk. Everything else in search (results, counts, ranking, snippets, suggestions, logs) stays leak-tested (the Search items above) ([ADR-0031](../04-architecture/adr/0031-search-partial-replica.md)).

---

## 6. Purge & reference rules (INV-21)

| When purging… | Then… |
|---|---|
| Issue | Delete, through the repo (foreign keys never cascade): reactions, comments, attachments, history, content, relations (M3), subscriptions and notifications (M4). Delete **every file row the issue owns**: attachment files (detached or not), inline files, and their previews (SPEC-014 §4.7). File rows follow the byte protocol (SPEC-014 §4.5): each storage key goes to the server-only `blob_release` table, and `files-cleanup` removes the bytes after commit only when no other row uses them. The Issue and its Attachments log a `D`; content rows log none (SPEC-015 §4.5). **M2:** it also deletes **every user's favorites and recents of the issue** (SPEC-021 §4.5, SPEC-023 §4.5), through the repo, each `D` only to its owner's `user:` group, never the purger's or anyone else's. Sub-issues: M3 (deleting a parent deletes its sub-issues, SPEC-015 §4.7). |
| Project | Null `projectId` and `projectMilestoneId` on its issues. Cascade-delete milestones, updates and their comments, ProjectTeam, ProjectMember, InitiativeProject, and its documents. |
| Initiative | Cascade-delete InitiativeProject rows. |
| Label (hard delete, SPEC-010) | Its id is removed from `labelIds` on every issue that has it (archived and deleted ones included), with no history and no `updatedAt` change. A group is deleted only when it has no labels. **M2:** it also deletes every user's favorites of the label and their label-page `ViewPreference` rows, through the repo, each `D` only to its owner (SPEC-021 §4.5). |
| View (hard delete, M2) | Deletes every user's favorites and preferences of the view through the repo, each `D` only to its owner (SPEC-021 §4.5, §5.3 item 6). |
| Status (hard delete, SPEC-010) | Refused while any issue uses it (archived and deleted ones included), and for the default and auto-close statuses. Nothing cascades. |
| Document | Hard delete. Mentions of it render as "deleted document". |
| User | **Never purged.** Users are only deactivated. |
| Team | Not supported in v1 (archive is v2). |
