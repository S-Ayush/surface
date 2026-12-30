# PLAN-051: Project updates and health

Implements: [SPEC-051](../06-specs/SPEC-051-project-updates.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M5**

Prerequisites on main: PLAN-050 S1 (the `initiatives` table and the shared project-rows helper), and the rebuilt project page. Only S8 waits for PLAN-040.

## Slices

### S1: Storage, model and domain rules · M
Migration with all five tables. `ProjectUpdate` model and group builder, both new refs, the update rows in 050 S1's rewrite and purge helpers (with the clearing of §5). Pure functions: snapshot, `updateChanges`, `latestHealth`, `dueReminder`, schedule schema. `HealthDot`. Needs: 050 S1.
**Owns:** `packages/domain/src/project-update.ts`, `packages/domain/src/update-reminder.ts`, `packages/domain/src/model/project-update-models.ts`, `apps/server/src/db/schema/project-updates.ts`, `packages/ui/src/components/HealthDot/`.
**Hot spots:** `sync/models.ts`, `refs.ts`, `executor/refs/sources.ts`, `handlers/projects/project-rows.ts`, `packages/ui/src/index.ts`.

### S2: Post, edit, delete, read · L
`list`, `get`, `create`, `update`, `delete` for a project **and** an initiative, the audience progress query, `latestUpdate` in `project.get`, `health` in `initiative.get`, events. Needs: S1, 050 S2 (only for `initiative.get`).
**Owns:** `packages/operations/src/ops/project-update.ts`, `apps/server/src/handlers/project-updates/{core,read,write}.ts`.
**Hot spots:** `ops/index.ts`, `handlers/index.ts`, `key-permissions.test.ts`, registry snapshot.

### S3: Comments and reactions, server · M
`setReaction`, `addComment`, `updateComment`, `deleteComment`, events. Needs: S1. Can run beside S2: S2 creates the shared `core.ts` in its first commit, and S3 rebases on it.
**Owns:** `packages/operations/src/ops/project-update-activity.ts`, `apps/server/src/handlers/project-updates/activity.ts`.
**Hot spots:** as S2.

### S4: Reminders · M
`workspace.update` field, `projectUpdate.remind`, the hourly job, Settings → Project updates. Needs: S1.
**Owns:** `apps/server/src/handlers/project-updates/remind.ts`, `apps/server/src/jobs/project-update-reminders.ts`, `apps/web/src/features/updates/settings/`.
**Hot spots:** `ops/workspace.ts`, `jobs/index.ts`, `app/settings.ts`, `app/router.tsx`.

### S5: Updates on the project page · L
Reading hook keyed by `activityVersion`, composer, card with summary line, Updates tab, comments and reactions, commands, the make-public dialog text. Needs: S2, S3.
**Owns:** `apps/web/src/features/updates/` (without `settings/`).
**Hot spots:** `planning/projects/ProjectMain.tsx`, `app/router.tsx`.

### S6: Updates on initiatives · S
The same components on the initiative page, and health on the list. Needs: S5, 050 S3, 050 S4. Could be cut: FR-UPD-05 is a Could.
**Owns:** `apps/web/src/features/initiatives/updates/`.

### S7: Leak tests and sim · M
permissions §5 item for updates; `ProjectUpdate` in the simulation's generators. Needs: S2, S3.
**Owns:** `apps/server/test/project-update-leak.int.test.ts`, `tests/sync-sim` generators for updates.

### S8: Inbox delivery · S
The three notification types and the `projectUpdates` category of SPEC-051 §6.1, their rows and email lines, and their leak test. Needs: S2, S3, S4, and PLAN-040's fan-out, inbox and settings.
**Hot spots:** PLAN-040's recipient table, settings schema and inbox row.

After S1: S2, S3 and S4 in parallel, then S5 and S7 in parallel, then S6. S8 when PLAN-040 is on main.

## Migration & rollback

Five new tables. `workspace.updateReminder` needs no migration: the column exists and is null everywhere. The schema hash changes, so clients reload once.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-3, E-1, E-3 | `apps/server/test/project-update-ops.test.ts` |
| AC-2, E-2 | `packages/domain/src/project-update.test.ts`, `apps/web/test/project-updates.test.tsx` |
| AC-4, E-4, E-9 | `packages/domain/src/project-update.prop.test.ts` |
| AC-5, AC-6, AC-7 | `apps/server/test/project-update-leak.int.test.ts` |
| AC-8 | `apps/server/test/project-update-activity.test.ts`, `apps/web/test/project-updates.test.tsx` |
| AC-9, E-5 to E-8 | `packages/domain/src/update-reminder.prop.test.ts` |
| AC-10, AC-11 | `apps/server/test/project-update-reminders.test.ts` (fake clock); two real workers ⏸ |
| AC-12 | `apps/web/test/initiative-updates.test.tsx`, `apps/server/test/project-update-ops.test.ts` |
| AC-13 | `apps/server/test/project-update-notify.test.ts`, `project-update-leak.int.test.ts` |
| AC-14 | `apps/server/test/project-update-ops.test.ts` (canary text in events and errors) |
| E-10 | M7 obligation; no test in M5 |
| E-11 | `apps/server/test/project-update-lifecycle.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| The snapshot reuses `project.progress`, which counts the actor's view | A separate query that takes no actor; AC-5 posts as a private-team member |
| SPEC-040 is a Draft and may change its rows | Only S8 depends on them; the events of SPEC-051 §6 are the contract |
| Many reactions make many deltas | One small metadata row each; the text is read only by open cards |
