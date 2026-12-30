# PLAN-052: Timeline

Implements: [SPEC-052](../06-specs/SPEC-052-timeline.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M5**

Prerequisites on main: the rebuilt projects list and its display options (`apps/web/src/features/planning/projects/`). No migration, so no storage slice.

## Slices

### S1: Project view state · M
Everything in SPEC-052 §4 except the geometry: layout, zoom, health and initiative as filter, group and property, the scope check, `inverse` on `project.update` dates. Rows get `health: null`, `healthAt: null` and `initiativeIds: []` until S4. This slice is the **only M5 owner** of `project-view.ts`. Needs: nothing.
**Owns:** `packages/domain/src/project-view.ts`, `project-view-scope.ts` and their tests.
**Hot spots:** `ops/project.ts` (one `inverse`), `handlers/views/scope-lookups.ts`.

### S2: Timeline geometry · S
The pure `timeline-scale` module: scale, ticks, bars, clipping, drag and key results. Property tests. Needs: nothing.
**Owns:** `apps/web/src/features/timeline/scale.ts`.

### S3: Timeline layout · L
The frame, bars, milestones, today, groups, virtualized rows, zoom and Today, Display options switch, empty states, narrow fallback, accessible labels. Read only. Needs: S1, S2.
**Owns:** `apps/web/src/features/timeline/` (view files).
**Hot spots:** `planning/ProjectsList.tsx`, `planning/projects/ProjectsDisplay.tsx`.

### S4: Health and initiatives in project rows · S
Fill `health`, `healthAt` and `initiativeIds` from the replica, the Health column and filter menus, "Unknown initiative". Needs: S1, 050 S1, 051 S1.
**Owns:** `planning/project-rows.ts`, `planning/projects/ProjectsTable.tsx`, `planning/projects/ProjectsFilter.tsx` for M5.

### S5: Dragging and keys · M
Move, resize, add dates, cancel, keyboard moves, announcements, commands, undo. Needs: S3.
**Owns:** `apps/web/src/features/timeline/interaction/`.
**Hot spots:** shortcut registry.

### S6: Initiative timelines · M
The initiatives timeline, and the Timeline layout on an initiative's Projects tab. Needs: S5, 050 S3, 050 S4.
**Owns:** `apps/web/src/features/initiatives/timeline/`.

S1 and S2 run in parallel, then S3 and S4, then S5, then S6.

## Migration & rollback

None. After a rollback, saved timeline views open as lists.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-5 | `apps/web/test/timeline-view.test.tsx` |
| AC-2, E-1, E-5, E-6 | `apps/web/src/features/timeline/scale.prop.test.ts` |
| AC-3, AC-4, E-2 to E-4, E-7, E-9 | `apps/web/test/timeline-drag.test.tsx` (fake timers) |
| AC-6, AC-10, E-8 | `packages/domain/src/project-view.prop.test.ts`, `project-view-scope.test.ts` |
| AC-7, AC-8 | `apps/web/test/initiatives-timeline.test.tsx`, `apps/web/test/timeline-visibility.test.tsx`; the server side is in `initiative-leak.int.test.ts` |
| AC-9 | `apps/web/test/timeline-a11y.test.tsx` |
| §10 | ⏸ e2e perf; checked by hand |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Sticky header, sticky column and virtual rows drift apart | One scroll container; both use `position: sticky` |
| M4 or another plan edits `project-view.ts` at the same time | S1 is small, starts first and merges first |
| `Alt+←` is the browser's Back on Windows and Linux | The binding calls `preventDefault`, as the board's `Alt+←` does already |
