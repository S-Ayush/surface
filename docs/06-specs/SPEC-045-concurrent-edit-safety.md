# SPEC-045: Concurrent-edit safety

Status: **Draft** · Milestone: **M4** · Date: 2026-12-30 · Covers: FR-COL-10, and the open part of SPEC-033 AC-9 (live project overview) · Plan: [PLAN-045](../07-plans/PLAN-045-concurrent-edit-safety.md)

Depends on: SPEC-011 (content loading, `baseVersion`), SPEC-012 §3.4 and D31 (the description save controller), SPEC-013 (editor schema), SPEC-033 (project overview). SPEC-043 (documents) builds on this spec.

## 1. Problem & goal

Two people sometimes edit the same text. Today the second one to save an issue description gets a banner that offers only "Copy my text" and "Discard and reload", nobody sees that someone else is typing, and a project overview is a plain text box that isn't live at all. This spec shows who is here and who is editing, merges edits that don't touch, and asks when they do. No text is lost without the user choosing it.

## 2. Scope / non-scope

In: presence on issues, projects and documents; the same live, autosaving editor for issue descriptions, project overviews and document bodies; automatic merge; the conflict banner and review dialog; `/sync/content` for any content parent.

Out: co-editing, cursors and typing previews (FR-COL-09, v2); version history (v2); presence in lists, on comments or in templates; merge for comments, which keep SPEC-013's behaviour; an online/offline status for people.

## 3. User flows

1. **See who is here.** While an issue, project or document page is open, the avatars of others viewing it show in its header. Under the text it says "Leo is editing" while Leo types.
2. **Edits that don't touch.** Ana changes the first paragraph while Leo changes a list item further down. Both saves succeed. The second one is merged and saved without a question; the editor shows both changes, and the caret stays in place.
3. **Edits that touch.** Both changed the same paragraph. The second person sees a banner over the text: "Someone else changed this while you were editing." with **Review and merge**, **Overwrite** and **Discard mine**. Their text stays in the editor and nothing is saved until they choose.
   - **Review and merge** opens a dialog with one row per place where both changed the text: Theirs, Mine or **Both** (the default: theirs, then mine), and a preview of the result. **Save merged** (`Mod+Enter`) saves it.
   - **Overwrite** saves the user's text over the newer one. The toast "You replaced the other version" has the action **Copy their version**.
   - **Discard mine** shows the newer text. Its toast has **Copy my text**.
4. **Project overview.** It is an editor on the project page. It saves by itself, updates live, and works offline once opened.

## 4. Behaviour

### 4.1 Save controller

The issue description's `DescriptionSaver` becomes a shared `ContentSaver` with one adapter per kind. Everything in SPEC-012 §3.4 item 3 and D31 stays: 2 s idle, blur, `Mod+Enter`, page hide, one save in flight, never on a predicted version, and it outlives the page until its text is sent.

| Kind | Content model, field | Operation | Stale message constant |
|---|---|---|---|
| issue | `IssueContent.description` | `issue.updateDescription` | `DESCRIPTION_MESSAGES.stale` (existing) |
| project | `ProjectContent.overview` | `project.updateOverview` | `PROJECT_MESSAGES.staleOverview` |
| document | `DocumentContent.body` | `document.updateBody` | `DOCUMENT_MESSAGES.stale` |

The adapter tells a stale-version `CONFLICT` from any other by its message constant, as `descriptionSendResult` does now. Any other refusal is unchanged.

### 4.2 Merge

`mergeDocs(base, mine, theirs)` in `packages/domain/src/doc-merge.ts` is pure and returns `{ kind: 'clean', doc }` or `{ kind: 'conflict', parts }`.

- Documents are compared as lists of top-level blocks. Two blocks are equal when `sameDocJson` says so.
*Rules below changed 2026-12-30, after review found merges that repeated or hid text.*

- The changes base → mine and base → theirs are computed with a longest-common-subsequence diff over blocks. A change covers a range of base blocks; an insertion covers the empty range at its position. Neighbouring blocks changed together are one change, because text may have moved between them.
- Two changes collide when their ranges overlap, when both insert at one point, or when one inserts right beside a change that also adds blocks. Changes that don't collide are both applied. The same change on both sides counts once.
- **List items added at one place** (changed 2026-12-30). When both sides only added items at the same point of one list (bullet, numbered, task), both are kept without a question: theirs first, then mine (AC-2). A run of identical items both additions start with is listed once; blank items all stay. Any other item in common makes the list a conflict, since listing it once would drop or reorder one side's. This applies to the lists directly in the document. Paragraphs added at one place stay a conflict (E-4).
- A stretch both sides changed, where base, mine and theirs are equally long, is merged block by block: a block only one side changed is taken from it. When both changed one block and all three are the **same kind of list** (`bulletList`, `orderedList`, `taskList`) with equal attributes, the merge runs again on its items. So two people ticking different checklist items don't conflict.
- Anything else is a conflict part `{ base, mine, theirs }` between merged stretches. It holds the whole stretch, so no choice drops text the dialog didn't show.
- **Moved and rewritten** (changed 2026-12-30). A block moved and edited can't be told from one removed and another added. So when both sides removed one text (more of it than they added in common) and each added text the other didn't, the merge is a conflict.
- **Nothing comes back or doubles** (changed 2026-12-30). A clean result holds each non-blank text block, at any depth, at most as often as the two edits leave of it: what the base had, plus what each side added, less what each side removed (what both removed counts once). So the same line added by both in different places stays, while a block one side moved and the other edited or deleted, or one both moved to different places (another list or another parent item included), makes the merge a conflict (for one list, the list is the conflict; otherwise everything between the parts all three agree on at both ends).
- `resolveMerge(parts, choices)` builds the document for the dialog. "Both" is theirs, then what mine holds beyond it: a block theirs already has isn't repeated, blank paragraphs are all kept, and two lists of one kind become one list with each item once.
- A document with more than 2,000 blocks isn't diffed, and a list with more than 2,000 items isn't merged item by item: it is one conflict part.
- Before it is saved, the result must pass the editor schema and the kind's size limit. Otherwise it is treated as a conflict and the dialog says why.

The base is the document the user's text started from, which the saver already holds.

### 4.3 When a save conflicts

1. The saver waits until the replica holds the newer version, then merges.
2. **Clean:** the merged text goes into the editor as the smallest replacing steps, keeping the selection and **outside the undo history** (`addToHistory: false`; so is every other change that arrives from outside), which is emptied when the content changes (E-7), and is saved against the newer version. After **3** automatic merges in a row without a confirmed save, the banner shows instead.
3. **Conflict:** the banner shows. If a newer version arrives while the banner or dialog is open, the parts are computed again; choices for unchanged parts are kept.
4. **Overwrite** sends the user's text with the newest version. If that conflicts again, the banner comes back.
5. **Remote save while the user has unsaved text:** the text stays, as today. The saver doesn't merge until its own save conflicts.
6. **The page was closed:** a clean merge is saved silently. A conflict keeps the text in the saver and shows the toast "Your changes to ENG-42 conflict with someone else's." with **Review**, which opens the page with the banner up.
7. **The tab was reloaded** before a queued save was refused: the base text is gone, so nothing can be merged. The refusal toast offers **Copy text**, whatever the reason (changed 2026-12-30).

8. **The other version is from a newer app** (SPEC-041 §4.5; added 2026-12-30): nothing is merged. The banner says it was changed by a newer version and to reload, and offers only **Copy my text** and **Discard**, since **Overwrite** or a saved merge would destroy what it holds.

### 4.4 Project overview

- `project.create` already writes `ProjectContent` at version 1. The page reads it from the replica through `/sync/content` (§5.1).
- `project.updateOverview` keeps its input and output. It gains `contentParent`, an `optimistic`, the constant message, and claims inline files for the project (the `project` owner of SPEC-043 §4.2).
- The textarea, "Edit overview" and "Save overview" go away.
- A deleted project's overview is read-only.

## 5. Sync & permissions

### 5.1 `/sync/content` for any parent

- `parents` accepts `issue:<uuid>`, `project:<uuid>` and `document:<uuid>`, 1–50, mixed. One map from kind to model (`issue` → `Issue`, `project` → `Project`, `document` → `Document`) lives in `packages/sync-protocol`. A kind whose model isn't registered yet answers as an unknown parent.
- The server filters each kind's parent table by `sync_groups && visibleGroups(actor)`, reads the content models whose `parent` is that model, and applies the byte budget across kinds in request order. Unknown and invisible parents are left out, as now.
- The client finds a parent's kind from the pool row that holds its id. The team-subscription rule applies to issues only: projects and documents travel in home groups.
- An `I` of a Project or Document hydrates it, because creation writes the parent row before its content.
- When a row's groups widen (a private project made public), the content row is written again in the same transaction, after its parent.
- Refusal messages name the parent: "Couldn't load this project. Try again."

### 5.2 Presence protocol

Presence is never stored and never in `sync_log`.

**Client → server:** `{"t":"presence","subject":"issue:<uuid>","state":"viewing"|"editing"|"left"}`. The subject uses the kinds of §5.1.
**Server → client:** `{"t":"presence","subject":"issue:<uuid>","users":[{"id":"<uuid>","state":"viewing"|"editing"}]}`: everyone there except the receiving user.

- A connection has **one subject at a time**. A new subject replaces the old one; `left` clears it.
- The client sends `viewing` when the page opens and the tab is visible, `editing` at the first change and until 10 s after the last one, and `left` when the page closes or the tab is hidden. It repeats its state every 30 s and after each reconnect. Peek counts as viewing.
- **Admission.** On every message the hub reads from the database whether the user can see the subject now (its `sync_groups` against the user's current visible groups, and not deleted). Unknown, invisible and deleted subjects are ignored alike, with no answer.
- The server sends the list to every connection on the subject when it changes, and to a new one at once. A user in several tabs appears once; `editing` wins.
- An entry ends on `left`, a new subject, socket close, a resync, or 75 s without a message.
- **Losing access.** When a delivery changes the subject row's groups or deletes it, the hub checks access again for every connection on it, in one query, before it sends more presence about it; other edits can't change who sees it. One re-check runs and at most one waits. A revoked session closes its socket, which ends its presence. A deactivated user is never admitted. *(Changed 2026-12-30.)*
- **A check that fails or takes over 5 s** decides nothing: nobody joins by it and nobody is dropped by it. After a change, nothing is sent about the subject until a check succeeds; it is retried after 1 s, doubling to 30 s. *(Added 2026-12-30.)*
- **The pool is shared.** At most 3 checks run at once in the process (the pool holds 10 connections), each under a 2 s statement timeout. A check waiting for its turn counts against its 5 s. *(Added 2026-12-30.)*
- **The viewer's list.** When the replica stops holding the subject of the open page, the client drops the list, sends `left` and announces the page again. Who can still see the subject (it was archived) gets a new list; the server answers nobody else. *(Added 2026-12-30.)*
- **Limits.** Presence doesn't use the subscription queue. A connection holds at most one waiting presence message, the newest. Lists go out at most once a second per subject. A list names at most 50 people. One user is present through at most 20 connections.
- Presence is per server process. If the web role runs in several processes, each shows only its own connections. Conflict detection doesn't depend on it.
- The server sends presence only to a connection that sent some, so a client without it is unaffected.

### 5.3 Leak rules

1. A non-member gets no `presence` for a private team's issue, a private project or its documents, and sees no difference between that and an unknown id.
2. A member who loses access gets nothing after the change, and disappears from the others' lists.
3. An issue moved to a private team stops presence for those who can't see it before the next list goes out.
4. `/sync/content` with `project:` or `document:` parents gives a non-member exactly the answer for unknown ids. API keys stay refused.
5. No log line holds a subject together with a user's name.

## 6. API

No new operations and no events. `issue.updateDescription`, `project.updateOverview` and `document.updateBody` keep `baseVersion`, and API and MCP callers still get `CONFLICT`: they read again and retry. The server never merges.

## 7. UI

- **`PresenceAvatars`** (`packages/ui`): up to 4 avatars of 20 px, then "+n", in the page header before the star. An editing person has an accent ring. The tooltip says "Leo, editing".
- **`EditingNotice`** under the text: "Leo is editing", "Leo and Ana are editing", "Leo and 2 others are editing". Muted, with a fixed height so nothing jumps, in an `aria-live="polite"` region that announces a person once.
- While text is unsent, closing or reloading the tab asks the browser to confirm (added 2026-12-30).
- **`ConflictBanner`**, `role="alert"`, replaces the two-button banner on descriptions. Buttons in the order of §3.
- **`MergeDialog`**: modal. The parts in document order with a little unchanged text around each. Each part is a radio group (Theirs, Mine, Both), used with the arrow keys. `Mod+Enter` saves, `Esc` returns to the banner with nothing changed. Under "Both", each block is listed with its side and can be left out, so a block that shows twice is fixed before saving (added 2026-12-30).
- No new shortcuts. "Review and merge" is in `Mod+K` while a banner is up.
- Offline: presence disappears and editing goes on.

## 8. Edge cases

- **E-1** The same user edits in two tabs: no presence for oneself, but the merge works the same.
- **E-2** Both make the identical change: clean, saved once.
- **E-3** One deletes a paragraph the other edits: a conflict part with an empty side, shown as "Deleted".
- **E-4** Both add a paragraph at the same place: a conflict part, "Both" by default. Both add an item at the same place in one list: no question, both kept, theirs first (unless the additions share an item other than at their start) (changed 2026-12-30).
- **E-5** An hour offline, then many conflicts: one banner and one dialog with every part.
- **E-6** The issue or document is deleted or archived, or access to it is lost, while text is unsent, with or without the banner: a toast says it wasn't saved and offers **Copy text**, and the banner goes (changed 2026-12-30). Every toast that offers typed text stays until it is used or dismissed; a failed copy raises it again, and closing the tab asks first. *Added 2026-12-30:* when access ends, nothing private stays on screen: the issue page (SPEC-012 E3), its tab title during a resync, and whatever the server answered for issues the replica doesn't hold (peek, the read-only page, search results, another member's profile, followed, favorite, Inbox and mention titles) are dropped when the replica is reloaded. A public team the client isn't subscribed to sends nothing when an issue leaves the viewer's sight, so an answer already on screen stays until it is asked again.
- **E-7** After someone else’s change to the text is merged in, or arrives any other way, your earlier typing can no longer be undone or redone; what you type after it can. So undo and redo (`Mod+Z`, and the browser’s own Undo) never remove or repeat the other person’s words, or yours. A change of only a file’s id, and the echo of your own save, keep the history (changed 2026-12-30).
- **E-8** The other person changed a file reference and mine is the stored copy's id: SPEC-012's file renames run before the merge, so ids alone never conflict.
- **E-9** The tab crashes: its presence ends after at most 75 s.
- **E-10** The hub restarts: clients send their state again on reconnect.
- **E-11** The overview is saved while the project is made public: both write the project row under its lock. The save keeps the new groups.

## 9. Acceptance criteria

- **AC-1** Two people on the same issue, project or document see each other, and "is editing" appears within 2 s of typing and goes within 15 s of stopping.
- **AC-2** Edits to different blocks, or different items of one list, both survive without a question.
- **AC-3** Property test of `mergeDocs`: merging with an unchanged side gives the other side; swapping sides gives the same clean result; a clean result holds every block either side added; every result is a valid document.
- **AC-4** Edits to the same block show the banner, and nothing is saved until the user chooses.
- **AC-5** Review and merge, Overwrite and Discard mine do what §3 says, and each way of losing text offers to copy it.
- **AC-6** Text typed after a save started, or left when the page closed, is never dropped silently (§4.3 items 5–7).
- **AC-7** The project overview loads on demand, is live in another tab, saves by itself, works offline once opened, and refuses a stale save (this completes SPEC-033 AC-9).
- **AC-8** `/sync/content` serves the three kinds, mixed, in one snapshot and within the byte budget; an issue-only request answers as before.
- **AC-9** The leak rules of §5.3 hold.
- **AC-10** A malformed presence message closes the socket with 1008 like any other; a flood of valid ones does no more than one access check at a time per connection.
- **AC-11** The banner and dialog work by keyboard alone, and a person who starts editing is announced once.

## 10. Metrics / perf budget

`mergeDocs` on three 200 KB documents < 50 ms (deep tier). Presence reaches others in < 200 ms at p95. 50 people on one page cost at most one list per second each. New gauge: `surface_sync_presence_subjects`.

## 11. Open questions

None need the user. The choices made here are in Decisions.

## 12. Changes to other docs (not applied)

| Doc | Change | ADR |
|---|---|---|
| sync-protocol §4.2 | The three parent kinds; hydration step 6 for any parent; the subscription rule for issues only | No |
| sync-protocol §4.3 | The messages of §5.2: `users` holds objects with a state, and `left` is added | No |
| sync-protocol §5 conflict table | Merge instead of "Copy my text" and "Discard and reload" | No |
| SPEC-011 Q4 / D17, SPEC-012 §3.4 item 3, AC-12, E5 | The new banner and automatic merge for descriptions | No |
| SPEC-033 §7, AC-9, PLAN-033 "Not built" | The overview is live and edited in place | No |
| SPEC-002 §2 | `presence` is built | No |
| permissions §5 | The leak items of §5.3 | No |
| design-system | The four components of §7 | No |
| glossary | **Presence**, **Conflict part** | No |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-30 | Edits that don't touch merge without a question. Linear co-edits, so its users never see a conflict; this is the closest v1 can get without a CRDT |
| D2 | 2026-12-30 | The client merges and the server only checks versions, so there is one writer rule for the web, API and MCP |
| D3 | 2026-12-30 | Viewers are shown as well as editors, as in Linear, and because a viewer must register to hear about editors anyway |
| D4 | 2026-12-30 | One subject per connection. A tab shows one page at a time |
| D5 | 2026-12-30 | The banner says "someone", not a name: content rows don't record who saved them |
