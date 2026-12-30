# SPEC-043: Documents, project resources and the team home page

Status: **Draft** · Milestone: **M4** · Date: 2026-12-30 · Covers: FR-COL-06, FR-PROJ-05, FR-TEAM-07, the document parts of FR-NAV-04 and FR-NAV-08 · Plan: [PLAN-043](../07-plans/PLAN-043-documents.md)

Depends on: [SPEC-045](SPEC-045-concurrent-edit-safety.md) (content loading for any parent, the shared editor save controller, presence), SPEC-033 (project visibility), SPEC-014 (files), SPEC-021 (favorites), SPEC-023 (search). Mentions of documents are SPEC-041, and notifications about them SPEC-040. Both specs leave the document parts to this one: §6.1.

## 1. Problem & goal

Decisions, runbooks and project briefs have no home in Surface, so they live in another tool. A document is a rich-text page that belongs to the workspace, a team or a project, opens as fast as an issue, and shows up where the work is: in the project's resources and on the team's home page.

## 2. Scope / non-scope

In: documents at three scopes, the document page, the documents list, delete and 30-day restore, links on projects and teams, project resources, the team home page, documents in favorites, server search and `Mod+K`.

Out:
- Document templates, version history, co-editing (v2: FR-COL-08, FR-ISS-14, FR-COL-09).
- Comments, reactions and subscriptions on documents, private "My documents", nested pages, public sharing. Linear has them; no PRD row asks for them.
- Moving a document to another scope, manual ordering of resources, pinning a project's resources on a team home. Not needed by the PRD rows (D5, D6).
- Documents on issues and initiatives.

## 3. User flows

1. **Create.** "New document" in `Mod+K`, or `+` on the Documents page, a team's Documents tab, a team home or a project's Resources. The scope is the place it was created from; from `Mod+K`, the open project, else the current team, else the workspace. The document is created at once with an empty title, its page opens and focus is in the title.
2. **Write.** Title, icon and body save by themselves, like an issue's description (SPEC-012 §3.4, SPEC-045 §3). `Enter` or `↓` in the title moves to the body.
3. **Project resources.** The project's Overview has a **Resources** row with its documents and links. `+` offers "New document" and "Add link…" (URL, optional title). Click opens a document in Surface or a link in a new tab.
4. **Team home.** `/team/:key` opens on **Overview**: pinned documents, team links, shortcuts to the team's pages, and members. The **Documents** tab lists the team's documents and creates them. The **Members** tab lists the members. "Pin to team home" is in a team document's ⋯ menu.
5. **Find.** `O` `D` or `d ` in `Mod+K` finds a document by title, offline too. The Search page's Documents tab also finds words in the body.
6. **Delete.** "Delete document…" asks once. The document goes to **Documents → Recently deleted** for 30 days. The toast has Undo.

## 4. Domain changes

### 4.1 Synced models

| Model | Load | Fields |
|---|---|---|
| `Document` | eager | `id`, `title` (0–255, trimmed; empty shows as "Untitled"), `icon?` (as `CustomView.icon`), `color` (`COLOR_HUES`, default `gray`), `teamId?`, `projectId?`, `pinnedAt?`, `creatorId`, `updatedById`, `deletedAt?`, `deletedById?`, `groups`, `createdAt`, `updatedAt` |
| `DocumentContent` | content, parent `Document` | `id` = `documentId`, `documentId`, `body` (editor JSON, ≤ 200 KB, `EMPTY_DOC` when empty), `version` (1 at creation, +1 per save), `createdAt`, `updatedAt` |
| `ResourceLink` | eager | `id`, `teamId?`, `projectId?`, `url` (the rules of `AttachmentUrl`, SPEC-014), `title` (1–255; the address without `https://` when none is given), `creatorId`, `groups`, `createdAt`, `updatedAt` |

Refs: Document → Team, Project, User (creator, updatedBy, deletedBy); ResourceLink → Team, Project, User. Indexes on `teamId` and `projectId`.

Rules:
- **INV-22:** a Document has at most one of `teamId` and `projectId`. Neither means the workspace. A database check enforces it.
- A ResourceLink has **exactly one** of `teamId` and `projectId` (check). At most 100 links per parent.
- `teamId` and `projectId` never change after creation.
- `pinnedAt` is set only on a team document (check).
- Every content save also writes the Document row (`updatedAt`, `updatedById`), so lists show "Edited 2h ago".
- Lists of resources are ordered by `createdAt`, then `id`: documents first, then links. Pinned documents are ordered by `pinnedAt`.

### 4.2 Server-only storage

- `document_search_text (document_id PK, body_text, search_vector generated)`, the same generated column and GIN index as `issue_search_text` (PLAN-023 S6a), plus a title index as `issues_title_tsv_idx`. Written in the saving transaction. Never synced.
- **Files.** `files` gains `document_id?` and `project_id?` (both `RESTRICT`), with a check that at most one of `issue_id`, `document_id`, `project_id` is set. An inline file is then owned by an issue, a document or a project (overview, used by SPEC-045). **Every place that reads "unclaimed" as `issue_id IS NULL` must read it as all three null**: the partial index `files_unclaimed_uploader_idx`, `bytes.ts` (clean-up selection and claim), `store.ts` (own upload, upload caps) and `jobs/files.ts`. Otherwise clean-up deletes the images of a saved document after 24 hours.
- `ClaimTarget` becomes `{ kind: 'issue' | 'document' | 'project', id }`. The table of SPEC-014 §4.3 applies unchanged to each kind.
- A file owned by a document or project is readable by whoever can see that row, by the same rule for deleted ones as for a deleted issue. Its API key narrowing is §5.3's.

### 4.3 Lifecycle

Live → Deleted (restorable for 720 hours) → Purged, as for projects. A deleted document is read-only and hidden from every list, search and favorite. A **deleted project** hides its documents and links without changing them, so restoring it brings them back; a document deleted on its own stays deleted.

Purge order for a document: favorites of it, its search text, its files under the byte protocol (SPEC-014 §4.5), `DocumentContent`, then the Document. All synced deletes are logged: ADR-0022 covers issue content only. Purging a project purges its documents, deleted or not, and its links first, and releases the overview's files.

**Lock order:** project or team row → Document row → content row. A document of a deleted project can't be created, edited or restored: `CONFLICT` "This project is deleted. Restore it first." *Settled 2026-12-30 (PLAN-043 S3):* `document.get`, and changing or removing a link, answer the same `CONFLICT`; `document.delete` is still allowed.

## 5. Sync & permissions

### 5.1 Sync groups

| Row | Groups |
|---|---|
| Workspace document | `workspace` |
| Team document or link | The team's: `workspace` for a public team, `team:<id>` for a private one |
| Project document or link | The project's own (`projectSyncGroups` of its lead team, ADR-0038) |
| `DocumentContent` | Those of its Document |

When a private project becomes public, `project.addTeam` writes every Document, DocumentContent and ResourceLink of the project again with `repo.update`, so their groups are recomputed, as it does for milestones. The make-public dialog says "The project's name, overview, milestones, documents and links become visible to everyone."

### 5.2 Offline

Titles, links and lists come from the replica. A body never opened on this device shows "Available when online". Title and body edits queue like any mutation. A document can be created offline and given a title. Its body becomes editable once the creation is confirmed, because its `I` packet is what hydrates it (sync-protocol §4.2 step 6); until then the body shows "Available when online".

### 5.3 Who can do what

| Action | Who |
|---|---|
| Read, create, edit, pin, delete, restore a document; add, edit, delete a link | Any active user who can see the parent (permissions §3.4) |
| API key limited by `teamIds` | Team rows: only its teams. Project rows: through a ProjectTeam row of an allowed team (SPEC-033 §5.4). Workspace documents: read only; any write is `FORBIDDEN` (`p.allTeamsKey('change workspace documents')`) |

An unseen document, link, team or project is `NOT_FOUND`, worded as for an unknown id.

### 5.4 Leak rules

Tested with canary titles, bodies and URLs in a private team and in a private project, read by a non-member, by an Admin who isn't a member, and by a key limited to another team:
1. No Document, DocumentContent or ResourceLink by bootstrap, catch-up, deltas or `/sync/content`.
2. `document.get`, `.list`, `.search`, every mutation and `DocumentRef` by id **and by title** give nothing or `NOT_FOUND`. An ambiguous title lists only visible candidates.
3. `document.search`: results, snippets, counts and `pageInfo` never depend on invisible rows.
4. `GET /files/:id` of a file in an invisible document or overview is `404`, as for a missing file. A document that names an invisible file is refused with SPEC-014's one message.
5. Favorites of a document reach only their owner, and `favorite.list` drops a document the owner can no longer see.
6. Events, logs and error messages carry ids, never titles, URLs or bodies.

## 6. API

Domain `document` for all of these. `DocumentRef` is an id or exact title; `ResourceLinkRef` is an id only (new reference type).

| Operation | Input | Output | Notes and errors |
|---|---|---|---|
| `document.list` | `team?`, `project?`, `workspaceOnly?`, `deleted?` (default false), list paging | documents without bodies, with their parent | At most one of the three scopes, else `INVALID_INPUT`. None means every visible document. Newest `updatedAt` first |
| `document.get` | `document` | document, `body {markdown, json}`, `version` | A deleted document is returned, with `deletedAt` |
| `document.search` | `query`, `limit?`, `cursor?` as `issue.search` | hits: document, highlighted title, snippet | Live documents of live projects only. Same matching, ranking, limits and rate bucket as `issue.search` (SPEC-023 §6) |
| `document.create` | `id?`, `title?`, `icon?`, `color?`, `team?` or `project?`, `body?` (Markdown or JSON) | document | Both scopes given: `INVALID_INPUT` "A document belongs to a team or a project, not both." |
| `document.update` | `document`, `title?`, `icon?`, `color?`, `pinned?` | document | `pinned` on a document with no team: `INVALID_INPUT` "Only a team's documents can be pinned." |
| `document.updateBody` | `document`, `baseVersion`, `body` | `document`, `version` | Stale `baseVersion`: `CONFLICT` with `DOCUMENT_MESSAGES.stale`. `contentParent` is the document |
| `document.delete` | `document` | document | Destructive. Deleting twice succeeds |
| `document.restore` | `document` | document | |
| `document.expire` ⚙️ | `document` | outcome | System only: the purge step of `trash-purge`, due checked again under the lock |
| `resourceLink.create` | `id?`, `team` or `project`, `url`, `title?` | link | 101st link: `INVALID_INPUT` "A project or team can have 100 links." |
| `resourceLink.update` | `link`, `url?`, `title?` | link | |
| `resourceLink.delete` | `link` | link | Destructive, permanent |

Everything except `document.updateBody` and `document.expire` has an `optimistic`. Undo: `document.update`, `document.delete` (inverse restore), `document.restore`, `resourceLink.update`, `resourceLink.delete` (inverse create with a fresh id). Editing a deleted document is `CONFLICT` "This document is deleted. Restore it to edit it."

`project.get` gains `documents` and `links`. `favorite.add` and `favorite.remove` accept `{document}`: `Favorite.target` gains `document` with `documentId`, stored, cleaned up and guarded like `project`.

**Events:** `document.created`, `document.updated` (title, icon, pin or body; body saves say `{body: true, version}`), `document.deleted`, `document.restored`, `document.purged`, `resource_link.created`, `resource_link.deleted`. Subject id only.

### 6.1 Joining mentions and notifications

SPEC-041 and SPEC-040 own the design. Documents add only this:
- **Mentions of documents.** The mention node's `kind` gains `document`: `surface:document/<uuid>` in Markdown, a Documents group in the `@` list, a chip with the document's icon and title, and "Inaccessible document" for one the viewer can't see, that is purged or that never existed. A deleted one reads the same. `DOC_SCHEMA_VERSION` rises with it unless both ship in one release.
- **Mentions in documents.** `document.create` and `document.updateBody` put `newUserMentions` in `data.mentioned` of their event.
- **Notifications.** A mention in a document gives the mentioned person a `mentioned` notification with `groupKey` `document:<id>`, only if they can see the document when it is written. Nobody is subscribed: documents have no subscriptions in v1. Purging a document deletes its notifications with logged deletes, and the Inbox hides those of a deleted one.

## 7. UI

| Screen | Route | Contents |
|---|---|---|
| Documents | `/documents` | Every visible live document grouped by Workspace, then each team, then each project: icon, title, "Edited 2h ago", editor's avatar. `+` in the header makes a workspace document, in a group header one in that scope |
| Recently deleted | `/documents/recently-deleted` | Title, scope, who deleted it, when it is purged, Restore |
| Document | `/document/:id` | Breadcrumb (scope › title), presence avatars, star, ⋯. Centred column, max 760 px: icon picker, title, body |
| Project overview | in `/project/:id` | **Resources** between the properties and the overview text |
| Team home | `/team/:key`, `/team/:key/documents`, `/team/:key/members` | Tabs Overview, Documents, Members |

- **Team Overview** sections, in order: Pinned (pinned documents, then team links, `+`), Go to (Issues; Cycles when on; Projects; Views; Triage when the team has it, SPEC-042), Members (up to 10 avatars, then "See all").
- **Sidebar:** "Documents" after Projects. The team's existing Home item stays.
- **Document ⋯ menu, context menu and `Mod+K`:** Add to favorites / Remove favorite, Copy link, Pin to team home / Unpin (team documents), Delete document…. Link menu: Edit link…, Copy link, Remove link.
- **Command menu:** "New document", "Open document…", "Go to documents", a Documents section for typed queries, and the prefix `d `. **Search page:** a Documents tab; All mixes issues and documents once both answers arrive.
- **Shortcuts:** `O` `D` Open document… (leaves the reserved list), `Alt+F` favorites the open document, `Mod+Enter` saves the body now, `Mod+Shift+U` attaches a file in the body. No new chords: Linear documents none.
- **Links** show a generic link icon. No favicon is fetched (architecture rule 5). They open with `rel="noopener noreferrer"`.

| State | Text |
|---|---|
| No documents | "No documents yet. Write one to share context with your team." and New document |
| No resources | "Add documents and links" as a quiet button |
| No pins | "Pin a document or add a link that your team uses often." |
| Body offline | "Available when online" |
| Deleted document opened | Read-only, banner "This document was deleted." with Restore |
| Not found or invisible | The standard not-found page |

## 8. Edge cases

- **E-1** Two documents share a title: `DocumentRef` by title is refused with the visible candidates; `Mod+K` shows both with their scope.
- **E-2** A document is deleted while someone types in it: the save is refused, the text stays in the editor, and Copy text is offered (as SPEC-015 E1).
- **E-3** A project is deleted while its document is open: the page becomes the deleted state and says "This project was deleted."
- **E-4** A document is starred by many people and then purged: each star goes, each `D` only to its owner.
- **E-5** A user leaves a private team with one of its documents open: the page closes with the "lost access" toast of `lostTeamMessage`, and its body leaves the replica.
- **E-6** An image from one document is pasted into another: the server copies the file to the new owner, so deleting either document doesn't break the other.
- **E-7** Document creation and project deletion race: they serialise on the project row, and the document gets `CONFLICT`.
- **E-8** A `javascript:` or `file:` link: refused, with SPEC-014's message.
- **E-9** A new document left with no title and no body stays. It is listed as "Untitled".
- **E-10** A team with a private → public switch (M7): the privacy operation must recompute the groups of its documents, contents and links. An obligation for M7.

## 9. Acceptance criteria

- **AC-1** A document can be created at each of the three scopes, and its title, icon and body edits appear in another tab without a reload.
- **AC-2** INV-22, the link parent rule and the pin rule hold in the operations and in the database.
- **AC-3** §5.4 items 1, 2, 5 and 6 hold for private-team and private-project documents and links.
- **AC-4** Making a private project public delivers its documents, their bodies and its links to everyone; before that a non-member has none of them.
- **AC-5** A body never opened shows "Available when online" offline; one opened before is readable and editable offline.
- **AC-6** Delete hides a document everywhere and restore brings it back with its body and stars. After 30 days the job purges it with its files. Purging a project purges its documents and links.
- **AC-7** A project's Resources lists its documents and links, and both can be added, edited and removed there.
- **AC-8** The team home shows pins, links, shortcuts and members, for a non-member of a public team too.
- **AC-9** Documents can be starred, and appear in the sidebar and in `favorite.list`.
- **AC-10** `document.search` finds a word of the title or body, and §5.4 item 3 holds.
- **AC-11** `Mod+K`, `d ` and `O` `D` find documents by title offline.
- **AC-12** An image in a document or overview survives file clean-up, is visible to exactly those who see its owner (§5.4 item 4), and is released at purge.
- **AC-13** A key limited to some teams can't write workspace documents and reaches only its teams' and their projects' documents.
- **AC-14** Every action of §7 is in `Mod+K`, and every shortcut is in the registry and the `?` overlay.
- **AC-15** A document can be mentioned in any editor, a viewer who can't see it gets "Inaccessible document", and a person mentioned in a document is notified only if they can see it.

## 10. Metrics / perf budget

1,000 documents add < 1 MB to the eager replica. The Documents page renders them in < 100 ms. A held document opens in < 100 ms. `document.search` over 5,000 documents: p95 < 200 ms on the server.

## 11. Open questions

None need the user. The choices made here are in Decisions.

## 12. Changes to other docs (not applied)

| Doc | Change | ADR |
|---|---|---|
| domain-model §4.14 | Replace the Document row with §4.1; add `DocumentContent` and `ResourceLink`; drop `sortOrder` | No |
| domain-model §4.15, §6, §7 | Favorite target `document`; ResourceLink parent invariant; the operations of §6 | No |
| events.md | The events of §6 | No |
| glossary | **Resource**: a document or link of a project or team. **Pinned document** | No |
| permissions §2, §3.4, §3.5, §5, §6 | Groups of §5.1; link rows; key rule for workspace documents; the leak items of §5.4; purge of documents, links and files | No |
| state-machines "Lifecycle" | Documents of a deleted project | No |
| SPEC-014 §4.2, §4.3, §4.6 | Three kinds of inline file owner | Yes: amends ADR-0021 (issue files) |
| ADR-0023 | Its list of stored documents must also name `document_content.body`, `project_content.overview` and `templates.data`, and their search text | Yes: one new ADR superseding ADR-0023's list, shared with SPEC-044 |
| SPEC-040 §4.3, §5; SPEC-041 §2, §4.1, §4.3 | The document kind, event and purge of §6.1 | No |
| SPEC-021 §4.5, SPEC-023 | Document favorite; `document.search`, Documents tab and `d ` as D23 planned | No |
| SPEC-033 §5.2, §6 | Documents and links in the make-public dialog, `project.get` and purge | No |
| shortcuts §3.2, §3.9; command-menu; design-system sidebar | `O` `D`, "Documents" | No |
| sync-protocol §2 | `DocumentContent` and `ResourceLink` in the model table | No |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-30 | A public team's documents sync to everyone (`workspace`), as its cycles and projects do |
| D2 | 2026-12-30 | A document is created at once with an empty title, as in Linear. There is no create dialog |
| D3 | 2026-12-30 | Anyone who can see a team can pin and add links on its home. Linear's docs name no narrower rule |
| D4 | 2026-12-30 | Links are one model for projects and teams. All of a team's links show on its home |
| D5 | 2026-12-30 | No move between scopes. It changes who can read the text, and no PRD row needs it |
| D6 | 2026-12-30 | Resources are in creation order. Manual order can be added later with one column |
