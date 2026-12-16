# PLAN-031: Move an issue to another team

Implements: [SPEC-031](../06-specs/SPEC-031-move-issue-team.md) · Status: **Ready** (slices start on the user's go-ahead) · Date: 2026-12-16 · Milestone: **M3** · About 16 ideal days

Prerequisites: PLAN-030 S2 and S5 (parent and relations exist), PLAN-032 S2 (`cycleId`), PLAN-033 S3 (`projectId` and its scope rule). Runs last among the server plans, so it handles every property once. The testing hold applies; leak tests are written.

## Slices

### S1: Move rules in the domain · M
Pure `planMove(issue, source, target, lookups)` returning the new fields and the list of losses. Property tests. Needs: nothing but the field types.

### S2: Repo writer and aliases · L
`repo.moveIssue`, `issue_identifier_aliases` migration, alias fallback in the issue resolver, purge step. Needs: S1.

### S3: Operations · L
`issue.moveTeamPreview`, `issue.moveTeam`, `issue.bulkMoveTeam`, lock order, history entry and the private-source history rewrite. Needs: S2.

### S4: Client apply · M
`D`/`U` handling for a team change, hydration mark drop, URL replacement for an open issue, queued-edit conflict message. Needs: S3.

### S5: UI · M
Picker, confirmation, `Mod+Shift+M`, command and context menu entries, activity line. Needs: S3, S4.

### S6: Leak and sim sweep · M
Moves in the sync property generators; leak matrix for public→private, private→public, private→private. Needs: S4.

## Migration & rollback

One server-only table. Rolling back the image leaves aliases unresolved but loses nothing.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, E-1 | `issue-move-team.test.ts` |
| AC-2 | `move-plan.prop.test.ts` |
| AC-3 | `issue-move-preview.test.ts` |
| AC-4, E-3 | `issue-move-children.test.ts`; race in ⏸ `issue-move-races.int.test.ts` |
| AC-5 | `issue-move-leak.int.test.ts` |
| AC-6 | `issue-move-private-source-leak.int.test.ts` |
| AC-7, E-5 | `issue-alias-leak.int.test.ts` |
| AC-8, E-2 | `issue-bulk-move.test.ts` |
| AC-9 | `repo-team-change.test.ts` |
| E-4 | sync property suite |
| E-6, E-7 | `issue-move-references.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A child table added later is missed by the rewrite | `repo.moveIssue` iterates the model registry for models whose parent is Issue; a test fails if one has no rewrite |
| Private names survive in a json column | AC-6 searches every response body for seeded canary names, not only known fields |
