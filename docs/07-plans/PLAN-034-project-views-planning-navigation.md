# PLAN-034: Projects list, project views and planning navigation

Implements: [SPEC-034](../06-specs/SPEC-034-project-views-planning-navigation.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 22 ideal days

Prerequisites on main: PLAN-021 (custom views, favorites), PLAN-023 (search, command menu), PLAN-032 S7, PLAN-033 S7. The testing hold applies.

## Slices

### S1: Project view state in the domain · M · ✅ Done 2026-12-23
Filter, group and order definitions and evaluator for projects. Property tests. Needs: PLAN-033 S1.

### S2: Projects pages · L · ✅ Done 2026-12-23
`/projects` and `/team/:key/projects` on the replica, filter bar, display options, batched progress column. Needs: S1, PLAN-033 S7.

### S3: Custom project views · L · ✅ Done 2026-12-23
`model: project` on views, scope check and scope cleanup, view routes, leak tests. Needs: S2.

### S4: Favorites, recents and sidebar · M · ✅ Done 2026-12-23 (recents not built)
Two favorite targets with migration, Recent target, sidebar entries. Needs: S2, PLAN-032 S7.

### S5: Search, command menu, shortcuts · M · ✅ Done 2026-12-23 (no search worker in this build)
Projects in the search worker, `p ` prefix, `G P`, `O P`, new actions, registry and overlay. Needs: S2.

### S6: M3 close-out · M
Sync and leak sweep over all M3 models together, the by-hand cycle demo, SPEC-061 AC-22 by hand, raise `BUILD_MILESTONE` to `M3`, docs and changelog. Needs: every other slice of PLAN-030 to PLAN-034.

## Migration & rollback

Two nullable columns on `favorites` and widened checks on view and favorite targets.

## Test plan

| AC / E | Test |
|---|---|
| AC-1 | `projects-page.test.tsx` |
| AC-2, E-1 | `project-view-state.prop.test.ts` |
| AC-3, E-2 | `project-view-ops.test.ts` |
| AC-4, E-5 | `project-view-scope.prop.test.ts`; `project-view-leak.int.test.ts` |
| AC-5, E-3 | `favorite-planning.test.ts`; `favorite-project-leak.int.test.ts` |
| AC-6, E-4 | `project-search.test.ts` |
| AC-7 | `planning-shortcuts.test.ts` |
| AC-8 | `sidebar-cycles.test.tsx` |
| AC-9 | ⏸ by hand (S6) |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| M2 view code assumes every view is an issue view | S3 starts by making `model` a discriminant in the view types, so the compiler lists the call sites |

## As built (2026-12-23)

Built on branch `m3-build`. S6 (the close-out) is not done: its by-hand parts are still to do.

- **S1:** `packages/domain/src/project-view.ts`: filter fields, groupings, ordering, display properties, the strict `ProjectViewStateSchema` (2 KB), the lenient `readProjectViewState`, and the `projectView` pipeline. Unit and property tests (`project-view.test.ts`, `project-view.prop.test.ts`).
- **S2:** `/projects` and `/team/:key/projects` from the replica (`ProjectsList.tsx`, `project-rows.ts`), with status, lead, team and priority filters and a Display menu. **Deviation:** the progress column is computed from the replica (`progressTotals`), not from a batched `project.progress` call, so it also works offline. The controls are plain toggles and selects.
- **S3:** `model: 'project'` on `view.create` and `view.update` (the `display` field takes either state; the handler checks it against the view's model, and a view's model never changes). The scope check is the issue view's own two steps over a project filter's teams and users (`project-view-scope.ts`, reusing `scopeProblemsOf`), and a key limited to some teams has a project view's settings hidden by the same rule. Web: "Save view" on both projects pages (Only me, Everyone, or the team), `/projects/view/:id` with Update view and Delete view, `/view/:id` sends a project view there, and the Views page and favorites link to it. A saved filter that the controls can't say (made through the API) stays as saved and the controls narrow it; "Update view" then saves the display only. **Not built:** renaming a project view in the UI (use `view.update`), `view.list` filtered by model, per-user display preferences on a shared project view.
- **S4:** `favorite.add` and `.remove` take `{project}` or `{team, cycle}` (the team scopes the cycle: number, id, `current`, `next` or `previous`). Migration `0025_m3_favorite_planning.sql` adds `project_id` and `cycle_id` to `favorites` with the key check and unique indexes. A purged project and a cycle that goes when cycles turn off delete their favorites with logged deletes. The sidebar lists them, and the project and cycle pages have a star. **Not built:** a `project` target for Recent (it needs its own column and migration).
- **S5:** `G` `P`, `G` `C` and `O` `P` (in the registry, the `?` overlay and `Mod+K`); "Open project…"; a Projects section in the command menu for typed queries; the `p ` prefix; "Add to project…" and "Add to cycle…" as sub-pages that send one `issue.update`. **Deviation:** this build has no search worker or Quick results, so projects are matched by the menu's own fuzzy ranking over the replica (a private team's projects are there only for its members). "New project" is the existing "Create project…" command.
- **Also:** `BUILD_MILESTONE` is `M3`, which also turns on the M2 keys that were waiting for it. `G` `C`, `G` `P` and `O` `P` left the later-reserved list. The Cycles link shows only for a team with cycles on, and the sidebar no longer crashes outside the sync provider.
- **Pickers (later, 2026-12-23):** "Add to project…" and "Add to cycle…" are now bound pickers like status and assignee (`project` and `cycle` in `PICKER_KINDS`; `planning-choices.ts` reads the choices), opened by `Shift+P` and `Shift+C` as well as `Mod+K`. They replace the page-item commands of S5 (`planning/property-commands.ts` is gone). A cycle is offered only for the issue's own team. The milestone step after a project is not built.
- **Issue keys (later, 2026-12-24):** `Mod+Shift+P` (set parent), `M` `B` / `M` `R` / `M` `D` (blocking, related, duplicate of), `Mod+Shift+M` (move to team) and `Mod+Shift+O` (add sub-issue) are built as command-menu pages (`planning/link-commands.ts`) and a request the issue page takes (`planning-request.ts`); "Mark as blocked by…" is in the menu with no key. They act on one issue; **bulk set parent and the selection forms are not built**. The parent page lists live issues of the child's team or a public team, minus the issue and its descendants (SPEC-030 §5.2), newest first, up to 1,000.
- **Grouping by project and cycle (later, 2026-12-24):** `project` and `cycle` join the view state's groupings (`VIEW_PLAIN_GROUPINGS`, `GROUPING_KEY_NAMES`), the Display menu and the command menu's "Group by…" / "Sub-group by…". `issue-groups.ts` has a dimension for each (optional `projects` and `cycles` lookups, so existing callers are untouched); `drop-patch.ts` sets `project` / `cycle` on a drop (own team, upcoming or active cycles only). The scope check gained `project(id)` and `cycle(id)` lookups, implemented in the server loader (`scope-lookups.ts`: `syncGroups`, the key's team limit, deleted projects absent), the test world and the web resolver, so a saved hidden column can't name a private team's project or cycle (`NOT_FOUND`, same text as a missing id). The "doesn't exist" message now lists project and cycle. Orders and names are plan choices, recorded in SPEC-020 §3.10. **Grouping by parent (later, 2026-12-25):** `parent` joins the groupings (see SPEC-020 §3.10 for the plan choices): `issue-groups.ts` has a `parentDimension` (optional `parents` lookup, `DisplayIssue.parentId`), `view-groups.ts` reads the live issues with a live sub-issue (`parentLookups`), a hidden `parent` column is scope-checked through the `issue` lookup, and a drop on a Parent column is refused. **Not built:** the sub-issue count property. **Not verified live:** no browser check this time (the dev database had to be rebuilt).
- **Tests:** `project-view-leak.int.test.ts` and `favorite-planning-leak.int.test.ts` (private teams), plus unit tests named in each slice's commit. **Not run:** `pnpm check`, e2e, and the by-hand cycle demo (AC-9).
- **Scope check for project, cycle and milestone filter values (later, 2026-12-24):** `viewScopeReferences` now collects a reference from the `project`, `cycle` and `milestone` conditions of an issue view's filter (`FILTER_REF_KIND`), so a shared view can't name a private team's row (`NOT_FOUND` for the actor who can't see it, `INVALID_INPUT` in a workspace or other team's view, same rules as a status). `ViewScopeLookups` gained `milestone(id)` (a milestone resolves through the lead team of its project; the server loader joins `project_milestones` to `projects`, needs both rows' `syncGroups`, skips deleted projects and applies the key's team limit; at most eight statements). `hidden-settings.ts` no longer hides a view from a narrowed key just for naming one of these. Verified by unit tests only (domain scan vs indexed lookups, server loader SQL, hidden-settings); no Postgres leak test was run. **`parent` (later, 2026-12-25):** the `parent` filter value is checked too: `IdKind` `issue`, `ViewScopeLookups.issue(id)` (the server loader selects `issues` by id with the actor's sync groups and the key's team limit, deleted and archived issues still count; now at most nine statements; the test world has `ISSUES`), `UNSCOPED_REFS` is empty, and the message says "…milestone or issue…". Unit tests as above; the existing view leak integration tests still fail the same 8 tests as before (3 in `view-narrowed-key-leak`, 5 in `view-scope-leak`), none of which uses a parent filter, and no new leak test was written (hold).
- **Filter menu: Project, Cycle, Milestone (later, 2026-12-24):** the three are properties of the filter menu (listed only when there is something to pick; quick filters for projects and cycles), with chips, names and "Unknown …" for a missing row. `chips.ts` gained the three value fields (`No project`, `No cycle`, `No milestone` are `exists`). **Cycle words:** `current`, `next` and `previous` are stored in the chip and filter and follow each team's cycles; `cycle-filter.ts` (`expandCycleWords`) turns them into ids before the filter is resolved, on the client in `applyFilterPasses` (cycles read from the replica, `cycleWordFacts`) and on the server in `executor/cycle-words.ts` (the cycles the actor sees and a key's team list, applied to `filter` and `scope` of every list, count and groupBy of a model with a `cycle` field). `view.create` / `view.update` check a filter's shape with the words as no-row ids, and the scope check skips them (they name no row). **Not built:** the milestone step needing a project first (Linear asks for one), sub-issue and other relation filters. (Parent issue and Blocked are built, see the next bullet.) **Not verified:** no browser check and no Postgres run of `issue.list` with a cycle word (the SQL statement and expansion are unit-tested with scripted rows); the existing `list.int.test.ts` and `issue-filter-conformance.int.test.ts` pass on Postgres (19 tests) with these changes, but neither uses a cycle word.
- **Filter menu: Parent issue and Blocked (later, 2026-12-25):** `parent` and `blocked` are value-chip fields (`chips.ts`). Parent issue has one choice, "No parent issue" (`exists`), and "is not" gives "has a parent". Blocked is a bool: the chip "Blocked is Yes" is `blocked eq true` and "is not Yes" is `eq false` (`chips.ts` `isFlagField`; a `neq` or `exists` on `blocked` stays an advanced chip). Both are listed only where the caller supplies planning data (`offersPlanning`), so a page without it keeps the M2 list. **The board now filters through the same rows as the list** (`issueFilterRow`, with `planningFilterFacts`): before, a board ignored `blocked`, and read a deleted project or parent as set. **Not built:** picking a particular parent in the menu, sub-issue filters. **Not verified:** no browser check; no Postgres run of `issue.list` with `blocked` from the menu (the existing conformance test covers the SQL of the field).
- **Display properties: Project, Cycle, Milestone (later, 2026-12-25):** `project`, `cycle` and `milestone` join `VIEW_PROPERTIES` (after Due date), **off by default** (`DEFAULT_OFF` in `view-state.ts`; a saved state that names them reads as before, unknown names are still dropped). A row (`IssueRow`) has three more columns (tokens `row-project-width`, `row-cycle-width`, `row-milestone-width`), empty for an issue with no value; the Project and Cycle names open their pickers, the Milestone name is text. A card (`BoardCard`) has a chip for each, sized like a label (`board-card-height.ts`: chip kinds `project`, `cycle`, `milestone`, never collapsed into "+n"). Names come from `ListLookups.planning` (`readListLookups` reads Project, Cycle and ProjectMilestone from the replica; a deleted project and the milestone of an issue with no readable project show nothing). The Display menu and the command menu list the three. **Not built:** the sub-issue count property. **Not verified:** no browser check, no story or visual snapshot for the new columns.

## As built (2026-12-30): projects list in Linear's layout (S2, S3)

- **Built:** a table (name with icon, priority, lead, teams, target date, issues, status and percent), `J`/`K`/`Enter`, `F` and `Shift+V`; "New project" dialog (also from `Mod+K`); Filter and Display icon buttons, filters as chips; "Save view" only when something changed; "Rename view" and "Delete view" in a view's menu.
- **Deviation:** the Teams display property is a column, on by default as before. There is no Health column.
