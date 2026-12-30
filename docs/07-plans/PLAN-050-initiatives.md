# PLAN-050: Initiatives

Implements: [SPEC-050](../06-specs/SPEC-050-initiatives.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M5**

Prerequisites on main: PLAN-033, PLAN-034 and the rebuilt project page and list (`apps/web/src/features/planning/projects/`).

## Order across M5

`050 S1` → `051 S1` → everything else. Both S1 slices add a migration and change the schema hash, so they merge one at a time, each with the next free migration number. `052 S1` and `053 S1` need neither and can start at once.

## Slices

### S1: Storage, models and refs · M
Migration (tables, `favorites.initiative_id` with its checks and unique index), `Initiative` and `InitiativeProject` models with group builders, derived id, field schemas, status timestamps, `InitiativeRef` resolver. A shared helper that rewrites, and one that purges, every row with the project's groups; `project.addTeam` and `project.expire` call them. Later models (SPEC-051, and PLAN-043's project documents and links, which change the same two handlers) add one line there. Whichever of PLAN-043 and this slice merges second uses the other's shape. Needs: nothing.
**Owns:** `packages/domain/src/initiative.ts`, `packages/domain/src/model/initiative-models.ts`, `apps/server/src/db/schema/initiatives.ts`, `apps/server/src/handlers/projects/project-rows.ts` (new).
**Hot spots:** `sync/models.ts`, `refs.ts`, `executor/refs/sources.ts`, `model/favorite.ts` and `db/schema/favorites.ts` (PLAN-043 adds `document` there), `handlers/projects/index.ts`.

### S2: Operations · L
Every operation of §6 with optimistic halves, inverses, events and registry entries; the purge step. Needs: S1. `health` in `initiative.get` is null until 051 S1.
**Owns:** `packages/operations/src/ops/initiative.ts`, `apps/server/src/handlers/initiatives/`, `apps/server/src/jobs/initiative-expiry.ts`.
**Hot spots:** `ops/index.ts`, `handlers/index.ts`, `key-permissions.test.ts`, `jobs/index.ts`, registry snapshot.

### S3: Initiatives list and navigation · M
`/initiatives`, tabs, table, create dialog, sidebar entry, `G` `N`, `O` `N`, command source. Needs: S2, 051 S1 (health dots).
**Owns:** `apps/web/src/features/initiatives/list/`, `command-menu/sources/initiatives.ts`.
**Hot spots:** `app/router.tsx`, `shell/Sidebar.tsx`, shortcut registry.

### S4: Initiative page · L
Overview and Projects tabs, property pills, description editor (on PLAN-045 S4's save controller if it is on main), projects table with `initiative.progress`, project picker, delete and undo. Leaves a slot for the latest update (051 S6). Needs: S2, 051 S1.
**Owns:** `apps/web/src/features/initiatives/page/`.
**Hot spots:** `app/router.tsx`.

### S5: Initiatives on projects, and favorites · S
The project side panel property, "Add to initiative…" in the project menus, the `initiative` favorite. Needs: S2.
**Owns:** `apps/web/src/features/initiatives/InitiativesPicker.tsx`.
**Hot spots:** `planning/projects/ProjectSidebar.tsx`, `features/favorites/`.

### S6: Leak tests and sim · M
permissions §5 item for initiatives; both models in the sync simulation's generators. Needs: S2.
**Owns:** `apps/server/test/initiative-leak.int.test.ts`, `tests/sync-sim` generators for initiatives.

S3, S4, S5 and S6 run in parallel.

## Migration & rollback

Two new tables and one nullable favorites column. Clients reload once. Rolling back the app leaves unused tables.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-2, AC-7, E-1, E-3, E-4 | `apps/server/test/initiative-ops.test.ts` |
| AC-3 | `apps/web/test/initiatives-list.test.tsx` |
| AC-4 | `apps/web/test/initiative-page.test.tsx` |
| AC-5 | `apps/server/test/initiative-progress.test.ts` |
| AC-6, AC-8, AC-12, E-5, E-6 | `apps/server/test/initiative-leak.int.test.ts` |
| AC-9, E-2 | `apps/server/test/initiative-lifecycle.test.ts` |
| AC-10, E-8 | `apps/server/test/initiative-description.test.ts` |
| AC-11 | `apps/web/test/initiative-commands.test.ts`, `packages/operations/src/ops/initiative.test.ts` |
| E-7 | M7 obligation; no test in M5 |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A link row is written in `workspace` for a private project | The group builder reads the project; AC-6 compares whole answers with and without the link |
| A future handler touches the Initiative row on link changes | AC-7 asserts the `sync_log` rows of a link change |
