# PLAN-030: Sub-issues and relations

Implements: [SPEC-030](../06-specs/SPEC-030-sub-issues-relations.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 27 ideal days

Prerequisites on main: M2 bulk operations and undo (PLAN-022), display options (PLAN-020), filter bar (PLAN-021). The testing hold ([README §6](README.md#6-testing-hold-e2e-smoke-and-integration)) applies; leak tests and the sync property suite are written as usual.

## Slices

### S1: Domain rules · S
`packages/domain`: parent-cycle and depth check, relation normalisation, `isBlocked`, pasted-line parser. Unit and property tests. Needs: nothing.

### S2: Parent on the issue, server · L
Migration (`parent_id`, `sub_issue_sort_order`, `deleted_with_id`, index on `parent_id`), `parent` on create / update / bulkUpdate with inverses, `issue-tree` lock, scope check, history. Schema hash bump. Needs: S1.

### S3: Bulk create · M
`issue.bulkCreate` with consecutive numbers, shared parent, inverse. Needs: S2.

### S4: Delete and restore cascade · M
Cascade, detach of invisible descendants, `deletedWithId` restore, purge `SET NULL` with logged updates. Needs: S2.

### S5: Relations, server · L
`IssueRelation` model, group builder per SPEC-030 §5.1, `relation.*` operations, duplicate status, `sourceOpen` maintenance in every status and lifecycle path, purge step, history. Leak tests in this slice. Needs: S2.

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
