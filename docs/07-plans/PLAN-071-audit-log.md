# PLAN-071: Audit log

Implements: [SPEC-071](../06-specs/SPEC-071-audit-log.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M7**

Prerequisites on main: PLAN-060 (API keys), PLAN-061 (MCP) for the MCP entries. Independent of PLAN-070, PLAN-062 and PLAN-072: they call `ctx.audit` with their event, and before S1 lands that only logs.

**Shared-file hot spots:** `apps/server/src/auth/audit.ts` (S1 adds **every** event of SPEC-071 §4.2 at once, so other plans don't edit it), `executor/execute.ts` (S1 only), `migrations/meta/_journal.json`, `packages/operations/src/ops/index.ts` and snapshot, `jobs/index.ts`, `apps/web/src/app/{settings,router,screens}`.

## Slices

### S1: Storage and writer · L
Needs: nothing.
- Migration (next free number) for `audit_log`; per-action data schemas; insert in the executor's transaction and from routes; `ip` in the origin; `operation.executed`; `audit-prune` job.
- Owns: `apps/server/src/audit/{store,schemas,prune}.ts`, `db/schema/audit.ts`, `auth/audit.ts`, `executor/execute.ts`, the entry points that build the origin.

### S2: Missing events · S
Needs: S1. `invite.revoked`, the invite id, `via`, `workspace.updated`, private `team.member_*`. Events of SPEC-062, SPEC-070 and SPEC-072 belong to their own slices.
- Owns: call sites in `handlers/invites/*`, `handlers/workspace/update.ts`, `handlers/teams/{add-member,remove-member,join,leave}.ts`. Merge before or after PLAN-070 S5 and S7, not at the same time.

### S3: `audit.list` · M
Needs: S1. Operation, handler, hidden details, leak tests.
- Owns: `packages/operations/src/ops/audit.ts`, `handlers/audit/list.ts`, `apps/server/test/audit-leak.int.test.ts`.

### S4: Page · M
Needs: S3's operation definition; can start against its types.
- Owns: `apps/web/src/features/audit/*`.

**Parallel:** S2 and S3 after S1. S4 with S3 once the definition is merged.

## Migration and rollback

One new table. An older version ignores it.

## Test plan

| Criterion | Test |
|---|---|
| AC-1, E-3 | `audit/events.test.ts` (each action, fake store) |
| AC-2, AC-3, E-1, E-2 | `executor/audit.test.ts` with the fake transaction; Postgres version ⏸ |
| AC-4 | `audit/no-secrets.prop.test.ts` |
| AC-5, E-4 | `audit/list-query.test.ts` (query plan and cursor); Postgres version ⏸ |
| AC-6, AC-7, E-6 | `audit-leak.int.test.ts` |
| AC-8 | `audit/prune.test.ts`; registry test that no mutation writes the table |
| AC-9, E-5, E-9 | `features/audit/text.test.ts`, `filters.test.ts`; browser flow ⏸ |
| AC-10, E-7, E-8 | `auth/routes.test.ts` with a failing audit store |
| Query time | ⏸ perf |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| A new action stores a name or secret | Strict per-action schema, property test |
| API traffic fills the table | One row per mutation, limited to 120 a minute per actor, pruned at one year |
| An event is added without text on the page | The text map is typed by `AuditEvent`, so it doesn't compile |
