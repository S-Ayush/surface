# PLAN-034: Projects list, project views and planning navigation

Implements: [SPEC-034](../06-specs/SPEC-034-project-views-planning-navigation.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 22 ideal days

Prerequisites on main: PLAN-021 (custom views, favorites), PLAN-023 (search, command menu), PLAN-032 S7, PLAN-033 S7. The testing hold applies.

## Slices

### S1: Project view state in the domain · M
Filter, group and order definitions and evaluator for projects. Property tests. Needs: PLAN-033 S1.

### S2: Projects pages · L
`/projects` and `/team/:key/projects` on the replica, filter bar, display options, batched progress column. Needs: S1, PLAN-033 S7.

### S3: Custom project views · L
`model: project` on views, scope check and scope cleanup, view routes, leak tests. Needs: S2.

### S4: Favorites, recents and sidebar · M
Two favorite targets with migration, Recent target, sidebar entries. Needs: S2, PLAN-032 S7.

### S5: Search, command menu, shortcuts · M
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

## As built (2026-12-16)

Not started as of 2026-12-16 (branch `m3-build`), apart from the sidebar links to Projects and a team's Cycles. Project views, project and cycle favorites, and the planning shortcuts remain.
