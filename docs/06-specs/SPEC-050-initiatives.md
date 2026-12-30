# SPEC-050: Initiatives

Status: **Draft** · Milestone: **M5** · Date: 2026-12-30 · Covers: FR-INI-01, FR-INI-02, FR-NAV-01 (Initiatives), FR-NAV-03 (`G` `N`) · Plan: [PLAN-050](../07-plans/PLAN-050-initiatives.md)

## 1. Problem & goal

A company goal usually takes several projects. An initiative names the goal, gives it one owner and a target date, and shows the progress and health of each of its projects on one page. It must never tell anyone that a private team's project is part of it.

## 2. Scope / non-scope

In: initiatives with their properties and description, adding and removing projects, the initiatives list, the initiative page with its project roll-up, soft delete and restore, the sidebar entry, `G` `N`, `Mod+K` entries and favorites.

Out: sub-initiatives (FR-INI-03, v2), initiative labels, priority, lead teams, private initiatives, saved initiative views and the initiative graph (Linear has them; the PRD doesn't ask for them in v1). Initiative updates and their health are SPEC-051. The timeline, and filtering and grouping projects by initiative, are SPEC-052.

## 3. User flows

- **Create.** On Initiatives, "New initiative" (also "Create initiative…" in `Mod+K`) opens a dialog: name (required), icon and color, owner, status, target date, description. The owner starts as you, the status as Planned.
- **Browse.** `G` `N` or the sidebar opens `/initiatives` on the Active tab. Tabs: Active, Planned, Completed, All. `J`/`K` move, `Enter` opens.
- **Add projects.** On the initiative page, "Add project" opens a picker with search. A project page and a project row's context menu have "Add to initiative…", a multi-select picker.
- **Follow.** The page lists each project you can see with status, health, lead, target date and progress.
- **Delete.** A confirm dialog; the toast offers "Undo" (restore). The projects are not touched.

## 4. Domain changes

| Model | Load | Fields |
|---|---|---|
| Initiative | eager | id, name (1–120), icon?, color (`COLOR_HUES`, default `gray`), description (editor JSON, ≤ 50 KB, `EMPTY_DOC` when empty), descriptionVersion (from 1), ownerId?, status (`planned` \| `active` \| `completed`), targetDate?, completedAt?, creatorId, deletedAt?, deletedById?, createdAt, updatedAt |
| InitiativeProject | eager | id derived with `uuidv5` from (initiativeId, projectId), initiativeId, projectId, createdAt, updatedAt. Unique on the pair |

Both declare `groups`, like every eager model of theirs. Tables: `initiatives`, `initiative_projects`; foreign keys `ON DELETE RESTRICT`. `favorites` gains `initiative_id` and the target `initiative`.

Rules:
- **INV-28** A project is in an initiative at most once. It may be in several initiatives.
- `completedAt` is set on entering `completed`, kept while the status stays, and cleared on leaving it.
- A deleted initiative keeps its InitiativeProject rows, so restore is lossless. Purge deletes them with logged deletes.
- There is no manual order. A stored order among projects would let a viewer infer hidden neighbours. Projects are ordered by target date (none last), then name, then id.

**Lock order.** Project row (`FOR SHARE`) → initiative row (`FOR SHARE` to add or remove a project, `FOR NO KEY UPDATE` to change it) → InitiativeProject row.

## 5. Sync & permissions

### 5.1 Groups

| Row | Sync group |
|---|---|
| Initiative | `workspace`, always |
| InitiativeProject | **its project's groups**: `workspace` for a public project, `team:<id>` for a private one |

So a non-member never receives the link row, and can't learn that a private project is in the initiative. When a project's groups change (`project.addTeam` making it public), its InitiativeProject rows are written again with the project's other rows.

### 5.2 Leak rules

1. Adding or removing a project **never writes the Initiative row** (no `updatedAt` change), because that delta reaches everyone.
2. Every count, roll-up and sentence on an initiative covers only the projects the actor can see. Nothing says that some are hidden.
3. `initiative.progress` counts only issues the actor can see, as `project.progress` does (SPEC-033 §5.3). Two viewers can correctly see different numbers.
4. Adding or removing a project emits `project.updated` with the project as its subject, never an initiative event, so later consumers filter it by the project's visibility.
5. An invisible project in `initiative.addProject` or `removeProject` is `NOT_FOUND`, worded like an unknown one.

The name and description are visible to everyone, whatever projects are linked.

### 5.3 Who can do what

Any member creates, edits, deletes and restores initiatives (permissions §3.4). An API key limited to some teams can read initiatives, sees only the projects of its teams in them, and can't change them (`allTeamsKey`). `initiative.delete` and `initiative.removeProject` are destructive for API keys.

### 5.4 Offline

The list and the page render from the replica. Edits queue. Progress shows "Progress is available online".

## 6. API

`InitiativeRef`: uuid or exact name; an ambiguous name answers with the candidates. All operations are in the `initiative` domain. Errors are in addition to `NOT_FOUND` for any reference and `CONFLICT` "This initiative is deleted. Restore it first." for every write to a deleted one.

| Operation | Input | Output | Errors |
|---|---|---|---|
| `initiative.list` (query) | `listInput`; filter fields `status`, `owner`, `targetDate`; `orderBy` `name`, `targetDate`, `createdAt` | connection of Initiative without its description | |
| `initiative.get` (query) | `initiative` | Initiative with `description {markdown, json}`, `descriptionVersion`, `projects[] {id, name, status, health, targetDate, leadId}` that the actor can see | |
| `initiative.progress` (query) | `initiative` | `projects[] {id, totals}` (SPEC-033 `Totals`) | |
| `initiative.create` | `id?`, `name`, `icon?`, `color?`, `description?` (Markdown or JSON), `owner?`, `status?`, `targetDate?`, `projects?` (≤ 50 `ProjectRef`) | Initiative | `INVALID_INPUT` for the limits of §4 |
| `initiative.update` | `initiative`, any of `name`, `icon`, `color`, `owner`, `status`, `targetDate` (null clears icon, owner, date) | Initiative | |
| `initiative.updateDescription` | `initiative`, `description`, `baseVersion` | Initiative with description | `CONFLICT` "Someone else changed this description. Reload it and try again." |
| `initiative.addProject` | `initiative`, `project` | `{initiativeId, projectId}` | Adding twice succeeds and changes nothing |
| `initiative.removeProject` | `initiative`, `project` | `{initiativeId, projectId}` | Removing an absent one succeeds |
| `initiative.delete`, `initiative.restore` | `initiative` | Initiative | Both idempotent. Restore after 720 h is `CONFLICT` "This initiative can no longer be restored." |
| ⚙️ `initiative.expire` | `initiative` | `{outcome: 'none' \| 'purged'}` | System only; due is decided again under the lock |

A deleted project is left out of every output. A description that holds a file or image is `INVALID_INPUT` "Images and files can't be added to an initiative yet." `create`, `update`, `addProject`, `removeProject`, `delete` and `restore` are optimistic; `update`, `addProject`, `removeProject` and `delete` have inverses for `Mod+Z`.

**Events:** `initiative.created`, `initiative.updated` (with `changes`; a description save has `data: {description: true, version}`), `initiative.deleted`, `initiative.restored`, `initiative.purged`. No notification in M5: [SPEC-040](SPEC-040-subscriptions-inbox-notifications.md) has no initiative rows.

**Job:** `trash-purge` gains an initiative step that calls `initiative.expire` for initiatives deleted 720 h ago or more.

## 7. UI

- **Sidebar:** "Initiatives" below Projects.
- **`/initiatives`:** page header with "New initiative", the four tabs, and a table: icon and name, health (from SPEC-051's latest initiative update, else a grey dot), the visible projects' health as a row of dots with a count, owner, target date. Order: target date (none last), then name. An overdue target date on an initiative that isn't completed uses the due-date warning color.
- **`/initiative/:id`:** tabs **Overview** and **Projects**. Overview: icon, name, property pills (status, owner, target date), the latest update (SPEC-051), description, then the projects table. Projects: the same table full width. Columns: name (lock icon with "Only <Team> can see this project" on a private one), health, status, lead, target date, progress bar.
- **Project page:** an "Initiatives" property in the side panel, with chips and the multi-select picker.
- **Commands:** Create initiative…, Go to initiatives (`G` `N`), Open initiative… (`O` `N`), and on the page: rename, set status, owner and target date, add project, copy link, favorite (`Alt+F`), delete.
- **States:** "No initiatives yet. Group projects around a goal." with "New initiative"; an empty tab says "No active initiatives"; an initiative without visible projects says "No projects yet" with "Add project"; an unknown or deleted id shows the shared not-found page.

## 8. Edge cases

- **E-1** Two people add the same project at once: one row, both succeed (derived id).
- **E-2** A project is deleted: it leaves the initiative everywhere, and returns on restore. Its purge deletes the InitiativeProject rows first.
- **E-3** A project is added while the initiative is being deleted: the add gets `CONFLICT`.
- **E-4** The owner is deactivated: they stay, shown as a deactivated user. They can't be newly picked.
- **E-5** A private project in an initiative is made public: everyone receives its InitiativeProject row in the same batch as the project.
- **E-6** A member leaves the private team: the link row leaves their replica with the project, and the page and counts update.
- **E-7** A project's last public team turns private (M7): the privacy operation must rewrite its InitiativeProject rows. Recorded as an M7 obligation.
- **E-8** The description is saved from a stale version: `CONFLICT`, and the user's text stays in the editor. The page uses the save controller and merge dialog of [SPEC-045](SPEC-045-concurrent-edit-safety.md) when they are on main, else a Save button.

## 9. Acceptance criteria

- **AC-1** An initiative can be created, edited in every property of FR-INI-01, and appears in another tab by delta.
- **AC-2** Projects can be added and removed from the initiative and from the project. A project can be in several initiatives and never twice in one.
- **AC-3** The list shows the four tabs with the right initiatives, in the order of §7.
- **AC-4** The page shows status, health, lead, target date and progress for each project the viewer can see.
- **AC-5** `initiative.progress` counts only issues the actor can see, and leaves out Canceled and Duplicate issues.
- **AC-6** A non-member (Member or Admin) receives no InitiativeProject row, id, name, count or number of a private project in an initiative: by bootstrap, catch-up, deltas, `initiative.list`, `get`, `progress`, or errors. The same calls give identical answers with and without the private project linked.
- **AC-7** Adding or removing a project writes no Initiative row and emits no initiative event.
- **AC-8** Making a private project public delivers its InitiativeProject rows to everyone.
- **AC-9** Delete hides the initiative everywhere, restore within 30 days brings it back with its projects, and purge leaves no row or favorite behind.
- **AC-10** The description refuses a stale save and stays live in other tabs.
- **AC-11** Every action in §7 runs from the keyboard and `Mod+K`, and property, project and delete changes undo with `Mod+Z`.
- **AC-12** A key limited to a team sees only that team's projects in an initiative and can't change initiatives.

## 10. Metrics / perf budget

200 initiatives with 1,000 links add < 1 MB to the eager replica. `initiative.progress` for 20 projects and 5,000 issues < 300 ms server time. The list opens in < 50 ms from the replica.

## 11. Changes to other docs (not applied)

| Doc | Change |
|---|---|
| domain-model §2 table | InitiativeProject: "Synced (its project's groups)", not `workspace` |
| domain-model §4.13 | Replace the fields with §4 above. Drop `sortOrder` (both), `archivedAt`. Add INV-28 |
| domain-model §4.15 | Favorite target `initiative`, `initiativeId` |
| domain-model §7 | Add `initiative.progress`, `initiative.updateDescription`, `initiative.restore`, ⚙️ `initiative.expire` |
| permissions §2 | Initiatives rule: add "An InitiativeProject row is in its project's groups. Linking a project never writes the initiative." |
| permissions §5 | New item: **Initiatives** (SPEC-050 AC-6 to AC-8), `initiative-leak.int.test.ts` |
| permissions §6 | Initiative purge also deletes favorites; Project purge deletes InitiativeProject rows with logged deletes |
| events.md | Mark the initiative owner notification as not built. Add `initiative.deleted`, `initiative.restored`, `initiative.purged`; linking emits `project.updated` |
| SPEC-033 §5.2 | Making a project public also rewrites its InitiativeProject rows |
| SPEC-021 §3.7, §4.5 | Favorite target `initiative` |
| shortcuts §3.2, §3.9 | `G` `N` specified here; `O` `N` moves from reserved to M5 "Open initiative…" |
| M7 plan | `team.setPrivacy` obligation of E-7 |

## 12. Open questions

None for the user. Defaults are Linear's, or recorded in Decisions.

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-30 | (Draft) Three statuses, as FR-INI-01. Linear's docs now also list Proposed and Canceled |
| D2 | 2026-12-30 | (Draft) A private project may join an initiative and stays visible only to its team, as in Linear |
| D3 | 2026-12-30 | (Draft) The description is an eager field with a version, because initiatives are few. No content model |
