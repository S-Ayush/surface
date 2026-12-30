# SPEC-034: Projects list, project views and planning navigation

Status: **Accepted** (M3 gate, 2026-12-16) · Milestone: **M3** · Date: 2026-12-16 · Covers: FR-PROJ-06, FR-VIEW-10 (project views), FR-NAV-01/02/04/08 (their M3 parts) · Plan: [PLAN-034](../07-plans/PLAN-034-project-views-planning-navigation.md)

## 1. Problem & goal

Cycles and projects are only useful if they are one keystroke away. This spec adds the projects list, saved project views, and puts cycles and projects into the sidebar, search, favorites and the command menu.

## 2. Scope / non-scope

In: workspace and team projects pages, project filters / grouping / ordering, custom views with `model: project`, sidebar entries, favorites for projects and cycles, projects in search and the command menu, navigation shortcuts, the M3 close-out.

Out: the project page itself (SPEC-033), cycle pages (SPEC-032), timeline layout (M5), project updates and health columns (M5), documents in search (M4).

## 3. User flows

- `G` `P` opens Projects. `O` `P` opens a picker of projects by name. `G` `C` opens the current team's current cycle.
- On Projects: `F` filters, Display options group and order, "Save view" makes a custom project view (workspace, team or personal), exactly like issue views.
- `/` or `Mod+K` finds projects by name. Typing `p ` first limits the menu to projects.
- Star a project or a cycle and it appears under Favorites.

## 4. Domain changes

- **Project view state:** filters on status, priority, lead, member, team, start date, target date, creator; grouping by status, lead, priority, team or none; ordering by manual name order, name, status, priority, target date, last updated, last created; display properties lead, status, priority, target date, teams, progress. Default: grouped by status, ordered by target date, Completed and Canceled hidden. List layout only in M3.
- **CustomView.model** accepts `project`. `filters` and `display` are validated against the schema of the view's model. `model` never changes after creation.
- **Favorite.target** gains `project` (`projectId`) and `cycle` (`cycleId`), each with `ON DELETE CASCADE` through logged deletes at purge.
- **Recent** gains `project`.

## 5. Sync & permissions

- Projects are eager, so the list, its filters and name search run on the replica and work offline. The progress column is the exception: one batched `project.progress` call for the visible rows, blank offline.
- The SPEC-021 scope check extends to project views: a shared view may name only teams, users and projects the whole scope can see, at every depth of the filter.
- Favorites and recents are in `user:<id>`. A favorite whose target the owner can no longer see is hidden and removed by the server, as for issues.
- Team-restricted API keys see a project view's rows through SPEC-033 §5.4.

## 6. API

- `view.create`, `view.update` accept `model: project`. `favorite.add` accepts the two targets.
- `project.list` takes the same filter document as a project view.
- `search_operations` indexes the new cycle and project operations with no change to MCP itself.

## 7. UI

- Routes: `/projects`, `/projects/view/:id`, `/team/:key/projects`.
- The list is a table as in Linear (2026-12-30): name, priority, lead, teams, target date, issues, status with percent. "New project" is in the page header and opens a dialog. "Save view" shows once a filter or a display option differs.
- Sidebar: **Projects** at workspace level; under each team **Cycles** (only when the team has cycles on, with Current and Upcoming) and **Projects**.
- Command menu: a Projects section for typed queries after Quick results, the `p ` prefix mode, and actions "New project", "Go to current cycle", "Add to project…", "Add to cycle…".
- Empty states: "No projects yet. Create one to group issues toward an outcome."; "No projects match these filters" with Clear filters.

## 8. Edge cases

- **E-1** A saved project view groups by lead and the lead is deactivated: the group stays, marked deactivated.
- **E-2** A client from before M3 reads a view with `model: project`: the schema hash change reloads it first, so it never renders one as an issue view.
- **E-3** A favorited cycle's team turns cycles off: completed cycles stay favorited; deleted upcoming ones disappear with their favorites.
- **E-4** Two projects share a name: search and `O P` show both, with lead team and status to tell them apart.
- **E-5** A workspace project view filters by a team that later turns private: the SPEC-021 scope cleanup removes the condition.

## 9. Acceptance criteria

- **AC-1** The workspace and team projects pages list exactly the visible projects, offline included.
- **AC-2** Filtering, grouping and ordering follow §4 and give the same result on client and server (property test).
- **AC-3** A project view can be saved in each scope, shared, edited and deleted under the SPEC-021 permission rules.
- **AC-4** A shared project view cannot name a private team or private project its scope can't see.
- **AC-5** Projects and cycles can be starred and unstarred, and the sidebar updates in other tabs.
- **AC-6** Project names are found by local search and in `Mod+K`, including the `p ` prefix, and private projects never appear for non-members.
- **AC-7** `G P`, `O P`, `G C` and every new action are in the shortcut registry, the `?` overlay and `Mod+K`.
- **AC-8** The sidebar shows Cycles only for teams with cycles on.
- **AC-9** M3 exit: a two-week cycle with a project, sub-issues and a blocked issue is run on Surface by hand, and SPEC-061 AC-22 passes by hand.

## 10. Metrics / perf budget

The projects page with 500 projects renders from the replica in < 100 ms. Local project search < 50 ms.

## 11. Open questions

None.

## 12. Changes to accepted docs on acceptance

| Doc | Change | ADR |
|---|---|---|
| SPEC-021 §4.1, §4.4, §4.5 | `model: project`, scope check over projects, two favorite targets | No |
| SPEC-023 | Projects in local search, `p ` prefix, Recent target | No |
| shortcuts, command-menu, design-system | Mark the reserved M3 entries as specified | No |
| permissions §2 | Project views in the scope-check paragraph | No |

## 13. Changes while building (2026-12-23)

- §4: there is no separate "manual name order": projects carry no sort key, so it would equal name order. Grouping by team uses the project's lead team, so each project sits in one group; the `team` filter still matches every team the project takes part in.
- §5: the progress column is computed on the client from the replica (`progressTotals`), not by one batched `project.progress` call, so it also shows offline. `project.progress` stays for the API and for other clients.
- §4, §5: `Recent` gaining `project` is not built in M3 (it needs a column and a migration of its own). Projects reach Mod+K, `O` `P` and favorites.
- §3, §7: this build has no search worker or Quick results (SPEC-023), so the Projects section and the `p ` prefix rank project names with the command menu's own fuzzy match over the replica. It already holds only the projects the user can see.
- §6: `favorite.add` names a cycle as `{team, cycle}`, where the team scopes the cycle (number, id, `current`, `next` or `previous`).

