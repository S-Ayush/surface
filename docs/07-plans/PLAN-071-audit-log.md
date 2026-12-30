# PLAN-071: Audit log

Implements: [SPEC-071](../06-specs/SPEC-071-audit-log.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M7**

Prerequisites on main: PLAN-060 (API keys), PLAN-061 (MCP) for the MCP entries. Independent of PLAN-070, PLAN-062 and PLAN-072: they call `ctx.audit` with their event, and before S1 lands that only logs.

**Shared-file hot spots:** `apps/server/src/auth/audit.ts` (S1 adds **every** event of SPEC-071 §4.2 at once, so other plans don't edit it), `executor/execute.ts` (S1 only), `migrations/meta/_journal.json`, `packages/operations/src/ops/index.ts` and snapshot, `jobs/index.ts`, `apps/web/src/app/{settings,router,screens}`.

## Slices

### S1: Storage and writer · L · ✅ Done 2026-12-30
Needs: nothing.
- Migration (next free number) for `audit_log`; per-action data schemas; insert in the executor's transaction and from routes; `ip` in the origin; `operation.executed`; `audit-prune` job.
- Owns: `apps/server/src/audit/{store,schemas,prune}.ts`, `db/schema/audit.ts`, `auth/audit.ts`, `executor/execute.ts`, the entry points that build the origin.

**As built (2026-12-30).**
- The migration was written after the first review, as `0029_audit_log`. Without the table, every audited operation fails (D4).
- `executeOperation` takes `writeAudit` and `writeRefusals`; `ctx.storeRefusal` is optional. Entries are inserted before the flush, only when there are any, so an operation that isn't audited runs no extra query.
- A refusal during a lockout writes no row. `operation.executed` is for API and MCP callers with changes and no event of their own.
- AC-10 is covered in `audit-events.test.ts`, not `auth/routes.test.ts`.

### S2: Missing events · S · ✅ Done 2026-12-30
Needs: S1. `invite.revoked`, the invite id, `via`, `workspace.updated`, private `team.member_*`. Events of SPEC-062, SPEC-070 and SPEC-072 belong to their own slices.
- Owns: call sites in `handlers/invites/*`, `handlers/workspace/update.ts`, `handlers/teams/{add-member,remove-member,join,leave}.ts`. Merge before or after PLAN-070 S5 and S7, not at the same time.

**As built (2026-12-30).**
- Replacing a pending invite by inviting the same address again records only `user.invited`, so one request stays one entry.
- **Open:** `document.purged` has a schema and a sentence but no call site. There are no document operations yet; [PLAN-043](PLAN-043-documents.md) S3 owns it.
- Joining a private team through an invite records `team.member_added`, after the transaction like `user.joined`. `team.create` records it too, though its input makes only public teams today.

### S3: `audit.list` · M · ✅ Done 2026-12-30
Needs: S1. Operation, handler, hidden details, leak tests.
- Owns: `packages/operations/src/ops/audit.ts`, `handlers/audit/list.ts`, `apps/server/test/audit-leak.int.test.ts`.

**As built (2026-12-30).**
- [ADR-0042](../04-architecture/adr/0042-audit-list-registry-exceptions.md): the registry lint exceptions `audit.list` needs.
- A hidden entry also has no IP and no API key id, and the target filter never matches it.
- The operations snapshot is not rewritten (that is a release step).

### S4: Page · M · ✅ Done 2026-12-30
Needs: S3's operation definition; can start against its types.
- Owns: `apps/web/src/features/audit/*`.

**Parallel:** S2 and S3 after S1. S4 with S3 once the definition is merged.

**As built (2026-12-30).**
- `features/audit/`. The section is wider than other settings pages (`wide` in `app/settings.ts`). `DatePicker` has a new `inputLabel`. A typed day without a year means the last one, not the next.
- "Web" in the Source filter doesn't include `anonymous` entries, such as a failed sign-in for an unknown address.
- Checked by hand in Chrome, light and dark, on a database where the table was created by hand. Browser flow tests are held.
- The other-doc changes of SPEC-071 §12 are applied.
- AC-8's "no mutation writes the table" is `audit-writes.test.ts`, which reads the server's source.

**Review fixes (2026-12-30).** After the review of S1 to S4.
- `ExecutorDeps.writeRefusals` is now `writeAlone`: it also stores a query's entries, and a failed write refuses the query (SPEC-071 §4.4). SPEC-062 exports depend on this.
- Entries on a team's content carry that team from the time of writing, including user-scoped operations (`withContentTeams`). A content entry with no team whose record is gone is hidden.
- Dead links are limited per address under `ip:links:`, and a live link still works for others behind that address.
- New action `auth.reset_link_created`, recorded by `user.createResetLink` and the CLI.
- The migration must include `audit_log_target_idx`.

**Second review and merge (2026-12-30).**
- Migration `0029_audit_log` is generated, after backup's `0028`.
- `audit.list` asks about a record's other entries only once the record is gone, once per record. It has a 5 s statement timeout and runs with JIT off. On 1,000,000 rows with 100,000 on one record, each case measured (first page, a page inside a live, purged or moved record, target filters) took under 300 ms.
- `surface restore` writes `backup.restored`, and `audit-prune` waits for its schedule after a restore.
- `audit-leak.int.test.ts` has been run.

**Follow-ups after merging (2026-12-30).** The time limit answers `INVALID_INPUT`, since the page replaces a 5xx message. The page's rows are picked through `audit_log_occurred_idx` (which needs `NULLS LAST` in the statement's order): the default page on 1,000,000 rows went from 80 ms to 4 ms. A removed favorite or recent stays shown (SPEC-071 §5).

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
