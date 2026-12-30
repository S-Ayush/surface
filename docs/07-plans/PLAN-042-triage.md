# PLAN-042: Triage

Implements: [SPEC-042](../06-specs/SPEC-042-triage.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M4**

Prerequisites on main: the M3 issue operations; `SplitView` (PLAN-040 S5) and `SnoozeMenu` (PLAN-040 S6) for S5; the fan-out (PLAN-040 S3) for AC-7. The testing hold applies.

## Slices

```
S1 ─┬─ S2 ─ S3 ─┬─ S5 ─┐
    │           ├─ S6 ─┼─ S7
    └─ S4 ──────┴──────┘
```

### S1: Fields and rules · S · **migration: triage**
`issues.triaged_at` and `issues.snoozed_until`, on the Issue model too. Pure rules: `triageSideEffects`, `triageEntry` (which status a create or move gets), `canTriage`, `triageOutcome`, `showsTriage`, and `issueStatusProblem` taking whether triage is on. Snooze choices come from `packages/domain/src/snooze.ts`: PLAN-040 S1 creates it; if this slice merges first, it does. Needs: nothing.
Owns: `packages/domain/src/triage.ts` (new), `issue.ts` (`issueStatusProblem` only), `model/issue-models.ts`, `apps/server/src/db/schema/issues.ts`, the migration.

**✅ Done 2026-12-30.** As built: the rules are in `packages/domain/src/triage.ts`; messages in `triage-messages.ts`. `triaged_at` and `snoozed_until` (`timestamptz(3)`, nullable) are migration `0032_triage`. The two fields are omitted from rows while null ([ADR-0050](../04-architecture/adr/0050-fields-omitted-when-null.md)), so SPEC-011 AC-14 holds as written.

### S2: Every write path · L
Creating, editing, bulk editing, moving, marking as duplicate, automations and auto-close follow SPEC-042 §4.2 and §4.3: status choice, membership check, `triagedAt`, `snoozedUntil`, `cycleId`, event data, `issue.triaged`. A new comment ends a snooze. Client `optimistic` parts match. Needs: S1.
Owns: `handlers/issues/{core,create,update,bulk-create,bulk-update,planning,move-team,automate,auto-core}.ts`, `handlers/relations/index.ts`, `handlers/comments/core.ts` (the snooze line), `packages/operations/src/ops/issue.ts`, `issue-bulk.ts`.
Note: a table test lists every place that writes `Issue.statusId` and fails when a new one skips `triageSideEffects`.

**✅ Done 2026-12-30.** As built: `test/status-writers.test.ts` lists every file that writes `Issue.statusId`. Triage checks share the team row `FOR SHARE`. An issue already linked as a duplicate and back in Triage is re-marked without a second relation. Not run: everything that needs Postgres.

### S3: Triage operations and the team setting · M
`triage.list`, `accept`, `decline`, `snooze`, with inverses, and the inverse of a duplicate made from Triage (delete the relation, set Triage back). `team.updateTriage` with the cascade of §4.5. Needs: S2.
Owns: `packages/operations/src/ops/triage.ts`, `apps/server/src/handlers/triage/*`, `handlers/teams/update-triage.ts` (new), `packages/operations/src/ops/team.ts` (one operation).

**✅ Done 2026-12-30.** As built: `triage.list` spreads `listInput` (registry rule 6) and refuses `filter`, `orderBy` and `includeArchived`. `triage.accept` and `decline` are undoable; `snooze` isn't. Repeated triage notifications are dropped in `addEntry` (SPEC-040 §4). The S5 UI isn't built. Not run: the 1,000-issue budget.

**Review fixes, 2026-12-30.** Bulk update reads team rows after the lock. A repeated triage notification is dropped only within 10 minutes of the first; an issue that came back later notifies again (SPEC-040 §4.3). The client refuses a cycle on a Triage issue. Undoing a re-marked duplicate returns it to Triage with history; a duplicate moved to a triage team stays Duplicate. A `parent` filter shows Triage sub-issues. Snooze answers `CONFLICT` if the issue changed team; decline takes its locks before the comment; `team.updateTriage` locks the queued issues before it writes the team row. `triage-leak.int.test.ts`, and the SQL of hiding, queue, cascade and locks, passed on a throwaway database.

### S4: Hidden from normal views · M
`showsTriage` in the client lists, boards, group counts, label, project and profile lists and progress, and in SQL for `issue.list`, `issue.count` and `issue.groupBy`, with `includeTriage`. Client and server compared by a property test. Needs: S1.
Owns: `handlers/issues/{list,list-model}.ts`, `handlers/projects/core.ts` (progress only), `apps/web/src/features/issues/{list-model,view-groups,useIssueRows}.ts`, `features/views/useBoardRows.ts`, `features/directory/member-issues.ts`, and the list inputs in `packages/operations/src/ops/issue.ts`.

**✅ Done 2026-12-30.** As built: the server picks `issueListHidingTriageModel` in `handlers/issues/list.ts`; the client filters in `selectIssues`; progress skips Triage in `progressTotals`. The archive page, its count and the workflow page's counts pass `includeTriage`. Profile tabs hide Triage, My issues → Created shows it. The sidebar count is S5. Not run: the SQL tests that need Postgres.

### S5: Triage page and action bar · L
`/team/:key/triage`, `TriageBar` (page and issue page), decline dialog, selection actions, snooze, `G` `T`, commands, context menu, the sidebar item with its count. Needs: S3, S4, PLAN-040 S5 and S6 (`SnoozeMenu` only).
Owns: `apps/web/src/features/triage/*` (new), its route, the Triage lines in `features/teams/TeamRow.tsx`, the `triage` bindings.

### S6: Settings, composer, pickers · M
Team settings → Triage with the responsible members, the Triage group on the workflow page, Triage in status pickers, the fixed status in a non-member's composer. Needs: S3.
Owns: `apps/web/src/features/teams/TeamTriageScreen.tsx` (new), its route and settings section, `features/statuses/model.ts`, `features/issues/picker-options.ts`, the status and cycle pills in `composer-model.ts` and `Composer.tsx`.

### S7: Leak and property sweep, close-out · S
`triage-leak.int.test.ts`, triage in the sync simulation's generators, journey J5 by hand, the docs edits of SPEC-042 §12, "As built" notes. Needs: all, PLAN-040 S3.

## Shared-file hot spots

| File | Slices | Rule |
|---|---|---|
| `packages/operations/src/ops/issue.ts` | S2, S4 | S2: create and update. S4: the list inputs |
| `handlers/issues/core.ts`, `comments/core.ts` | S2, PLAN-041 S2, PLAN-043 S2 | S2 merges first if possible: it changes the most |
| `handlers/relations/index.ts` | S2, PLAN-040 S2 | PLAN-040 S2 adds `changes.statusId`; S2 adds triage data to the same emit |
| `features/issues/list-model.ts` | S4, PLAN-040 S7 | Second to merge rebases |
| `Composer.tsx`, `composer-model.ts` | S6, PLAN-044 S4 | S6 touches two pills only |
| `IssuePage.tsx` | S5, PLAN-040 S5 and S7, PLAN-045 S6 | One line |
| Migrations, operation index and snapshot, `router.tsx`, `TeamRow.tsx`, `registry.ts` | S1, S3, S5, S6, all M4 plans | As in PLAN-040 |

## Migration & rollback

Two nullable columns on `issues`. The schema hash changes, so clients reload once. Triage is off for every team until someone turns it on, so nothing changes at release. Before rolling back, turn triage off in every team, so that no issue stays in a status the old code doesn't offer.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, E-3, E-4 | `triage-entry.test.ts` (domain), `triage-create.test.ts` (server, every path) |
| AC-2, E-1, E-6 | `triage-ops.test.ts`, `triage-page.test.tsx` |
| AC-3 | `triage-permission.test.ts` (each operation × member, non-member, Admin, key) |
| AC-4, E-10 | `shows-triage.prop.test.ts` |
| AC-5, E-5 | `triage-snooze.test.ts` (fake clock) |
| AC-6 | `triage-side-effects.prop.test.ts`, `status-writers.test.ts` |
| AC-7, E-9 | `notification-recipients.test.ts` (PLAN-040 S3), `triage-events.test.ts` |
| AC-8, E-7 | `team-triage-setting.test.ts`; the race E-2 in ⏸ `triage-races.int.test.ts` |
| AC-9 | `triage-leak.int.test.ts` |
| AC-10 | `triage-undo.test.ts` |
| AC-11 | `team-triage-screen.test.tsx` |
| E-8 | `lifecycle-core.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A path changes a status without the triage rules | The status writers test of S2 |
| Triage issues vanish because a list hides them and nobody opens the page | Created and Subscribed still show them; the sidebar shows the count |
