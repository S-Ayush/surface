# PLAN-043: Documents, project resources and the team home page

Implements: [SPEC-043](../06-specs/SPEC-043-documents.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M4**

Prerequisites on main: PLAN-014, PLAN-021, PLAN-033, PLAN-034. S4 needs PLAN-045 S1 and S4. S7 needs PLAN-023 S6a and S7 (search storage and `issue.search`), and its page part S16. The testing hold applies; private-team leak tests are exempt from it.

## 1. Slices

```
S1 ─┬─► S2 files ──┬─► S3 operations ─┬─► S5 project resources, team home
    │              │                  ├─► S6 favorites, menu, shortcuts
    │              └─► PLAN-045 S5    ├─► S7 search
    │                                 └─► S4 document pages ◄─ PLAN-045 S1, S4
    └► S9 mentions and notifications (after S3 and the SPEC-040, SPEC-041 plans)
       S8 leak sweep and close-out (after all)
```

S4 to S7 run in parallel once S3 is merged.

### S1: Storage and models · L · **migration: documents**
All of this plan's storage: `documents`, `document_content`, `document_search_text`, `resource_links`, `files.document_id` and `files.project_id` with the owner check and the changed partial index, `favorites.document_id` with its checks and indexes. The domain rules, three models, groups builders and `SYNCED_MODELS` entries. Because the partial index changes here, S1 also changes every "unclaimed" condition to all three owners (SPEC-043 §4.2), so no commit leaves clean-up wrong. Needs: nothing.
Owns: `packages/domain/src/document.ts`, `packages/domain/src/model/document-models.ts`, `packages/domain/src/model/favorite.ts` (the target), `apps/server/src/db/schema/documents.ts`, `files.ts`, `favorites.ts`, the migration, `apps/server/src/sync/models.ts`, and the "unclaimed" conditions in `apps/server/src/files/bytes.ts`, `store.ts` and `jobs/files.ts`.

✅ Done 2026-12-30, **except the migration**.

As built (2026-12-30):
- Migration `0031_documents`, generated after templates (0030) reached `main`. Checked 2026-12-30 on an empty database and on one at 0030 with data: all apply, the existing rows are kept, and a document can then be created and claim an upload made before the upgrade.
- Every "unclaimed file" check reads all three owners: `unownedFile()` in `files/bytes.ts` (clean-up selection, claim), `files/store.ts` (own upload, upload caps), `files/claim.ts` (`planClaims`), `handlers/attachment/access.ts` (`claimFile`), and the partial index in `db/schema/files.ts`. `jobs/files.ts` has no condition of its own. Tests: `test/files-owner.test.ts`.
- Rolling back the image after this ships: an older server refuses to start on a migrated database (`docs/ops/upgrade.md`, "Migrations are forward-only"), so its clean-up can't treat document images as unclaimed. No change to the guide.

### S2: Files of documents and projects · M
`ClaimTarget` by kind, copies per owner, and the visibility of a file through its document or project, with key narrowing. Existing issue callers pass `kind: 'issue'`. Needs: S1.
Owns: `apps/server/src/files/claim.ts`, `store.ts`, `bytes.ts` (the claim part), and the call sites in `handlers/issues` and `handlers/comments`.

✅ Done 2026-12-30.

As built (2026-12-30):
- `FileOwner {kind, id}` replaces the issue id in claims and copies; `executor/document-scope.ts` is the one key-narrowing condition.
- `project.updateOverview` still claims no files (PLAN-045 S5): until it does, a file uploaded into an overview is unclaimed and clean-up removes it after 24 hours.

### S3: Operations · L
Every operation of SPEC-043 §6 except `document.search`; `DocumentRef` and `ResourceLinkRef`; key narrowing; events; purge steps for documents and for projects; the rewrite in `project.addTeam`; `project.get`'s new fields; inverses. Leak tests for operations and refs. Needs: S2.
Owns: `packages/operations/src/ops/document.ts`, `resource-link.ts`, `apps/server/src/handlers/documents/*`, `apps/server/src/jobs/document-expiry.ts`, `packages/domain/src/refs.ts`, `packages/sync-client/src/refs.ts`, `apps/server/src/executor/refs/*`, `executor/key-scope.ts`, and the project edits named above in `handlers/projects/index.ts`.
For S6, export `documentSummaries(ctx, ids)` from `handlers/documents/access.ts`.

✅ Done 2026-12-30.

As built (2026-12-30):
- Rules in `handlers/documents/core.ts` over a small store, SQL in `access.ts`. `documentSummaries(ctx, ids)` is exported for S6.
- `document.get` of a document in a deleted project, and changing or removing one of its links, are `CONFLICT`; `document.delete` is allowed (spec §4.3 updated). SPEC-022 §4.3 lists the five new undoable operations.
- Not run: `pnpm test:int` as a whole. With `0031_documents`, `document-leak.int.test.ts` and `audit-leak.int.test.ts` passed (2026-12-30), each on a throwaway database migrated by `surface migrate`.
- `main` (64628592: inbox, backup, content presence, views and favorites) is merged. Documents have entries in the notification purge, the post-handler check, `notification.list` and its visibility filter. Document events create no notifications yet (S9).
- Checked 2026-12-30 against a throwaway database at migration 0028 with these tables added by generated SQL that is not committed: create, claim, read, list, update, links, make public, the inbox, delete, restore, expiry, project purge, the leak test, and the file clean-up and sweep (files of a document, project and issue survive; an unused one goes). There is no move operation: a document's team and project never change.
- S4 gets hydration, `/sync/content`, simultaneous-edit merging and presence for documents from the merge.
- Bodies follow SPEC-041: Markdown links plain `@handle` and `ENG-42`, `document.get` labels mentions, the search text names people, and `document.updateBody` takes the overwrite guard. Left for S9: `data.mentioned` on `document.created` and `document.updated` (so a mention in a document subscribes and notifies nobody yet), and `document_content.body` among the documents a schema migration rewrites (ADR-0023). Mentions *of* documents are PLAN-041 S5.
- The audit log (PLAN-071) records `document.purged` with the teams it touched, and hides a private team's documents and links, live and purged.

### S4: Document pages · L
`/document/:id` with title, icon and body on `ContentSaver` (the document adapter), read-only and deleted states, ⋯ menu; `/documents` and `/documents/recently-deleted`; a shared `createDocument(scope)`. Presence components if PLAN-045 S6 is merged. Needs: S3, PLAN-045 S1 and S4.
Owns: `apps/web/src/features/documents/*`, the document adapter in `features/content/`, its routes in `router.tsx`, the sidebar entry.

### S5: Project resources and team home · L
`ResourceList` and the link dialog, Resources on the project page, the make-public dialog text, and the three team home tabs. It can start before S4: until then "New document" runs `document.create` and navigates to `/document/:id`. Needs: S3.
Owns: `apps/web/src/features/resources/*` (new), `apps/web/src/pages/TeamHomePage.tsx`, its two routes.

### S6: Favorites, command menu, shortcuts · M
The document target in `favorite.add`, `.remove`, `.list` and the target guard; the sidebar star; the Documents source, `d `, `O` `D`, context menu entries. Needs: S3.
Owns: `packages/operations/src/ops/favorite.ts`, `apps/server/src/handlers/favorites/*`, `handlers/personal/lock-target.ts`, `apps/web/src/features/favorites/*`, `apps/web/src/command-menu/sources/documents.ts`, the registry lines.

### S7: Search · M
`document.search` on the search helpers of `issue.search`, and the Documents tab. Leak test. The server part needs S3 and PLAN-023 S7; the tab also needs PLAN-023 S16. Ship the server part alone if the page isn't merged.
Owns: `packages/operations/src/ops/document-search.ts`, `apps/server/src/handlers/documents/search.ts`, the Documents tab component.

### S9: Mentions and notifications · M
SPEC-043 §6.1: the `document` mention kind with its chip, `@` group and Markdown form; `data.mentioned` on document events; the notification row, its Inbox link and its purge. Needs: S3, and the plans of SPEC-040 and SPEC-041 merged. If they aren't ready, S9 is the only slice that waits.
Owns: the document lines in the mention files of SPEC-041's plan and the notification fan-out of SPEC-040's plan.
Document notifications must also be handled in the email digest: `visibleSubjects` in `handlers/notifications/digest-content.ts` knows only issues and projects (SPEC-040 §6.1).

### S8: Leak sweep and close-out · M
SPEC-043 §5.4 over all paths together, documents and links in the sync property generators, the make-public transition, the docs edits of §12 with the new ADR, a by-hand pass of §3, "As built" notes. Needs: all.

## 2. Shared-file hot spots

| File | Slices | Rule |
|---|---|---|
| `packages/operations/src/ops/index.ts`, `catalog.snapshot.json`, `apps/server/src/handlers/index.ts` | S3, S6, S7, PLAN-044 S2, other M4 plans | Append only. Regenerate the snapshot after a rebase, never merge it by hand |
| `apps/server/migrations/` and `meta/` | S1, PLAN-044 S1, PLAN-023, other M4 plans | Take the next free number at merge. After a rebase delete and generate again |
| `apps/server/src/sync/models.ts`, `packages/domain/src/model/index.ts` | S1, PLAN-044 S1, other M4 plans | One entry each |
| `apps/server/src/handlers/projects/index.ts`, `ops/project.ts` | S3, PLAN-045 S5 | Different operations |
| `packages/domain/src/refs.ts` and the three resolvers | S3, PLAN-044 S2 | Merge one after the other |
| `apps/web/src/app/router.tsx`, `shell/Sidebar.tsx` | S4, S5, PLAN-044 S3 | One route block each |
| `apps/web/src/shortcuts/registry.ts`, `conflicts.ts`, `milestone.ts` | S6, PLAN-044 S4, other M4 plans | The coordinator raises `BUILD_MILESTONE` to `M4` once, before the first of these merges |
| `ProjectPages.tsx` | S5, PLAN-045 S6 | S5 adds one section |

## 3. Migration & rollback

One migration, all additive: four tables, two columns on `files`, one on `favorites`, with changed checks and one replaced partial index. The schema hash changes, so clients reload once. Rolling back the image keeps the new tables unused, but an older server's clean-up would treat document images as unclaimed: **restore the backup rather than running an older image** once documents hold files. State this in `docs/ops/upgrade.md`.

## 4. Test plan

| AC / E | Test |
| --- | --- |
| AC-1, E-1, E-9 | `document-handlers.test.ts`, `document-access.test.ts`, `document-refs.test.ts`, `ops/document-optimistic.test.ts`; the page in `document-page.test.tsx` (S4, not written) |
| AC-2, E-8 | `ops/document.test.ts`, `document-handlers.test.ts`; the database checks come with the migration |
| AC-3 | `document-leak.int.test.ts`, `audit-leak.int.test.ts` |
| AC-4 | `document-make-public.test.ts`, `document-leak.int.test.ts` |
| AC-5 | `document-offline.test.ts` (S4, not written) |
| AC-6, E-2, E-3, E-7 | `document-handlers.test.ts`, `document-lifecycle.test.ts` |
| AC-7 | `project-resources.test.tsx` (S5, not written) |
| AC-8, E-5 | `team-home.test.tsx` (S5, not written) |
| AC-9, E-4 | `favorite-document.test.ts`; `favorite-document-leak.int.test.ts` (S6, not written) |
| AC-10 | `document-search.test.ts`; `document-search-leak.int.test.ts` (S7, not written) |
| AC-11, AC-14 | `document-commands.test.ts` (S6, not written) |
| AC-12, E-6 | `document-files.test.ts`, `files-owner.test.ts`, `document-leak.int.test.ts` |
| AC-13 | `ops/document.test.ts`, `document-access.test.ts`, `document-refs.test.ts`, `document-leak.int.test.ts` |
| AC-15 | `notification-cleanup.test.ts`, the inbox cases of `document-leak.int.test.ts`; mentions and notifications in `document-mentions.test.ts` (S9, not written) |
| E-10 | Obligation recorded for the M7 plan |

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Clean-up deletes a document's images | S1 changes every condition together with the index; `files-cleanup.test.ts` has a document-owned and a project-owned file |
| A project child is forgotten when the project becomes public | A test lists every synced model that refers to Project and fails if the rewrite misses one |
| Body saves go to every client, as they are in `workspace` | Same as project overviews. Clients drop content they haven't opened. Saves are at least 2 s apart per editor |
| Search helpers of PLAN-023 are private to issues | S7 moves shared parts to a common file only after PLAN-023 S7 is merged |
