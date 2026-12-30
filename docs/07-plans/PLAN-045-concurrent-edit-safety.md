# PLAN-045: Concurrent-edit safety

Implements: [SPEC-045](../06-specs/SPEC-045-concurrent-edit-safety.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M4**

Prerequisites on main: PLAN-011, PLAN-012, PLAN-013, PLAN-033. No migration in this plan. The testing hold applies ([plans README §6](README.md#6-testing-hold-e2e-smoke-and-integration)); private-team leak tests are exempt from it.

## 1. Slices

```
S1 content parents ─────────────┐
S2 merge ──► S4 saver + dialog ─┼─► S5 live overview ─► S6 presence UI ─► S7 close-out
S3 presence protocol ───────────┼──────────────────────► S6
PLAN-043 S1 ─► PLAN-043 S2 ─────┘
```

S1, S2 and S3 start at once. **PLAN-043 S4 waits for S1 and S4**, so build those two first.

### S1: Content parents of any kind · M

✅ Done 2026-12-30. Not run: `project-content-leak.int.test.ts`.
The parent-kind map and codec; the server groups parents by kind in one snapshot and one budget; the client takes the kind from the pool, applies the team rule to issues only, and names the parent in refusals. `project.updateOverview` is not touched here. Needs: nothing.
Owns: `packages/sync-protocol/src/content.ts`, `apps/server/src/sync/content.ts`, `packages/sync-client/src/content.ts`, `packages/sync-react/src/hooks.ts` (a `useContent(parent)` beside `useIssueContent`).
Note: `document` is in the map from the start. Until PLAN-043 S1 registers the model, it answers as an unknown parent.

### S2: Merge rules · M

✅ Done 2026-12-30. Not run: `doc-merge.perf.test.ts`.
`mergeDocs`, `resolveMerge`, property tests and the perf test. Needs: nothing.
Owns: `packages/domain/src/doc-merge.ts` and its tests, one export line in `packages/domain/src/index.ts`.

### S3: Presence protocol · L

✅ Done 2026-12-30. Not run: `presence-leak.int.test.ts`.
The codecs, the hub's in-memory registry, the access check and re-check, throttling and expiry, the client's `presence` API, the `usePresence(subject, editing)` hook, the gauge and the leak test. Needs: nothing. It imports the kind map from S1; if S1 isn't merged, define `subject` with the same regular expression and swap it later.
Owns: `packages/sync-protocol/src/socket.ts`, `apps/server/src/sync/presence.ts` (new), `apps/server/src/sync/hub.ts`, `apps/server/src/sync/socket-route.ts`, `packages/sync-client/src/socket.ts`, `packages/sync-client/src/presence.ts` (new), `packages/sync-react/src/presence.ts` (new).

### S4: Shared save controller, banner and merge dialog · L
Move `DescriptionSaver` to `apps/web/src/features/content/` as `ContentSaver` with adapters, keeping its tests green first and changing behaviour second. Then automatic merge, `ConflictBanner`, `MergeDialog`, and the detached-page toast. Issue descriptions use it. `RichTextEditor` gets a handle method that applies a merged document outside the undo history. Needs: S2.
Owns: `apps/web/src/features/content/*` (new), `apps/web/src/features/issues/description-save*.ts` and `IssueDescription.tsx`, `packages/editor/src/RichTextEditor.tsx`, `packages/ui/src/components/ConflictBanner`, `MergeDialog`.

### S5: Live project overview · M
`contentParent`, `optimistic`, the stale constant and the file claim on `project.updateOverview`; the overview as an autosaving editor; the textarea removed. Needs: S1, S4, PLAN-043 S2 (files owned by a project).
Owns: `apps/web/src/features/planning/ProjectOverview.tsx`, `project.updateOverview` in `packages/operations/src/ops/project.ts` and `apps/server/src/handlers/projects/index.ts`.

**Until S5 ships, files uploaded into a project overview are lost.** `project.updateOverview` claims no files, so an upload there stays unclaimed and the file clean-up deletes it 24 hours later (PLAN-043 S2 added `files.project_id`; only `issue.create`-style claims for documents and projects call `claimInlineFiles` so far). S5 must add the claim, and it must not be released without it.

### S6: Presence in the pages · M
`PresenceAvatars` and `EditingNotice` with stories; wired into the issue page, peek and the project page. The document page (PLAN-043 S4) takes the same two components: whichever slice merges second wires them. Needs: S3, S5.
Owns: `packages/ui/src/components/PresenceAvatars`, `EditingNotice`, `apps/web/src/features/content/usePagePresence.ts`; header lines in `IssuePage.tsx`, `Peek.tsx`, `ProjectPages.tsx`.

### S7: Close-out · S
Two-browser check by hand of AC-1, AC-2, AC-4, AC-7 and AC-11, the docs edits of SPEC-045 §12, "As built" notes. Needs: all, and PLAN-043 S4.

## 2. Shared-file hot spots

| File | Slices | Rule |
|---|---|---|
| `packages/sync-client/src/store.ts` | S1, S3 | S3 adds one member; S1 touches only what is passed to `ContentHydration` |
| `packages/operations/src/ops/project.ts`, `handlers/projects/index.ts` | S5, PLAN-043 S3, the open M3 project work | S5 edits only the overview operation |
| `apps/web/src/features/planning/ProjectPages.tsx` | S6, PLAN-043 S6, the open M3 project work | One line each |
| `IssuePage.tsx` | S6, the notifications plans | One line in the header |

## 3. Migration & rollback

No database change. Presence is a new message type that the server sends only to clients that use it. Rolling back a slice needs no data step.

*Added 2026-12-30.* A server from before S3 doesn't know the `presence` message and closes the socket with `1008`. So once a page calls `usePresence` (S6), rolling the server back leaves tabs still running the newer web build reconnecting in a loop while such a page is open, until they are reloaded. The web build rolls back with the server (one image), but the `schemaHash` doesn't change, so say in the rollback notes that open tabs must be reloaded. No page sends presence until S6.

## 4. Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-10, E-1, E-9, E-10 | `hub-presence.test.ts` (fake timers), `presence-client.test.ts` |
| AC-2, AC-3, E-2, E-3, E-4 | `doc-merge.test.ts`, `doc-merge.prop.test.ts` |
| AC-4, AC-5, E-5 | `content-saver.test.ts`, `merge-dialog.test.tsx` |
| AC-6, E-6, E-7, E-8 | `content-saver.test.ts`, `editor-merge.test.tsx` |
| AC-7, E-11 | `project-overview.test.ts`, `project-overview.test.tsx` |
| AC-8 | `content-codec.test.ts`, `sync-content-route.test.ts`, `content-hydration.test.ts` |
| AC-9 (§5.3 items 1–3) | `presence-leak.int.test.ts` |
| AC-9 (§5.3 item 4) | `project-content-leak.int.test.ts`; documents in PLAN-043's leak test |
| AC-11 | `merge-dialog.test.tsx`, `presence-ui.test.tsx` |
| §10 | `doc-merge.perf.test.ts` (deep) |

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Moving the saver breaks D31's guarantees | S4's first commit is a pure move with the existing tests unchanged |
| A merged document is invalid | The property test validates every result against the schema; an invalid one becomes a conflict |
| Presence tells someone about an item they lost | Access is read from the database at every message, and again when the subject's row changes |
| Presence traffic with many viewers | One list per second per subject, and one waiting message per connection |

## As built

**S2 (2026-12-30).** `packages/domain/src/doc-merge.ts`: `mergeDocs`, `resolveMerge` (choices are by conflict part, `both` by default), `DOC_MERGE_MAX_BLOCKS`. A conflicting result's `parts` hold the merged stretches too (`kind: 'merged'`), for the dialog's context. Neighbouring blocks changed together are one change, a result that would repeat a block is a conflict, and lists over 2,000 items aren't merged (SPEC-045 §4.2, changed after review). A merge that leaves no blocks gives `EMPTY_DOC`. Validating a result (schema, size) is the saver's (S4). Tests: `doc-merge.test.ts`, `doc-merge.prop.test.ts` (domain) and `packages/editor/test/doc-merge.prop.test.ts` (validity), run. `doc-merge.perf.test.ts` written, **not run**.

**S1 (2026-12-30).** `CONTENT_PARENT_MODELS`, `contentParent`, `splitParent` in `@surface/sync-protocol` (`parentIssueId` now reads the id of any kind). `/sync/content` groups parents by kind in one snapshot and budget; an issue-only request sends the same statements as before. The client takes the kind from the pool (an issue when no row holds the id), names "this project" or "this document" in refusals and resolves `ProjectRef` for `contentParent`. `useContent(id)` added. The rewrite of `ProjectContent` when groups change was already built (M3). `project.updateOverview` not touched. Unit tests run; `project-content-leak.int.test.ts` written, **not run**.

**S3 (2026-12-30).** Codecs in `socket.ts`; `apps/server/src/sync/presence.ts` (`PresenceRegistry`, `presenceAccess`), wired into the hub and `server.ts`; gauge `surface_sync_presence_subjects`. Client: `store.presence.open(subject)` / `.users(subject)`, `PresenceClient` (several open pages: the last opened is announced), `usePresence(subject)` returning `{ users, changed }`. **Deviation from the slice text:** the hook takes no `editing` argument; the page calls `changed()` on each edit and the 10 s is kept in the client, which S6 should use. `socket-route.ts` needed no change. Unit tests run (`hub-presence.test.ts`, `presence-client.test.ts`, codec tests); `presence-leak.int.test.ts` written, **not run**.

**After review (2026-12-30).** Merge: see S2. Presence: re-checks only when a delivery changes groups or deletion, one query per subject, one running and one waiting; a failed check is retried and holds the subject's lists; at most 20 connections per user; the client drops a list when the row goes.

**After re-review (2026-12-30).** Merge: list items both added at one place are kept; a block moved by one and edited or deleted by the other, or moved to two places, is a conflict (counted by text block, not aligned). Presence: the leak test connects at the log head; what was seen of a subject is forgotten whenever nobody is on it; at most 3 checks at once, each in a transaction with a 2 s statement timeout (`presenceAccess` now takes the pool); the client leaves and announces again when its row goes, so an archived page gets its list back.

**S4 (2026-12-30).** `features/content/content-saver.ts` (`ContentSaver` with a `ContentAdapter`; moved first with its tests green), `features/issues/description-adapter.ts`, `ConflictBanner` and `MergeDialog` in `@surface/ui`, the command `content:review-merge`, the detached-page toast, and a `beforeunload` warning while text is unsent. A merged document reaches the editor through the handle's `show(doc)`; `showValue` now patches only the parts that differ and keeps every outside change out of the undo history (and empties the history when the content changes, E-7). In "Both" the dialog lists each block with its side and "Leave out", so a block shown twice can be removed before saving. **Only adapters with `valid` merge:** the project overview keeps the old two-button behaviour until S5. When the row leaves the replica the banner goes, the text is reported once as not saved and stays in memory. A save made on a predicted base is never merged automatically. **Not built:** the file renames before a merge (SPEC-045 E-8), stories for the two components. Unit tests run (content saver, description page, show-value, merge dialog).

**S6, issue pages only (2026-12-30).** `PresenceAvatars` and `EditingNotice` with stories; `features/content/usePagePresence.tsx`; wired into the issue page (avatars, notice, `changed()` on each edit) and the peek (avatars). **Not built:** the project page (after S5) and the document page. `presence-ui.test.tsx` run; the stories weren't built or viewed. Checked by hand with two signed-in people in Chrome, light and dark: different paragraphs, one paragraph (banner, dialog), one offline, one leaving. Archiving, losing access and reloading weren't checked by hand. Not run: full suites, `pnpm check`, Postgres, e2e, perf.

**After the S4/S6 review (2026-12-30).** Every description refusal or loss offers **Copy text** (SPEC-045 §4.3 item 7, E-6): the saver reports its own refusals with the text (the shell is told not to), notices from the issue's row that it was archived, deleted or moved away, and the shell's report after a reload offers it for any reason. A clean but too-long merge offers one side or the other. The issue page no longer renders again on presence changes. Stories added for `ConflictBanner` and `MergeDialog`. Undo (2026-12-30, second review): an outside change that alters the content empties the history (`undo-redo.ts` wraps the history plugin, so the browser's `historyUndo` finds it empty too), in place of the earlier marks and put-back, which could still lose or repeat words. Property test `undo-outside.prop.test.ts`. Lost access: the issue page drops the row it kept for good on the server's `NOT_FOUND`, and at once when a private team leaves the replica (a public team's row that is only unloaded stays). After a resync the saver waits for the issue's team to be loaded before it says the text wasn't saved.

With mentions merged (2026-12-30): a version this app can't read is never merged or written over (SPEC-045 §4.3 item 8), and the editor handle's `show` leaves it out. Checked by hand with two people: undo next to their words, a dead-key accent across a remote change, the banner and dialog, offline then reload, delete and lost access while typing.

**Access ends (2026-12-30, after S4).** Three places kept private text on screen: peek's server description, the tab title during a resync, and the issue page's kept row after a `D`. `app/replica-reload.ts` is the one signal that the replica was reloaded; anything that holds a server answer drops it there.
