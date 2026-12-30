# PLAN-033: Projects and milestones

Implements: [SPEC-033](../06-specs/SPEC-033-projects-milestones.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 35 ideal days

Prerequisites on main: PLAN-020, PLAN-021, PLAN-022. S8's graph reuses PLAN-032 S8; everything else is independent of cycles. The testing hold applies.

## Slices

### S1: Domain rules and models · M · ✅ Done 2026-12-16
Field schemas, visibility kind function, transition rules, progress maths. Property tests. Needs: nothing.

> **As built (2026-12-16).** `project.ts` and `model/project-models.ts`; tables and group builders for all five models exist (migration `0021_m3_planning`, see PLAN-030 S1). Notes for later slices:
> - Member, milestone and content rows take their groups from the project's lead team. After `leadTeamId` changes (make public, lead team removed), write each of them again with `repo.update`; `updateWhere` keeps stored groups.
> - `Project.teamColumn` is the lead team, and member, milestone and content rows have none: `project.*` reads must apply SPEC-033 §5.4 for team-restricted keys themselves.
> - `ProjectContent` is registered with parent `Project`. `/sync/content` and client hydration still serve Issue parents only (S4). Purge of its rows must be logged: ADR-0022 covers issue content only.
> - Ids of ProjectTeam and ProjectMember rows: `projectTeamId`, `projectMemberId`.

### S2: Project storage and operations · L
Migration, Project / ProjectTeam / ProjectMember sync models with group builders, create, update, teams, members, `ProjectRef`. Leak tests for both kinds. Needs: S1.

### S3: Project and milestone on issues · L
Milestone model and operations, `issues.project_id` and `project_milestone_id`, issue operation fields with inverses, INV-12, INV-17, lock order, history. Needs: S2.

> **As built (2026-12-30).** `issue.bulkUpdate` takes `project` and `milestone` (SPEC-033 §6) with `issue.update`’s rules through `planIssueWrite`/`applyIssuePlan`: a refused element is skipped, parents are re-checked just before each write (no loop inside one call, each sub-issue its own place), a project’s team is added once and only when an element is applied, and a status change also refreshes `sourceOpen` and queues the automations (bulk did neither before). The prediction now moves a Backlog issue put in a cycle to the first unstarted status, so undo restores it. Unit tests pass; `bulk-planning.int.test.ts` not run. No web UI.
>
> After review the same day: bulk no longer calls `planIssueWrite`. `bulk-planning.ts` applies the same rules (the pure checks in `planning.ts`) to rows read once per call under the same locks, projects locked in ascending id; a parent is checked before the order keys are laid out.

### S4: Overview content · M
`ProjectContent`, `/sync/content` project parents, `project.updateOverview`, client hydration. Needs: S2.

### S5: Delete, restore, purge, archive · M
Soft delete rules in reads and filters, purge step, auto-archive of closed projects. Needs: S3, S4.

### S6: Filters, grouping, pickers · M
Filter fields (client and SQL), project grouping, `Shift+P` picker with milestone step, composer and bulk bar. Needs: S3.

### S7: Project page · L
Route, header, properties panel, overview editor, Issues tab on the M2 view components, teams and members pickers, make-public dialog. Needs: S4, S6.

### S8: Milestones UI, progress and graph · L
`project.progress`, milestone list with drag order and progress, progress bar, graph. Needs: S5, S7, PLAN-032 S8.

### S9: Leak and sim sweep · M
Full permissions §5 checklist, projects and milestones in the sim generators. Needs: S5.

## Migration & rollback

New tables and two nullable columns on `issues`. The schema hash changes, so clients reload once.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, E-3, E-4 | `project-ops.test.ts` |
| AC-2 | `issue-project.test.ts` |
| AC-3, E-8 | `project-teams.test.ts` |
| AC-4 | `project-visibility.prop.test.ts` |
| AC-5 | `project-make-public.test.ts` |
| AC-6 | `project-leak.int.test.ts` |
| AC-7, E-2 | `milestone-ops.test.ts`; race in ⏸ `milestone-races.int.test.ts` |
| AC-8 | `project-progress.test.ts` |
| AC-9, E-6 | `project-overview.test.ts`; `project-content-leak.int.test.ts` |
| AC-10, E-1, E-7 | `project-lifecycle.test.ts` |
| AC-11 | `issue-project-undo.test.ts` |
| AC-12 | `project-filter.prop.test.ts` |
| E-5 | Obligation recorded for the M7 plan; no test in M3 |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A group builder reads team privacy after the issue lock | Project and team rows are locked before the issue row; asserted in S3's lock-order test |
| Project history leaks a private project's name | History stores ids only; AC-6 asserts on seeded canary names |

## As built (2026-12-16)

Built on branch `m3-build`, 2026-12-16.

- **Done:** storage, project and milestone operations, project list, project page with milestones and progress, project and milestone on the issue page, private-project leak tests.
- **Also done:** the overview on the project page (Markdown, online only), the project purge step and auto-archive in `trash-purge`, `project` and `milestone` filters by id (not in the filter menu).
- **Not built:** `/sync/content` for a project parent, teams and members editing in the UI, undo inverses.
- **Deviations:** `MilestoneRef` takes an id only. Project pages use plain form controls, not Linear-style pickers.

## As built (2026-12-30): project page in Linear's layout (S7, S8)

- **Built:** `/project/:id` (Overview) and `/project/:id/issues` (Issues) as pill tabs; icon and colour picker, inline name and summary, property pills, the description in the issue editor (saved on blur and on leaving; a stale save keeps the text and offers a reload), milestones (add, rename, describe, date, reorder by drag, row menu or `Alt+↑`/`Alt+↓`, delete, progress), a column with Properties, Milestones and Progress cards that can be hidden (remembered per browser), members and teams with the make-public confirmation, delete in the "…" menu with Restore in the toast and on the deleted project's address (30 days).
- **Issues tab:** the team lists' filter bar and display options. The display is not saved and there is no board layout here.
- **Not built:** Recently deleted does not list projects; the description has no attachments and does not update live while open (AC-9's live part).
- **`packages/ui`:** `ViewIconPicker` gained `customColor` (a project's colour is a palette hue).
- **Run:** unit tests of the files touched; web and ui typecheck, ESLint, Stylelint, dependency-cruiser; a manual pass in Chrome, dark and light. **Not run:** `pnpm check`, integration and e2e tests.

## As built (2026-12-30): issue page and composer (S6)

Built: project and milestone as sidebar pills, the milestone step after picking a project (pill, `Shift+P` and composer), and project, milestone and cycle pills in the composer. Composer drafts keep the three (optional fields in the draft's JSON, no migration). Not run: browser tests.
