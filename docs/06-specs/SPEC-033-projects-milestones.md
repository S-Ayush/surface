# SPEC-033: Projects and milestones

Status: **Accepted** (M3 gate, 2026-12-16) · Milestone: **M3** · Date: 2026-12-16 · Covers: FR-PROJ-01…04, FR-PROJ-07, FR-INS-01 (project graph) · Plan: [PLAN-033](../07-plans/PLAN-033-projects-milestones.md)

## 1. Problem & goal

Some outcomes take many issues, often from more than one team. A project gives them one page with an owner, a target date, milestones and honest progress, without exposing what a private team is doing.

## 2. Scope / non-scope

In: projects, project teams and members, milestones, the project and milestone properties on issues, the project page (overview and issues), progress and its graph, soft delete and restore.

Out: the projects list page, project views, search and favorites (SPEC-034); resources and documents (M4); project updates and health, initiatives, timeline (M5); project labels, dependencies, templates, date precision (v2); comments on projects.

## 3. User flows

- **Create.** "New project" on the projects page or in `Mod+K`. Name is the only required field; the lead team defaults to the current team.
- **Plan.** On the project page set status, priority, lead, members, teams, start and target date inline, write the overview, add milestones and drag to order them.
- **Add work.** `Shift+P` on an issue or selection picks a project; a second picker step offers its milestones. The project's Issues tab is a normal issue view with filters, grouping and board.
- **Finish.** Set the status to Completed or Canceled. Open issues are left as they are.
- **Delete.** The project goes to Recently deleted for 30 days. Its issues keep existing and show no project meanwhile.

## 4. Domain changes

| Model | Load | Fields |
|---|---|---|
| Project | eager | id, name (1–120), icon, color, summary (≤ 255), status (`backlog` \| `planned` \| `in_progress` \| `paused` \| `completed` \| `canceled`), priority 0–4, leadId?, leadTeamId, startDate?, targetDate?, completedAt?, canceledAt?, archivedAt?, deletedAt?, deletedById?, creatorId |
| ProjectTeam | eager | id derived from (projectId, teamId), projectId, teamId |
| ProjectMember | eager | id derived from (projectId, userId), projectId, userId |
| ProjectMilestone | eager | id, projectId, name (1–120), description (≤ 2,000, plain text), targetDate?, sortOrder |
| ProjectContent | content, parent Project | overview (editor JSON, ≤ 200 KB), version, as IssueContent |

Issue gains `projectId?` and `projectMilestoneId?`, both `ON DELETE SET NULL`.

Rules:
- INV-16, INV-17 as in the domain model. INV-12: the milestone belongs to the issue's project; changing or clearing the project clears the milestone in the same write.
- `startDate ≤ targetDate` when both are set.
- A deleted project is left on its issues in the database and treated as "no project" by every read, filter and grouping, so restore is lossless. Purge clears the references with logged updates.
- Completed and canceled projects are archived by the existing daily lifecycle job after the lead team's `autoArchiveMonths`.

**Lock order.** Project row (`FOR SHARE` to reference it, `FOR NO KEY UPDATE` to change it) → ProjectTeam rows → milestone row (`FOR SHARE`) → issue row. All before the issue row.

## 5. Sync & permissions

### 5.1 Visibility

A project is one of two kinds, decided by its teams:

- **Public project:** at least one public team. `leadTeamId` must be a public team. The Project, its content, milestones, members and public ProjectTeam rows are in `workspace`. The ProjectTeam row of a private team is in `team:<that team>` only, so non-members don't learn that the team takes part.
- **Private project:** exactly one team, and it is private (D1). Everything is in `team:<that team>`. Members must be members of the team.

One private team at most for a private project, because with two, the Project row's `leadTeamId` and the other rows would tell each team's members about the other private team.

### 5.2 Transitions

- Adding an issue to a project adds the issue's team to the project (INV-17) if the result is valid: any team may join a public project; only its own team's issues may join a private project. Otherwise `INVALID_INPUT` "This project is private to <Team>".
- Adding a public team to a private project makes it public. It needs `confirmPublic: true` and the dialog says the name, overview, milestones, documents and links become visible to everyone.
- Removing the last public team from a public project is refused: visibility never narrows.
- A team can't be removed while the project has issues from it. Refused with the count the actor can see, or "issues you can't see".

### 5.3 Progress

`project.progress` is a server query over the issues **the actor can see**: scope, started, completed, by count and by estimate, overall and per milestone, plus weekly points derived from issue timestamps and history. Canceled and Duplicate issues are out of scope. Nothing is stored or synced, so two viewers can correctly see different numbers, and the page says "Based on issues you can see" when a private team takes part that the viewer is in.

### 5.4 Who can do what

Anyone who can see a project can edit it (permissions §3.4). `project.delete` is destructive for API keys. A key restricted by `teamIds` sees a project only through a ProjectTeam row of an allowed team.

## 6. API

| Operation | Notes |
|---|---|
| `project.list`, `project.get`, `project.progress` | Queries. *Changed 2026-12-30:* `project.list` is a `*.list` of SPEC-003 §7.1 (`nodes`, `pageInfo`, 25 by default; by name; the project view's filter fields and `name`) |
| `project.create`, `project.update`, `project.updateOverview` | `updateOverview` takes `baseVersion`, as issue descriptions |
| `project.delete`, `project.restore` | Soft delete, 30 days, `trash-purge` gains a project step |
| `project.addTeam`, `project.removeTeam`, `project.addMember`, `project.removeMember` | §5.2 |
| `milestone.create`, `milestone.update`, `milestone.delete` | `update` takes `position: {after?, before?}`. Deleting clears it from issues with logged updates |
| `issue.create`, `issue.update`, `issue.bulkUpdate` | New fields `project: ProjectRef \| null`, `milestone: MilestoneRef \| null`. Inverses restore both |

`ProjectRef`: uuid or exact name (ambiguous names answer with the candidates the actor can see). Filter engine: `project`, `milestone`, both with none. Grouping: project. History: `project` and `milestone` in `updated`, stored as ids and resolved when read, because a public issue's viewers can't see a private project's name. Events: as in events.md.

_Added 2026-12-30:_ `project: null` on `issue.create` and `issue.bulkCreate` means the new issue does not take its parent's project (SPEC-030 AC-1).

## 7. UI

Routes `/project/:id` (Overview) and `/project/:id/issues`, as pill tabs (no slug, as built 2026-12-30). Header: breadcrumb, favorite and an actions menu (copy link, delete). Overview, as in Linear: icon, name, summary, property pills, description, milestones. Side column (can be hidden): properties, milestones with per-milestone progress, progress. Delete offers Restore in its toast, and a deleted project's address offers it for 30 days. Graph is the SVG component from SPEC-032 with a table fallback. Offline: everything eager renders; progress shows "Progress is available online".

## 8. Edge cases

- **E-1** An issue is assigned to a project while the project is being deleted: it serialises on the project row and gets `NOT_FOUND`.
- **E-2** A milestone is deleted while an issue is being assigned to it: `CONFLICT`.
- **E-3** Two people add the same team or member at once: one row, both succeed (derived ids).
- **E-4** The lead is deactivated: `leadId` stays and renders as a deactivated user.
- **E-5** A project's only private team turns public (M7): the privacy-change operation must recompute the project's groups. Recorded as an M7 obligation.
- **E-6** The overview is saved from a stale version: `CONFLICT`, the user's text is kept.
- **E-7** A project is restored after its lead team was deleted: the lead team becomes the oldest remaining public team.
- **E-8** A public issue is in a public project and then moves to a private team (SPEC-031): the project stays, and only that team's members see the issue counted.

## 9. Acceptance criteria

- **AC-1** A project can be created, edited in every property of FR-PROJ-01, and appears in another tab by delta.
- **AC-2** An issue has at most one project; changing or clearing it clears the milestone.
- **AC-3** Adding an issue to a public project adds its team; an issue from another team cannot join a private project.
- **AC-4** INV-16 and the two visibility kinds hold after any sequence of project operations (property test).
- **AC-5** Making a private project public needs confirmation; a public project cannot become private.
- **AC-6** A non-member receives nothing of a private project, and nothing that names a private team taking part in a public project, by bootstrap, catch-up, deltas, content, history or any read operation.
- **AC-7** Milestones can be created, edited, reordered and deleted, and issues can be assigned to them.
- **AC-8** Progress by count and by estimate, overall and per milestone, counts only issues the actor can see and excludes Canceled and Duplicate.
- **AC-9** The overview loads on demand, stays live and refuses a stale save.
- **AC-10** Delete hides the project everywhere, restore within 30 days brings it back with its issues and milestones, purge clears the references.
- **AC-11** Project and milestone changes on issues are undoable, one and in bulk.
- **AC-12** The project and milestone filters and the project grouping give the same result on client and server.

## 10. Metrics / perf budget

`project.progress` for 2,000 issues < 250 ms server time. 500 projects add < 1 MB to the eager replica.

## 11. Open questions

None. Resolved questions are in Decisions.

## 12. Changes to accepted docs on acceptance

| Doc | Change | ADR |
|---|---|---|
| permissions §2 | Replace the Projects rule with §5.1 and §5.2 | Yes: ADR-0038, project visibility |
| sync-protocol §4.2 | `/sync/content` accepts `project:<uuid>` parents | No |
| SPEC-011 §4.8 | Project and milestone locks before the issue row | No |
| SPEC-015 | Project purge step; archive of closed projects | No |
| SPEC-020, 021, 022 | Project grouping, filter fields, bulk fields and inverses | No |
| domain-model §4.12 | ProjectContent, `deletedById`, derived ids | No |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-16 | A project made only of private teams has exactly one private team (was Q1, decided by the user) |
