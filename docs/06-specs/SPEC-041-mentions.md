# SPEC-041: Mentions and references

Status: **Review** · Milestone: **M4** · Date: 2026-12-30 · Covers: FR-COL-03 · Plan: [PLAN-041](../07-plans/PLAN-041-mentions.md) · Related: [SPEC-040](SPEC-040-subscriptions-inbox-notifications.md), [SPEC-013](SPEC-013-comments-reactions-editor.md)

## 1. Problem & goal

A description or comment often needs to pull in a person or point at other work. A mention names them once, stays correct when names change, reaches the person's Inbox, and tells people outside a private team nothing.

## 2. Scope / non-scope

In: mentions of people, issues, projects and documents in issue descriptions, comments and replies, project overviews and document bodies; live chips; Markdown for the API and MCP; subscribing and notifying mentioned people.

Out: teams, cycles, dates and groups of people; backlinks ("mentioned in"); automatic relations from a mention; mentions in titles.

## 3. User flows

1. Type `@` in any editor. A list shows People, Issues, Projects and Documents, filtered as you type. `↑` `↓` move, `Enter` or `Tab` picks, `Esc` closes.
2. Type `ENG-42` and a space, or paste the address of a Surface issue: it becomes a chip.
3. A chip shows the current name, title and status. Clicking it opens what it names.
4. The mentioned person gets an Inbox notification and, on an issue, is subscribed to it.

## 4. Domain changes

### 4.1 The node

One new inline atom in the document schema:

```
{ "type": "mention", "attrs": { "kind": "user" | "issue" | "project" | "document", "id": "<uuid, lowercase>" } }
```

- **It stores no label.** A label would copy a private issue's identifier or title into a public comment. Every reader resolves the id with their own access.
- `validateDoc` checks the kind and the uuid shape, and nothing else. The server does not check that the id exists or that the author can see it: it stores whatever id was sent, and each viewer resolves it. So saving can't be used to test whether something exists.
- `DOC_SCHEMA_VERSION` becomes 2. Every version 1 document is valid in version 2, so the release rewrites no rows (ADR-0023 applies to the version bump only).
- Marks don't apply to a mention. It can't be in a code block: *(added 2026-12-30)* turning a block with chips into a code block first writes each chip as the label its viewer sees.

### 4.2 Text

- `docToText(doc, label?)` takes an optional resolver. Without one, a mention adds nothing.
- **Search text** is written with user mentions as `@displayName` and with nothing for the other kinds, so a public comment is never found through a private issue's identifier. It isn't rewritten when a display name changes.
- `docHasContent(doc)`: text, a file, an image or a mention. It replaces the "empty" checks of comments and descriptions, so a comment holding only a mention can be sent.

### 4.3 Markdown

- **Out:** `[@ana](surface:user/<uuid>)`, `[ENG-42](surface:issue/<uuid>)`, `[Apollo](surface:project/<uuid>)`, `[Launch plan](surface:document/<uuid>)`. The label is what the reader of the output may see, else "Unknown user", "Inaccessible issue", "Inaccessible project" or "Inaccessible document".
- **In:** that link form becomes a mention and its label is dropped. A `surface:` address of any other shape stays text.
- **In, plain:** when an operation's input is Markdown (not editor JSON), text `@handle` that equals an active user's display name, ignoring case, becomes a mention, and text like `ENG-42` that names an issue the actor can see becomes one too. Both only at a word boundary, and never inside code or a link. Anything else stays as typed, with no message.
- `markdownToDoc(docToMarkdown(doc))` equals `doc` for any document with mentions. This is the converter alone; through an operation, the linking below also runs, with the one difference said under **Identifiers are written as typed**.
- *Added 2026-12-30:* **Escapes.** `\@ana` and `\ENG-42` in Markdown input are text: the backslash is removed and nothing is linked. Markdown output puts a backslash before a plain `@handle` that would otherwise be read as a mention, because a false mention notifies someone; it does so whether or not the name exists. Where it couldn't link anyway (an e-mail address, a path, an address, code, link text) the text is written as it is.
- *Added 2026-12-30:* **Identifiers are written as typed.** `UTF-8`, `SHA-256` and an unlinked `ENG-42` get no backslash: one before a letter is not a Markdown escape, so every other tool would show it. No keys are looked up on output. The accepted cost: a plain `ENG-42` that is written out and read back becomes a mention if it names an issue that person can see. That notifies nobody and creates no relation.
- *Added 2026-12-30:* **Bounds.** A run after `@` longer than a display name (32 characters, plus three of punctuation) is not a handle. One document looks up at most 500 distinct names and 500 distinct identifiers, in document order; what is past that stays text, with no message.

### 4.4 Newly mentioned people

`newUserMentions(before, after)`: the distinct user ids in `after` that aren't in `before`, in document order, at most 50. Unknown ids are dropped. The handlers put it in the event as `data.mentioned: uuid[]` when it isn't empty:

| Operation | Event | `before` |
|---|---|---|
| `issue.create`, `issue.bulkCreate` | `issue.created` | nothing |
| `issue.updateDescription` | `issue.updated` | the stored description |
| `comment.create` | `comment.created` | nothing |
| `comment.update` | `comment.updated` | the stored body |
| `project.updateOverview` | `project.updated` | the stored overview |
| `document.create`, `document.updateBody` | `document.created`, `document.updated` | nothing; the stored body |

SPEC-040 does the rest: subscribing (§4.2) and notifying (§4.3).

### 4.5 Apps older than the stored text

*Added 2026-12-30.* A tab loaded before an upgrade runs the old editor. To it, a document holding a node it doesn't know is invalid, and it shows an empty editor: typing there and saving would replace the whole text.

How such a tab can write rich text (descriptions, comments, drafts, project overviews):

| Path | Stopped by the `schemaHash` check? |
|---|---|
| `POST /sync/mutate` from the open old tab | Yes, `CLIENT_OUTDATED`. The queue keeps the changes. |
| Socket | It carries no writes. |
| The queue kept by the old tab, sent after the reload by the new app | No: the batch has the new hash. New issues and comments write new records. A queued description or comment edit also has `baseVersion`. `draft.save` has none. |
| `POST /api/ops/*` with a session cookie (project overview) | No. |

The rule:

- A signed-in app sends the document schema version it can show: the `x-surface-doc-version` header on operation requests, and `docVersion` on each queued mutation, set when the change is made. No version means 1.
- The server refuses a signed-in user's write over a stored description, comment, draft or overview that holds something newer than that version (`CONFLICT`, checked before the version conflict). Text the old app could read is saved as before.
- API keys and MCP send Markdown and are not checked.
- The refusal says to copy what was typed and reload. The text stays on screen or in the draft, and when the app would otherwise lose it, the notice offers **Copy text**. Apps from before this rule show the message only.
- An app that can't read a stored document shows it read-only and says so, with a placeholder for the part it doesn't know. It never shows an empty editor.
- A change that adds a node type adds it to the version table (`docVersionNeeded`), and a new rich-text write calls the guard.

## 5. Sync & permissions

- No new model. Mentions travel inside content rows, which the parent's groups already limit.
- **Someone who can't see the record is never subscribed or notified.** Mentioning a person in a private team's issue when they aren't a member shows a chip and does nothing else. SPEC-040 §5.2 decides it when the notification is written.
- **Chips for invisible things.** A viewer who can't see the issue gets a plain chip "Inaccessible issue", with no link, status, identifier or team. Deleted, purged and made-up ids look exactly the same. Projects and documents: "Inaccessible project", "Inaccessible document".
- **Outputs.** The JSON form of a document contains the ids of mentioned rows the reader may not see. An id alone reveals nothing: every operation answers it as unknown. Labels in Markdown are resolved with the reader's groups and the API key's `teamIds`.

## 6. API

No new operation. `issue.lookup` (SPEC-040 §6) resolves issue ids the replica doesn't hold. Operation descriptions of `comment.create`, `comment.update`, `issue.create` and `issue.updateDescription` gain one sentence: "Write @ana to mention someone and ENG-42 to reference an issue."

Label lookup for outputs is one query per kind and response, never one per mention.

## 7. UI

- **`@` list**, on the existing suggestion engine, opened after `@` at the start of a word:
  - People: active users, by display name, then name; for a private team's issue, project or document, only its members. "Me" is listed too, and mentioning yourself notifies nobody.
  - Issues: the replica's issues by identifier or title, ranked as in `Mod+K`. Projects by name, documents by title.
  - At most 5 per section with a query, and 5 people alone without one. An empty result closes the list.
  - *Added 2026-12-30:* the query may hold spaces (a full name, a title), not as its first character, up to 64 characters. The list stays while something matches.
- **Typed identifiers:** `ENG-42` followed by a space or punctuation becomes a chip when the replica holds that issue. Undo brings the text back. Not in code.
- **Pasted addresses:** a lone `https://<this Surface>/issue/ENG-42…` or `/project/<id>…` becomes a chip when it resolves in the replica. With text selected it stays a link, as today.
- **Chips:** a person as `@ana` in the accent colour, with a stronger background when it is you; an issue as status icon, identifier and title (struck through when closed); a project as icon and name; a document as icon and title. Title cut at 40 characters, full title in the tooltip.
- **Resolving:** people, projects and documents from the replica, which holds every one the viewer may see. Issues from the replica, else one batched `issue.lookup` per 50 ms, cached in memory for the session and asked again on window focus. While loading, the chip shows "Issue" as a skeleton; offline it reads "Issue (offline)".
- **Copy:** HTML and text on the clipboard carry the visible label; the HTML also carries kind and id, so pasting into another Surface editor keeps the mention.
- **Keyboard:** a chip is one step for the arrow keys; `Backspace` after it deletes it. In read mode chips are links in the tab order; an inaccessible chip is plain text.
- **Opening from an editor** *(added 2026-12-30, as Linear does)*: in a description or an overview, a plain click on a chip opens what it names and `Cmd` or `Ctrl` click opens it in a new tab; `Alt+Enter` with the cursor beside a chip does the same as a plain click, and `Tab` stays the editor's. A drag or `Shift`+click only selects. In a comment being written a chip opens nothing, so the comment isn't left behind: a click puts the caret beside it, as it does wherever a click opens nothing, and typing carries on from there. In the New issue composer a plain click and `Alt+Enter` do nothing either, so the page under the dialog stays; `Cmd` or `Ctrl` click opens a new tab.
- **Shortcut:** `@` in the `editor` scope (already in shortcuts.md §3.7).

## 8. Edge cases

- **E-1** A mention is removed and added again: SPEC-040 §4.4 avoids a second notification while the first is unread.
- **E-2** Someone who can't see a mentioned issue edits the comment around it: the chip is kept as it is.
- **E-3** Mentioned in a comment and also a subscriber: one entry, "mentioned you".
- **E-4** The display name changes: chips show the new one at once.
- **E-5** A mentioned person is deactivated: the chip reads `@ana` in the muted colour; no notification.
- **E-6** An email address like `a@ana.dev` in Markdown is not a mention.
- **E-7** An offline draft written before the upgrade is valid as it is.
- **E-8** An issue moves team after being mentioned: the chip follows the id and shows the new identifier.
- **E-9** Over 50 people are newly mentioned in one save: the first 50 are notified; all chips are kept.
- **E-10** A private team's issue moves to a public team with mentions inside: nobody is notified by the move.
- **E-11** A tab from before the upgrade types over text holding a mention: the save is refused and the stored text stays (§4.5).

## 9. Acceptance criteria

- **AC-1** `@` offers people, issues, projects and documents, and picks by keyboard in descriptions, comments, replies, project overviews and document bodies.
- **AC-2** Chips show the current name, title and status, and change live when they change.
- **AC-3** Newly mentioned people who can see the record are subscribed and notified once; people mentioned before are not notified again by an edit.
- **AC-4** A person who can't see the record is neither subscribed nor notified.
- **AC-5** A viewer who can't see a mentioned issue, project or document gets the "Inaccessible" chip, identical for private, deleted and made-up ids, and receives no identifier, title, team or status by any path: content, Markdown output, search, notifications.
- **AC-6** Stored documents hold no label.
- **AC-7** Markdown round-trips mentions without loss (property test).
- **AC-8** `@handle` and `ENG-42` in Markdown input become mentions by the rules of §4.3, and an identifier the actor can't see is left as text exactly like one that doesn't exist.
- **AC-9** A comment holding only a mention can be sent.
- **AC-10** Every version 1 document still validates and renders the same.
- **AC-11** Typed identifiers and pasted Surface addresses become chips, and undo restores the text.

## 10. Metrics / perf budget

The `@` list opens in under 50 ms with 10,000 issues in the replica. A page with 100 issue mentions makes at most one `issue.lookup` for the first render.

## 11. Open questions

None that need the user.

## 12. Changes to other docs

Applied 2026-12-30, except the tick in permissions §5, which waits for `mention-leak.int.test.ts` to pass.

| Doc | Change |
|---|---|
| SPEC-013 §4.4 | The `mention` node, the rule of §4.5, `DOC_SCHEMA_VERSION` 2, `docHasContent`, the Markdown form. |
| SPEC-011 §6, SPEC-013 §6 | Plain `@handle` and `ENG-42` in Markdown input. |
| events.md | `data.mentioned` on the events of §4.4. |
| permissions §5 | Tick "A private-team issue, mentioned as `X-12`…" when `mention-leak.int.test.ts` passes. Reword: "renders as a plain 'Inaccessible issue' chip". |
| glossary | "Mention: a reference to a person, issue, project or document inside rich text, stored as an id." |
| ADR-0009 | No change: the node is part of the TipTap schema. |
