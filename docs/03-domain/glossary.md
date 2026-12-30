# Surface: Glossary

Status: **Draft v0.1** · Date: 2026-11-06

*Changed 2026-11-12 (M1 acceptance gate, SPEC-010, SPEC-012 and SPEC-015 §12): "Trash" becomes **Recently deleted**; archive is automatic for issues and read-only, labels are archived by hand; new terms **Draft** and **Restore**. Label group, Reaction, Sync group and Replica follow SPEC-010 D10, SPEC-013 D8 and ADR-0020.*

*Changed 2026-11-30 (M2 acceptance gate, SPEC-020 to SPEC-023 §12): **View** and **Favorite** change; **Display settings** is renamed **Display options**; new terms **Swimlane**, **Personal display**, **Filter chip**, **Advanced filter**, **Label page**, **Team order**, **Pinned team**, **Server part**, **Selection**, **Anchor**, **Peek**, **Undo entry**, **Bulk action bar**, **Command context**, **Search page**, **Recent items**, **Profile**, **Members directory** and **Pre-filled create URL**. These are M2 terms: the features arrive with the M2 slices.*

*Changed 2026-11-30 (M6 acceptance gate, SPEC-060 and SPEC-061 §12; **not built yet**): **API key** changes; new terms **Session-only operation**, **Limited key** and **MCP endpoint**.*

One definition per term. Docs, code, UI copy, and MCP operation names all use these terms exactly.

| Term | Definition |
|---|---|
| **Workspace** | The single top-level container of one Surface install (one company). There is exactly one per install. |
| **User** | A person with an account. Role is **Admin** or **Member**. A user is either **active** or **deactivated**. |
| **Admin** | A user who can manage workspace settings, members, API/MCP settings, webhooks and the audit log, and who can permanently delete issues from Recently deleted. |
| **Member** | A regular user. Can do everything except Admin functions. |
| **Team** | A group of users that owns issues, a workflow, labels, cycles, triage, and templates. Identified by a **team key**. |
| **Team key** | 2–5 uppercase letters (e.g. `ENG`), unique in the workspace, used as the prefix of issue identifiers. |
| **Private team** | A team whose data is visible and synced only to its members. |
| **Team membership** | The link between a user and a team. |
| **Issue** | The unit of work. Belongs to exactly one team and has a title and a status. |
| **Issue number** | A per-team sequential integer assigned by the server, never reused. |
| **Identifier** | The human-readable issue reference, `<TEAM KEY>-<number>` (e.g. `ENG-123`). Old identifiers redirect after a team move. |
| **Workflow** | A team's ordered set of workflow statuses. |
| **Workflow status** (status) | A named state an issue can be in (e.g. "In Review"). It always belongs to one status category. |
| **Status category** | A fixed classification of statuses, in this order: **Triage, Backlog, Unstarted, Started, Completed, Canceled**, plus the system category **Duplicate**. Automations depend on categories, never on status names. |
| **Active issue** | An issue whose status is in the Unstarted or Started category. |
| **Closed issue** | An issue whose status is in the Completed, Canceled, or Duplicate category. |
| **Priority** | One of No priority (0), Urgent (1), High (2), Medium (3), Low (4). |
| **Estimate** | An integer number of points on the team's estimate scale (off, linear, exponential, fibonacci, or t-shirt). |
| **Label** | A tag on issues. It is a **workspace label** (usable by every team) or a **team label** (usable only on that team's issues). |
| **Label group** | A label that contains child labels. A group is **single-select** by default (an issue carries at most one of its labels; adding one replaces the other) or **multi-select**. |
| **Sub-issue / Parent** | An issue can have one parent issue. The children of a parent are its sub-issues. |
| **Relation** | A typed link between two issues: **blocks** (with its inverse, *blocked by*), **related**, or **duplicate of**. |
| **Comment** | A rich-text message on an issue or a project update. It can have one level of replies. |
| **Mention** | A reference to a person, issue, project or document inside rich text, stored as an id, never a label (SPEC-041). |
| **Reaction** | An emoji a user adds to a comment, an issue, or a project update. |
| **Attachment** | A file or link attached to an issue. |
| **History** (activity) | The record of every change to an issue: who (or which API key / MCP), what, and when. |
| **Cycle** | A team's time box (1–8 weeks), created automatically on a repeating schedule. Its state is **upcoming**, **active**, or **completed**. |
| **Cooldown** | An optional gap between cycles (0–2 weeks). No issue can be planned into a cooldown. |
| **Rollover** | Moving the unfinished issues of a completed cycle into the next cycle. |
| **Project** | A set of issues working toward one outcome, with a lead, teams, dates, milestones, and updates. An issue is in at most one project. |
| **Lead team** | The team that owns a project. A project has one lead team and can have other contributing teams. |
| **Project lead** | The one user responsible for a project. |
| **Milestone** | An ordered stage within a project, optionally with a target date. Issues of the project can be assigned to it. |
| **Project update** | A post on a project with a **health** value (On track / At risk / Off track) and rich text. |
| **Health** | The latest stated condition of a project or initiative: On track, At risk, Off track, or none. |
| **Initiative** | A strategic goal that groups projects. It has an owner, a status, and a target date. |
| **Document** | A rich-text page scoped to the workspace, a team, or a project. |
| **Template** | A pre-filled issue (properties plus description) defined per team. |
| **View** | Either **built-in** (All issues, Active, Backlog of a team) or **custom** (saved filters and display options, with a **scope**: workspace, team or personal, and an owner). |
| **Filter** | A condition that restricts which records a view shows. |
| **Display options** | Layout (list or board), grouping, sub-grouping, ordering, visible properties, and toggles of a view (SPEC-020). Renamed from "Display settings" (Linear's and SPEC-020's term, same meaning). |
| **Manual order** | The one workspace-wide ordering of issues (and projects) that everyone shares (`sortOrder`, a fractional sort key), moved by drag or by the `Alt` keys (SPEC-020). |
| **Swimlane** | A board's sub-group row that runs across every column. |
| **Personal display** | A user's own display options for one view, saved at once and synced to their devices. "Set as default for everyone" changes the view's default instead (SPEC-021 §3.6). |
| **Filter chip** | One condition of a filter, shown in the filter bar under a view's header. |
| **Advanced filter** | A filter of conditions in nested groups joined by AND or OR, built in a popover (SPEC-021 §3.11). |
| **Label page** | The page that lists the issues of one label (or label group): of one team for a team label, of every team for a workspace label. It is the target of a label favorite (SPEC-021 §3.13). |
| **Team order** | The user's own order of their teams in the sidebar, set by drag and synced (the `teamOrder` preference). |
| **Pinned team** | A public team that an open multi-team view keeps loaded in the replica while the view is open. It doesn't count toward the 5 on-demand teams, and it counts toward the replica budget ([ADR-0028](../04-architecture/adr/0028-views-pin-teams.md)). |
| **Server part** | The issues of a view's teams that don't fit the replica budget. They are read from the server (`issue.list`) and shown in the same list as the replica's rows (ADR-0028). |
| **Favorite** | A user's personal shortcut shown in the sidebar. In M2 it points to an issue, a view, a team view, a team, a label or a user. Projects and cycles arrive with M3, documents with M4, initiatives with M5. |
| **Selection** | The issues a user has marked in a list or on a board, to change, delete or restore them together (SPEC-022). |
| **Anchor** | The row a range selection (`Shift`) starts from. |
| **Peek** | A small read-only card with an issue's main fields, opened with `Space` on a row or card (SPEC-022 §3.8). |
| **Undo entry** | One user action on the undo stack, whatever number of operations it sent. The stack is per tab, in memory, at most 100 entries ([ADR-0030](../04-architecture/adr/0030-undo-redo-inverse-operations.md)). |
| **Bulk action bar** | The toolbar at the bottom of a list or board while issues are selected. |
| **Command context** | The kind of thing a command acts on (an issue, a selection of issues, a list, a view, a team, and so on). `Mod+K` and a right-click menu list the same commands for the same context. An item type tells the menu which context it has by registering a *context target* (PLAN-022 S28). |
| **Search page** | The page at `/search`, opened with `/`, that searches every issue the user can see with filters and display options (SPEC-023). |
| **Recent items** | The issues and people a user opened and the commands they ran lately, synced across their devices as ids only. Recent searches stay on the device. |
| **Profile** | A member's page at `/profiles/:username`, with their assigned and created issues. |
| **Members directory** | The page at `/members` that lists every active user, for every member. Admin actions stay in Settings. |
| **Pre-filled create URL** | A link that opens the new-issue composer with some fields already set (title, team, status and so on; SPEC-023 §3.9). |
| **Subscription** | A user following an issue or project, which makes them receive notifications about it. |
| **Notification** | An Inbox entry generated for one user by an event on something they subscribe to. |
| **Inbox** | A user's list of notifications. |
| **Snooze** | Hiding a notification (or a triage issue) until a given time. |
| **Triage** | A team's intake queue for issues created by non-members. Issues are reviewed there before entering the workflow. |
| **Accept / Decline** | Triage actions. Accept moves the issue to the team's default status. Decline moves it to Canceled. |
| **Archive** | Automatic hiding of long-closed issues, projects, and cycles, after the team's period. Nobody archives an issue by hand. An archived issue is read-only, is listed on the team's archive page, and comes back only by **restore**. Labels are the exception: they are archived and unarchived by hand, and an archived label stays on its issues but can't be newly added. |
| **Recently deleted** | Where deleted issues go (soft delete), shown as a tab of the team's archive page. A deleted issue is read-only and can be restored for 30 days. After that it is **purged** (permanently deleted) by a job, or earlier by an Admin. The UI never says "trash". |
| **Restore** | Returning an archived or recently deleted issue to live. It is the only way back from either state. |
| **Draft** | A user's unsaved issue (one per team, from the composer) or unsent comment (one per issue). Saved on the server and synced only to its owner's devices, listed on the Drafts page. |
| **Operation** | A named, typed action in the Operation Registry (e.g. `issue.update`). It is the only way data changes, whether from the UI, the API, or MCP. |
| **Operation Registry** | The single catalog of all operations, with their schemas, permissions, keywords, and examples. |
| **Transaction** | A client-side batch of one or more operations, applied optimistically and then confirmed or rejected by the server. |
| **Sync group** | A visibility scope that decides which clients receive a record: `workspace`, `team:<id>` (every team's issues and their children, and all of a private team's data), or `user:<id>` (a user's own data, and the public-team issues they created or are assigned). A connection receives a public team's `team:<id>` when its client subscribes to the team. |
| **lastSyncId** | The global, monotonically increasing number the server assigns to every committed change. It orders all changes. |
| **Delta** | A change broadcast from the server to clients: insert, update, archive, unarchive, delete, or sync-group change. |
| **Replica** | A client's copy of workspace data, kept in IndexedDB and in memory: every eager model other than Issue in full, the live issues of the teams it subscribes to and the user's own issues, and the content of issues it has opened. Archived and deleted issues are never in it ([ADR-0020](../04-architecture/adr/0020-partial-issue-sync.md)). |
| **API key** | A personal secret token used for the API and MCP. Its scope is read or read-write, optionally limited to certain teams, with an optional `allow-destructive` flag. *Changed 2026-11-30 (SPEC-060 §5.6, M6 gate; not built yet):* its scope is its **permissions**: full access, or a selection of Read, Write, Admin, Create issues and Create comments. The other parts stay. |
| **Session-only operation** | *Added 2026-11-30 (SPEC-060 §5.2, M6 gate; not built yet).* An operation that no API key can call, only a signed-in browser or the system (for example `user.setRole`). |
| **Limited key** | *Added 2026-11-30 (SPEC-060 §4.1, M6 gate; not built yet).* An API key with `teamIds`: it reaches only those teams. A key with no `teamIds` reaches every team its owner can see. |
| **MCP endpoint** | *Added 2026-11-30 (SPEC-061 §1, M6 gate; not built yet).* The address `/mcp`, with a read-only twin, `/mcp/readonly`, where an AI client uses an API key to call the two tools `search_operations` and `execute_operation`. |
| **Webhook** | An Admin-configured HTTPS endpoint that receives signed event payloads. |
| **Audit log** | An Admin-only record of security-relevant events. |
| **Actor** | Who performed a change: a user (UI), a user via an API key, a user via MCP, or the system (automations). |
