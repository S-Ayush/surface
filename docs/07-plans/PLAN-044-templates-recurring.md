# PLAN-044: Issue templates

Implements: [SPEC-044](../06-specs/SPEC-044-templates-recurring.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M4**

Recurring issues are v2 (FR-ISS-15) and have no slice here. The file name keeps the pair's working title.

Prerequisites on main: PLAN-010, PLAN-012, PLAN-033; S4 also PLAN-023 S26 (pre-filled create URL). Independent of PLAN-043 and PLAN-045. The testing hold applies; private-team leak tests are exempt from it.

## 1. Slices

```
S1 ─► S2 operations ─► S3 settings page ─┐
 └──► S4 composer ───────────────────────┴─► S5 close-out
```

S3 and S4 run in parallel. S4 needs only S1, since it reads the replica.

### S1: Storage, model and fill rules · M · **migration: templates**
The `templates` table with its unique index and checks, the `Template` model and its groups, `TemplateData` with `readTemplateData`, and the pure rules of SPEC-044 §3.1 (`fillFromTemplate`, `clearTemplate`) with property tests. Needs: nothing.
Owns: `packages/domain/src/template.ts`, `packages/domain/src/template-fill.ts`, `packages/domain/src/model/template-models.ts`, `apps/server/src/db/schema/templates.ts`, the migration, one entry in `apps/server/src/sync/models.ts`.
Fill rules take plain values, not the web's `ComposerState`, so the package boundary holds.

### S2: Operations · M
`template.list`, `.get`, `.create`, `.update`, `.delete`; `TemplateRef`; the audience check; optimistic parts and inverses; events; leak tests. Needs: S1.
Owns: `packages/operations/src/ops/template.ts`, `apps/server/src/handlers/templates/*`, the `TemplateRef` lines in `packages/domain/src/refs.ts`, `packages/sync-client/src/refs.ts`, `apps/server/src/executor/refs/*`, `executor/key-scope.ts`.

### S3: Settings page · M
List, editor, Duplicate, delete dialog, read-only state for non-members. Needs: S2.
Owns: `apps/web/src/features/templates/settings/*`, its two routes, the team settings sidebar line.

### S4: Composer, `Alt+C` and URL · L
The Template button and picker, filling and switching, "Create more", team change, the note for dropped values, the `Alt+C` picker page, `template=` in the pre-fill. Needs: S1.
Owns: `apps/web/src/features/templates/use/*`, `apps/web/src/features/issues/composer-model.ts`, `Composer.tsx`, `composer-request.ts`, `prefill.ts`, `packages/domain/src/prefill.ts`, the registry lines.

### S5: Close-out · S
Leak sweep with templates in the sync property generators, a by-hand pass of §3, the docs edits of §12, "As built" notes. Needs: S3, S4.

## 2. Shared-file hot spots

The migration folder, `sync/models.ts`, `ops/index.ts`, `catalog.snapshot.json`, `handlers/index.ts`, `refs.ts` and the resolvers, `router.tsx`, and `shortcuts/registry.ts` with `conflicts.ts`: the rules of [PLAN-043 §2](PLAN-043-documents.md#2-shared-file-hot-spots) apply. `Composer.tsx` and `composer-model.ts` are also edited by any open M3 work on composer project and cycle pickers: S4 starts after that merges, or rebases onto it.

## 3. Migration & rollback

One new table. The schema hash changes, so clients reload once. An older image ignores the table.

## 4. Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-10, E-4 | `template-ops.test.ts`, `template-settings.test.tsx` |
| AC-2 | `template-permissions.test.ts` |
| AC-3, AC-4 | `template-fill.test.ts`, `template-fill.prop.test.ts`, `composer-template.test.tsx` |
| AC-5, E-1, E-6 | `composer-template.test.tsx` |
| AC-6 | `prefill.test.ts` |
| AC-7, E-2, E-3, E-5, E-8 | `template-fill.test.ts` |
| AC-8 | `template-audience.test.ts` |
| AC-9 | `template-leak.int.test.ts` |
| E-7 | Obligation recorded for the M7 plan |

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Filling overwrites what the user typed | The composer records which fields the user set; the property test checks they never change |
| A public team's template carries a private project's id | The audience check runs on create and update, inside the transaction, with canary tests |
| Descriptions grow the eager replica | 50 KB per description and 50 templates per team |
