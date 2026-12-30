# PLAN-041: Mentions and references

Implements: [SPEC-041](../06-specs/SPEC-041-mentions.md) · Status: **In progress** (S1–S4 built, in review) · Date: 2026-12-30 · Milestone: **M4**

Prerequisites on main: the editor (PLAN-013), `issue.lookup` (PLAN-040 S4) for S4, the fan-out (PLAN-040 S2, S3) for S6. The testing hold applies.

## Slices

```
S1 ─┬─ S2 ─┬─ S5 ─ S6
    ├─ S3 ─┤
    └─ S4 ─┘
```

S2, S3 and S4 run in parallel after S1.

### S1: The mention node · M · **DOC_SCHEMA_VERSION 2, no database migration** · ✅ Done 2026-12-30
The node with its four kinds in the schema, `validateDoc`, `normalizeShape`, `docToText(doc, label?)`, `docHasContent`, Markdown both ways with a label resolver, `newUserMentions`, `docMentions` (every kind and id), and a plain fallback in `DocView`. Round-trip property test. The version bump and its snapshot. Needs: nothing.
Owns: `packages/editor/src/schema/*` (new `mentions.ts`), `packages/domain/src/doc.ts`, the fallback in `packages/editor/src/DocView.tsx`.
Note: this slice holds everything the document format needs, so no later slice changes the schema. `kind: 'document'` is valid from here on, before the feature exists.

**As built (2026-12-30).** The node, `validateDoc` (marks on a mention are dropped, not refused), `normalize`, `docToText(doc, label?)`, `docHasContent`, Markdown both ways, `newUserMentions(before, after, isKnown?)`, `docMentions` and the fallback in `DocView` (no link, "Unknown user" or "Inaccessible …") are built. `DOC_SCHEMA_VERSION` is 2 with no database migration and no new ADR; the `schemaHash` pins changed. The node isn't selectable, so the arrow keys pass it in one step. Seams for S4: `docToMarkdown(doc, label?)` and `DocView` have no resolver from the web yet, so "Copy as Markdown" and read-mode chips show the fallback labels. S1 to S3 must not be released without S4, and once a mention is saved, rolling back breaks old code on that document.

### S2: Server: events, Markdown input, labels · M · ✅ Done 2026-12-30
`data.mentioned` from issue and comment operations and the project overview; `@handle` and `ENG-42` in Markdown input (`linkMentions`); labels in Markdown outputs, one query per kind; user names in search text; `docHasContent` in place of the empty checks. Needs: S1.
Owns: `apps/server/src/mentions/*` (new), and its calls in `handlers/issues/core.ts`, `issues/access.ts`, `comments/core.ts`, `comments/access.ts`, `projects/index.ts` (overview only) and `projects/core.ts`.
Note: `linkMentions` runs only when the input was a string. It resolves with the actor's visible groups and the key's teams, and never reports what it left as text.

**As built (2026-12-30).** `apps/server/src/mentions/` holds `link.ts` (pure), `text.ts` (search text and `data.mentioned`) and `lookups.ts` (labels and targets, with the actor's groups and key teams). Markdown input is linked in the handlers before any lock, and the size is checked again on the linked document. Deleted issues are neither linked nor labelled; an identifier from before a team move is linked as `IssueRef` resolves it. Document mentions always get the fallback label (no documents table yet, S5). Tests: `link-mentions`, `mention-events`, `comment-core`, `mention-labels` (one query per kind). `mention-leak.int.test.ts` is written and **not run** (it needs Postgres), so no leak claim about stored rows, `/api/ops`, MCP, replay or a moved issue has been executed; nor has the full gate. After review (2026-12-30): the work of linking is bounded (SPEC-041 §4.3), lists go to Postgres as one array parameter, a plain `@ana` round-trips as text (identifiers are written as typed) (`packages/domain/src/mention-text.ts` holds the one rule both sides use), and the web sends a comment that holds only a mention. Until S4, the web shows the fallback for a mention that Markdown input made.

### S3: Editor: the `@` list, typed identifiers, paste · L · ✅ Done 2026-12-30
The mention suggestion on `suggestion.ts` (register its name in `isSuggestionOpen`), identifier input rule, pasted Surface addresses, clipboard HTML, keyboard steps. The editor takes a `mentions` provider (search and resolve) as a prop and imports nothing from the app. Stories. Needs: S1.
Owns: `packages/editor/src/mention/*` (new), `suggestion.ts`, `paste.ts`, `extensions.web.ts`, `keymap.ts`, one prop in `RichTextEditor.tsx`.

**As built (2026-12-30).** `packages/editor/src/mention/` holds the provider type (`search`, `resolve`, `findIssue`), the trigger and sections, `MentionList` (flips above the cursor near the bottom), typed identifiers and pasted addresses (two history steps, so one undo gives the text back), `Backspace`, and the removal of marks from chips. `RichTextEditor` takes `mentions`; chips and the clipboard carry `resolve()`'s label. Differences from the text above: an address with a query or a fragment stays an address. After review (2026-12-30): the `@` query may hold spaces, and a block with chips keeps their labels when it becomes a code block (`/code`, the shortcut, a typed fence, joining it onto one). The `provider.search` contract: people by display name then name, issues and projects by title, nothing closes the list. **Not built here:** no app code passes `mentions` yet, so the running app has no `@` list until S4. S4 also has to make chips live (they are labelled when drawn) and give them their status icon and styles. The story is added; Storybook and the axe check were not run, and the `@` list was looked at in the running app only before the review changes. **For S4:** `Peek.tsx` calls `docToText` with no resolver, so mentions vanish from the peek; pass one. **Old tabs (decided and built 2026-12-30, SPEC-041 §4.5):** the web sends its document schema version (header, and `docVersion` on queued mutations), and the server refuses a signed-in write over text that version can't show, for descriptions, comments, drafts and overviews. A document the editor can't read is shown read-only. `OUTDATED_TEXT_MESSAGE` is in `@surface/domain`; a new node type goes into `NODE_ADDED_IN` (`domain/src/doc.ts`). Tests: `old-client.test.ts`, `doc-version-routes.test.ts`, `unreadable.test.tsx`, `queue.test.ts`, `app-http.test.ts`, `locked-refusal.test.ts`.

### S4: Web: live chips and the provider · M · ✅ Done 2026-12-30
`MentionChip`, the resolver (replica first, else batched `issue.lookup`), the provider with People, Issues and Projects, private-team filtering of people, and the chips in `DocView`, node views and peek. Needs: S1, PLAN-040 S4.
Owns: `apps/web/src/features/mentions/*` (new), `packages/editor/src/DocView.tsx` (a `renderMention` prop), `features/comments/editor-host.tsx`, the resolver argument in `Peek.tsx`, `CommentsSection.tsx`, `copy-actions.ts`.

**As built (2026-12-30).** `apps/web/src/features/mentions/` holds `MentionResolver` (one per store; replica first, else one `issue.lookup` per 50 ms, up to 100 ids a call, asked again on window focus), `MentionChip`, the provider and the hooks. `DocView` takes `renderMention`; `MentionProvider` gained `render`, which fills the editor's chips through portals (`ChipStore`, `ChipPortals`). **Not TipTap's React node view:** it renders with `flushSync` inside the transaction, which in a real browser flushed the pending `value` and took a typed identifier's chip back out, losing the next key. jsdom doesn't reproduce it. `CommentEditor` takes `mentionScope`, so text in a private team offers only its members. Copy as Markdown names chips as they read; an issue address prefilled into a URL keeps the fallback labels, so no title goes into a link. Needs `issue.lookup` (PLAN-040 S4). **Looked at** in Chrome, both themes: editor, `@` list, comment, description, peek, a deleted issue, a made-up project, a deactivated person. Private teams can't be made yet, so "an issue you can't see" was a deleted one. Storybook and axe were not run. `mention-leak.int.test.ts` was **not run**.

#### S4 review fixes (2026-12-30)

- A chip copied from read mode pastes as the chip: `DocView`'s wrapper carries `data-type`, `data-kind` and `data-id`.
- A chip in a description or overview opens on click (`Cmd`/`Ctrl` for a new tab) and by `Alt+Enter` (`MentionProvider.open`; SPEC-041 §7).
- The resolver forgets looked-up issues when a team leaves the replica, and drops answers still on their way.
- Linking keeps the formatting beside `\@ana`; `Enter`/`Tab` never picks from the earlier query's list.
- ESLint refuses TipTap's React renderers and `flushSync` in `packages/editor/src`.
- `mention-leak.int.test.ts` now runs (23 tests, run once on Testcontainers) and covers `issue.lookup` and `/sync/content`.

### S5: Documents · S
Document chips and the Documents section of the list; `data.mentioned` from `document.create` and `document.updateBody`. Needs: S2, S3, S4, PLAN-043 S3 and S4.
Owns: the document lines in `features/mentions/*` and `handlers/documents/*`.

### S6: Leak sweep, close-out · S
`mention-leak.int.test.ts`, mentions in the sync simulation's document generator, the docs edits of SPEC-041 §12, "As built" notes. Needs: S2, S4, PLAN-040 S2 and S3. S5's cases are added with S5 if it merges later.

## Shared-file hot spots

| File | Slices | Rule |
|---|---|---|
| `packages/editor/src/DocView.tsx` | S1, S4 | S4 after S1 |
| `packages/editor/src/RichTextEditor.tsx` | S3, PLAN-045 S4 | S3 adds one prop |
| `handlers/issues/core.ts`, `comments/core.ts` | S2, PLAN-042 S2, PLAN-043 S2 | S2 touches the emits, the empty checks and the text conversion only |
| `ops/project.ts`, `handlers/projects/index.ts` | S2, PLAN-045 S5 | S2 adds one field to one emit |
| `DOC_SCHEMA_VERSION` | S1 only | Any other M4 schema change goes into S1's version 2 before release |

## Migration & rollback

No table changes. The version bump makes every client reload once. **Rolling back after mentions were saved breaks old code on those documents** (an unknown node), so S1 must be released, and kept, with the rest.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-11 | `mention-suggestion.test.ts`, `mention-input.test.ts`, `mention-paste.test.ts` |
| AC-2, E-4, E-5, E-8 | `mention-chip.test.tsx`, `mention-resolver.test.ts` |
| AC-3, E-1, E-3, E-9 | `new-user-mentions.prop.test.ts`, `mention-events.test.ts`, `notification-recipients.test.ts` (PLAN-040) |
| AC-4, AC-5, E-10 | `mention-leak.int.test.ts` (canary identifier, title and project name; private, deleted and made-up ids compared) |
| AC-6, AC-10, E-7 | `mention-schema.test.ts` |
| AC-7 | `markdown-mentions.prop.test.ts` |
| AC-8, E-6 | `link-mentions.test.ts`; the invisible identifier in `mention-leak.int.test.ts` |
| AC-9 | `comment-core.test.ts` |
| E-2 | `mention-events.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| A label sneaks into stored JSON or search text | The schema has no such attribute; AC-6 checks stored rows; the leak test searches with a canary |
| Label lookups slow lists of comments | One query per kind and response, with a test that counts queries |
