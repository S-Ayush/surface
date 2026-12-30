# PLAN-062: CSV import and export

Implements: [SPEC-062](../06-specs/SPEC-062-csv-import-export.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M6**

Prerequisites on main: PLAN-021 (filters), PLAN-033 (projects), PLAN-060 S1 (key permissions). Audit entries are stored once PLAN-071 S1 is merged; until then they are log lines.

**Shared-file hot spots:** `packages/operations/src/ops/index.ts` and its snapshot (S1 only), `apps/server/src/handlers/index.ts`, `migrations/meta/_journal.json` (S1 only), `jobs/index.ts` (S3), `apps/server/src/auth/audit.ts` (events added by PLAN-071 S1, or by the first slice here that needs one), `apps/web/src/app/{settings,router,screens}` (S5 only), `apps/web/src/features/commands.ts`.

## Slices

### S1: CSV rules, storage, definitions · M
Needs: nothing.
- `packages/domain/src/csv.ts`; columns and cell writers in `packages/domain/src/csv-columns.ts`; migration (next free number) for `imports` and `import_rows`; `packages/operations/src/ops/io.ts` with the three operations.
- Owns those files and `apps/server/src/db/schema/imports.ts`.

### S2: CSV export on the server · M
Needs: S1.
- Owns: `apps/server/src/handlers/io/{export-csv,export-cursor}.ts`, the CSV half of `apps/server/test/export-leak.int.test.ts`. Reuses the `issue.list` query builder without changing it.

### S3: Import on the server · L
Needs: S1.
- Owns: `handlers/io/{import-issues,import-get,import-parents}.ts`, `jobs/imports-prune.ts`, `apps/server/test/import-leak.int.test.ts`. It calls the create core in `handlers/issues/core.ts`; if that needs a flag for "no subscriptions, no triage", add only that.

### S4: Workspace JSON · M
Needs: nothing but S1's merge order; no shared files with S2 or S3.
- Owns: `apps/server/src/export/{routes,models,stream}.ts`, `apps/server/test/export-json-leak.int.test.ts`.

### S5: Export UI and the settings page · M
Needs: S2, S4 (can start on the definitions).
- Owns: `apps/web/src/features/export/*`, `apps/web/src/features/import-export/ImportExportScreen.tsx`, the route and settings entry.

### S6: Import UI · L
Needs: S1's definitions to start, S3 to finish; S5 for the page that opens it.
- Owns: `apps/web/src/features/import/*`.

**Parallel:** S2, S3 and S4 after S1. Then S5 and S6.

## Migration and rollback

Two new server-only tables. An older version ignores them. No synced schema change.

## Test plan

| Criterion | Test |
|---|---|
| AC-1, AC-2, AC-4, E-11 | `handlers/io/export-csv.test.ts`, `export-cursor.test.ts`; Postgres version ⏸ |
| AC-3, E-1, E-2, E-14 | `packages/domain/src/csv.prop.test.ts`, `csv.test.ts` |
| AC-5 | `export/stream.test.ts` (fake cursor, cut stream has no `complete`) |
| AC-6 | `export/models.test.ts` over `SYNCED_MODELS` |
| AC-7, E-12, E-13 | `export-leak.int.test.ts`, `export-json-leak.int.test.ts`, `import-leak.int.test.ts` |
| AC-8 | Audit call in the handler and route tests |
| AC-9, E-10 | `features/import/mapping.test.ts` |
| AC-10, AC-11, AC-12, AC-13, E-3, E-5, E-7, E-8, E-9, E-16 | `handlers/io/import-issues.test.ts`, `import-parents.prop.test.ts` |
| AC-14 | `features/import/result.test.ts` |
| AC-15, E-6 | Registry permission tests, route test |
| E-4, E-15 | `features/import/send.test.ts` |
| Browser flows, speed, memory | ⏸ e2e, perf |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| An export query misses the visibility rule | It uses `issue.list`'s builder; leak tests for each kind |
| A long export holds a transaction open | Read-only, 10-minute limit, one per person |
| A new model is exported by accident, or forgotten | The classification test |
| Large imports flood other clients | Chunks of 100 rows, normal sync batches |
