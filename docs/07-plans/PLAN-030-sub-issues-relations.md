# PLAN-030: Sub-issues and relations

Implements: [SPEC-030](../06-specs/SPEC-030-sub-issues-relations.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 27 ideal days

Prerequisites on main: M2 bulk operations and undo (PLAN-022), display options (PLAN-020), filter bar (PLAN-021). The testing hold ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)) applies; leak tests and the sync property suite are written as usual.

## Slices

### S1: Domain rules · S · ✅ Done 2026-12-16
`packages/domain`: parent-cycle and depth check, relation normalisation, `isBlocked`, pasted-line parser. Unit and property tests. Needs: nothing.

> **As built (2026-12-16).** `parent-tree.ts`, `issue-relation.ts`, `pasted-lines.ts`. Depth is the number of ancestors (a top-level issue is 0, the maximum is 10).
>
> The M3 foundation landed with it: **all** M3 storage is migration `0021_m3_planning` (PLAN-031 S2, PLAN-032 S2 and PLAN-033 S2–S4 add no migration; PLAN-034's favorites columns are not in it, its `custom_views.model` check is), and every M3 sync model is defined and registered. Notes for later slices:
> - Purge already deletes an issue's relations on both sides (`RELATION_PURGE_STEPS`). `parent_id` and `deleted_with_id` are `ON DELETE SET NULL`: S4 must clear them with logged updates before a purge, or clients keep the old values.
> - S5: a public team's relation rows are in `team:<id>`, not `workspace`, so **partial bootstrap must stream them** when a client subscribes to a team (server `bootstrap.ts` and sync-client `partial.ts`, `subscriptions.ts`, `partial-plan.ts` handle only Issue and issue children today). Not built here.
> - S5: take both team rows `FOR SHARE` before the issue rows; maintain `sourceOpen` with `repo.updateWhere`. `IssueRelation.teamColumn` is the source team, so `relation.list` checks a key's teams on both sides itself.
> - `issue.get` and `issue.list` output don't carry the new Issue fields yet; each operation slice adds its own. `activityLines` has placeholder lines for the four new history kinds.
> - The six nullable Issue fields add 120 bytes to every row: the average is 748 bytes without `groups` (805 stored), and the even-split worst-case replica is 35 MiB, at the budget. SPEC-011 AC-14's 650 bytes is now asserted on the row without the M3 fields (`issue-size.test.ts`). **Needs a decision on AC-14** (raise it, or omit null fields on the wire).

### S2: Parent on the issue, server · L
Migration (`parent_id`, `sub_issue_sort_order`, `deleted_with_id`, index on `parent_id`), `parent` on create / update / bulkUpdate with inverses, `issue-tree` lock, scope check, history. Schema hash bump. Needs: S1.

> **As built (2026-12-30).** `issue.bulkUpdate` takes `parent` (SPEC-030) with `issue.update`’s rules through `planIssueWrite`/`applyIssuePlan`: a refused element is skipped, parents are re-checked just before each write (no loop inside one call, each sub-issue its own place), a project’s team is added once and only when an element is applied, and a status change also refreshes `sourceOpen` and queues the automations (bulk did neither before). The prediction now moves a Backlog issue put in a cycle to the first unstarted status, so undo restores it. Unit tests pass; `bulk-planning.int.test.ts` not run. No web UI.
>
> After review the same day: bulk no longer calls `planIssueWrite`. `bulk-planning.ts` applies the same rules (the pure checks in `planning.ts`) to rows read once per call under the same locks, projects locked in ascending id; a parent is checked before the order keys are laid out.

### S3: Bulk create · M
`issue.bulkCreate` with consecutive numbers, shared parent, inverse. Needs: S2.

### S4: Delete and restore cascade · M
Cascade, detach of invisible descendants, `deletedWithId` restore, purge `SET NULL` with logged updates. Needs: S2.

### S5: Relations, server · L
`IssueRelation` model, group builder per SPEC-030 §5.1, `relation.*` operations, duplicate status, `sourceOpen` maintenance in every status and lifecycle path, purge step, history. Leak tests in this slice. Needs: S2.

> **As built (2026-12-30).** The partial bootstrap streams a followed team’s `IssueRelation` rows, filtered by the same sync groups as its issues, so a relation reaches only a client following the team it belongs to and never one whose groups hide it. The client keeps those rows, sweeps them on a new answer and removes them with the team (`partial.ts`, `partial-plan.ts`, `subscriptions.ts`). The bootstrap leak test against Postgres is written and not run.

### S6: Status automations · M
`issue-automations` queue, the three team settings, Automations page toggles. Needs: S2.

### S7: Filters and display option · M
`blocked` and `parent` in the filter engine (client and SQL), "Show sub-issues". Needs: S5.

### S8: Issue page UI · L
Sub-issue section, inline composer, paste flow, breadcrumb, Relations section, delete dialog copy. Needs: S3, S4, S5.

### S9: Pickers, shortcuts, indicators · M
`Mod+Shift+P`, `Mod+Shift+O`, `M B/R/D`, command menu and context menu entries, blocked icon on rows and cards. Needs: S7, S8.

### S10: Sync property and leak sweep · M
Add parents and relations to the sim generators; full permissions §5 checklist for relations. Needs: S4, S5, S6.

## Migration & rollback

Additive columns and one new table. Rolling back the image leaves them unused.

## Test plan

| AC / E | Test |
|---|---|
| AC-1 | `apps/web` `sub-issue-composer.test.tsx` |
| AC-2, E-3 | `apps/server` `issue-bulk-create.test.ts`; `apps/web` `sub-issue-paste.test.tsx` |
| AC-3, E-8 | `issue-parent.test.ts`, `issue-parent-undo.test.ts` |
| AC-4, E-1 | `parent-tree.prop.test.ts`; concurrent case in ⏸ `parent-races.int.test.ts` |
| AC-5 | `parent-leak.int.test.ts` |
| AC-6, E-9 | `relation-ops.test.ts`; offline case in the sync property suite |
| AC-7, E-6 | `relation-duplicate.test.ts` |
| AC-8 | `relation-leak.int.test.ts` |
| AC-9 | `relation-groups.test.ts` |
| AC-10, E-5 | `blocked.prop.test.ts` |
| AC-11, E-2, E-4 | `issue-delete-cascade.test.ts` |
| AC-12, E-7 | `parent-auto-complete.test.ts` |
| AC-13 | `sub-issue-auto-close.test.ts` |
| AC-14 | `show-sub-issues.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A new status-changing path forgets `sourceOpen` | One helper called from the status side-effect function and the lifecycle helper; AC-10 is a property over all paths |
| The `issue-tree` lock taken after a row lock deadlocks | It is acquired in the executor before the handler's first row lock; a unit test asserts the order |

## As built (2026-12-16)

Built on branch `m3-build`, 2026-12-16.

- **Done:** S1, S2, S3 (`issue.bulkCreate`), S4, S5 (including the Postgres leak tests), S6.
- **Partly:** S7 (`parent` and `blocked` filters on client and SQL, lists honour "show sub-issues"; neither the filters nor the toggle are in a menu yet). S8 (issue page has parent, sub-issues with paste-to-create, and relations, with plain selects and inputs; no breadcrumb or delete-dialog count).
- **Not built:** sim generators of S10, bulk set parent, undo inverses. (The S9 shortcuts are built, see PLAN-034 "Issue keys"; the blocked icon, the breadcrumb and the delete-dialog count are built, see below.)
- **Deviations:** `parentAutoComplete` completes the parent when one sub-issue at least is completed; `autoCloseParent` cancels it when all are closed and none is completed. Relation operations and `issue.automate` have their own locking and are excluded from the single-issue lock-order harness.

- **Blocked icon, breadcrumb and delete-dialog count (later, 2026-12-25):**
  - A row and a card show a red "blocked" icon next to the title (card: in the identifier line, so the height is unchanged) whatever the display properties are. Its tooltip and accessible name are "Blocked by ENG-4 Fix the loop", up to three blockers named, then "and N more"; "Blocked" alone when the replica holds none of the blocking issues. The rows come from `openBlockerIds` (domain, same `blocks` rule as `blockedIssueIds`, so the icon and the filter agree, AC-10) read in `readListLookups` (`blocked`), and `planningFilterFacts` now uses `blockedIssueIds` too.
  - The issue page's breadcrumb has the parents above the issue (`ancestorLinks`, outermost first), each a link; the chain stops at a parent the replica doesn't hold or has deleted.
  - The delete dialog reads `Delete "ENG-28 – title" and 3 sub-issues?` (`1 sub-issue` for one): `liveSubIssueCount` counts the live descendants at any depth in the replica. That is what the actor can see; a replica that holds only part of a team's issues can show a smaller number than the server deletes (the server's cascade is the authority).
  - **Not verified:** no browser check or visual snapshot of the icon.

**Open for the owner:** with the M3 columns, the average Issue replica row measures 748 bytes against SPEC-011 AC-14's 650-byte budget.

## As built (2026-12-30): issue page layout (S8, S9)

Built: relation sections in the sidebar, the sub-issues section with its progress ring and inline composer (status, priority, assignee, project, cycle), "Sub-issue of" above the title, issue search from the command menu for parent and relations, activity lines that name the other issue, and a sub-issue taking its parent's priority (AC-1; server and optimistic create). The body's form controls are gone. Removing a duplicate from the canonical issue's side now sends the delete from the duplicate's side. Not built: actions on a selection. Not run: integration and browser tests; the priority rule has unit tests only.

Review fixes (2026-12-30): `null` cycle and project mean "don't inherit"; `issue.bulkCreate` takes the composer's properties; pasted text is kept until accepted; focus returns after closing or removing.

AC-7 (2026-12-30): `relation.delete` of a duplicate sets the team's default status with an activity entry, only while the issue is still in Duplicate; the optimistic patch and the undo entry do the same. `M B` / `M R` / `M D` and the other `issue` keys now work on a freshly opened issue page (it declares the `issue` scope as a page scope). `relation.create` still writes no status activity for the move to Duplicate. Unit tests only.
