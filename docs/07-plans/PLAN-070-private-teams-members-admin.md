# PLAN-070: Private teams, member deactivation and workspace admin

Implements: [SPEC-070](../06-specs/SPEC-070-private-teams-members-admin.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M7**

Prerequisites on main: PLAN-033 (projects). S8 also needs M4's document models. The testing hold applies (`docs/07-plans/README.md` §6); private-team leak tests aren't held.

**Shared-file hot spots** (small additions, expect merges): `packages/operations/src/ops/index.ts` and its catalog snapshot, `apps/server/src/handlers/index.ts`, `apps/server/src/sync/repo.ts` (S1 only), `migrations/meta/_journal.json` (S1 only), `apps/server/src/auth/audit.ts` (shared with PLAN-071), `apps/web/src/app/settings.ts`, `router.tsx`, `screens.ts`.

S1 defines every operation of the plan, so later slices add handlers and don't edit the operations package.

## Slices

### S1: Storage, operations and repo regroup · M
Needs: nothing. **Every other slice waits for it.**
- One migration (next free number): `invites.source`, nullable `invited_by_id`, two CHECKs.
- `workspace.defaults.team` schema and `teamDefaults`, signup domain rules and the provider list in `packages/domain/src/signup.ts`.
- All operation definitions of SPEC-070 §6, with `AnyTeamRef` and `ProjectRefIncludingDeleted`. Handlers not built yet stay unregistered; follow the registry's existing rule for that, and if it has none, land each definition with its handler instead and note it here.
- `repo.regroup(model, ids)`: rewrites `sync_groups` from the builder, logs `D` with the old groups and `U` with the new, in chunks, nothing if equal.
- Empty `apps/server/src/handlers/teams/privacy-steps.ts` registry.
- Owns: `db/schema/workspace.ts`, `sync/repo.ts`, `packages/operations/src/ops/{team,member,workspace,project}.ts`, `packages/domain/src/signup.ts`.

### S2: INV-18 · M
Needs: S1. Create, update, bulk update, leave, remove (SPEC-070 §4.2).
- Owns: `handlers/issues/{create,update,bulk-update}` assignee checks in a new `handlers/issues/assignee-team.ts`, `handlers/teams/shared.ts`.

### S3: Privacy flip on the server · L
Needs: S1, S2. `team.setPrivacy`, `team.privacyPreview`, private `team.create`, §4.3 and §4.4.
- Owns: `handlers/teams/{set-privacy,privacy-preview,privacy-projects,privacy-views}.ts`, `handlers/teams/create.ts`.
- **Don't register `team.setPrivacy` in `handlers/index.ts` until S4 is merged.**

### S4: Resync on a Team `D` · M
Needs: S1. Can run beside S3 by writing the log row through `repo.regroup`. §5.2, leak tests L1–L3.
- Owns: `sync/hub.ts`, `sync/hub-source.ts`, `apps/server/test/team-privacy-leak.int.test.ts`. The last of S3 and S4 to merge registers the operation and runs the leak suite.

### S5: Privacy and private-team UI, Admin team operations · L
Needs: S1 to start; S3 and S4 to finish. `team.listPrivate`, `team.adminAddMember`, `team.adminRemoveMember`, dialogs, switch, "Private teams" group.
- Owns: `handlers/teams/{list-private,admin-members}.ts`, `apps/web/src/features/teams/*`, `admin-teams-leak.int.test.ts`.

### S6: Deactivate and reactivate · M
Needs: S1. Handlers, shared Admin lock helper, socket close, Members screen, pickers and filter group.
- Owns: `handlers/members/*`, `apps/web/src/features/members/*`.

### S7: Signup and workspace settings · L
Needs: S1. Policy operation, `/auth/signup`, accept re-check, capabilities, `/signup` page, URL and team defaults.
- Owns: `handlers/invites/*`, `handlers/account/signup.ts`, `auth/routes.ts`, `handlers/workspace/*`, `mail/templates.ts` (one template), `apps/web/src/features/{workspace,signup}/*`. Applying defaults in `handlers/teams/create.ts` is one call: coordinate with S3.

### S8: Recently deleted projects, then documents · M
Needs: S1; the documents half needs M4.
- Owns: `handlers/projects/purge.ts` (moved code), `handlers/projects/index.ts`, `jobs/project-expiry.ts`, `apps/web/src/features/planning/DeletedProjectsPage.tsx`.
- Ship projects first. Documents add the same page and purge with M4's operations, and need no change here to do so.

**Parallel:** after S1: S2, S4, S6, S7, S8 together. Then S3 (after S2), then S5.

## Migration and rollback

One additive migration. An older version can't read a null `invited_by_id`, so rolling back means restoring the backup ([PLAN-072](PLAN-072-backup-restore-upgrade.md)). No synced schema change.

## Test plan

| Criterion | Test |
|---|---|
| AC-1, AC-9 | `team-privacy-leak.int.test.ts` "private from creation", "public again" |
| AC-2, AC-3, E-2, E-3, E-5, E-14 | `team-privacy-leak.int.test.ts` (live, catch-up from each `since`, user groups, files, search, key) |
| AC-4, E-4, E-6 | `team-privacy-groups.int.test.ts` (leak suite: stored groups equal builder groups) and `regroup.prop.test.ts` |
| AC-5, AC-6 | `privacy-plan.test.ts` (pure planning functions for issues, parents, relations, projects) |
| AC-7, AC-8 | `privacy-views.test.ts`, `privacy-preview.test.ts` |
| AC-10 | `admin-teams-leak.int.test.ts` |
| AC-11 | `assignee-team.test.ts`; sync property suite gains the invariant |
| AC-12, AC-13, AC-14, E-7, E-9, E-10 | `deactivate.test.ts` with the fake store; the concurrent lock case ⏸ |
| AC-15 | `members/model.test.ts`, picker option tests |
| AC-16, AC-17, AC-18, E-11, E-12 | `signup.test.ts` (fake store, fake SMTP) |
| AC-19 | `team-defaults.test.ts` |
| AC-20, E-13 | `project-purge.test.ts` |
| AC-21 | `privacy-steps.test.ts` |
| AC-22 | `sync-client` queue test "changes to a team that went private" |
| E-1, E-8, E-15 | ⏸ new integration tests |
| Browser flows, flip time | ⏸ e2e, perf |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| A model is missed in the flip | The group-equality test walks every entry of `SYNCED_MODELS`, so a new model fails it until handled |
| Old rows replayed from the log | S4 ships before the operation is registered |
| Long lock on a large team | Only the Team row and its own rows; ⏸ perf test |
| M4 models land later without a privacy step | The same walk fails for them |
