# SPEC-062: CSV import and export

Status: **Draft** · Milestone: **M6** · Date: 2026-12-30 · Covers: FR-API-05 (Should), FR-API-06 (Must) · Plan: [PLAN-062](../07-plans/PLAN-062-csv-import-export.md)

Precedent: Linear's Import / Export settings page and "Export issues as CSV" command.

## 1. Problem and goal

A team that moves to Surface has its issues in another tool. A team that wants a report, or wants to leave, needs its data out. Today neither is possible except one record at a time.

## 2. Scope

Nothing exists yet. Related and reused: `issue.create` core (`apps/server/src/handlers/issues/core.ts`), `issue.list` with `filter` and `scope`, the `io` domain in `packages/operations/src/domains.ts`, `packages/editor/src/schema/markdown.ts`.

**In scope**

1. Export issues and projects as CSV, from any list and for the workspace.
2. Export the workspace as JSON.
3. Import issues into one team from CSV, with field mapping.

**Out of scope:** outgoing webhooks (held until the user decides; not designed here). Importers for named tools, import of comments, files or projects, JSON import, scheduled exports, export of files (a backup has them, [SPEC-072](SPEC-072-backup-restore-upgrade.md)).

## 3. User flows

1. **Export a list.** On any issue list, `Mod+K` → "Export issues as CSV…". The file has the issues the list shows, with its filters.
2. **Export everything.** Settings → Import and export → "Export issues", "Export projects", or "Export workspace (JSON)".
3. **Import.** Settings → Import and export → "Import issues". Choose a team and a file, match columns, match statuses and people, look at the preview, import. The result page links to the issues and lists skipped rows.
4. **Undo an import.** On the result page: "Delete imported issues…".

## 4. Domain changes

### 4.1 Tables (server-only, never synced)

`imports`: `id` uuid (from the client), `team_id`, `created_by_id`, `created_at`, `file_name` text (≤ 200), `total_rows` int, `finished_at` null.

`import_rows`: `import_id` (FK, cascade), `row_index` int, `source_id` text null (≤ 200), `issue_id` null (FK, set null), `error` text null. Primary key `(import_id, row_index)`. Index `(source_id)` where not null.

They make a repeated chunk safe, link parents, and find rows imported before. Rows are kept 90 days, then deleted by the `files-sweep`-style daily job `imports-prune`. `source_id` matching works inside that time.

Issues made by an import are normal issues. No new issue column.

### 4.2 CSV rules (`packages/domain/src/csv.ts`)

- **Read:** RFC 4180 with quotes, line breaks in cells, CRLF or LF, a UTF-8 BOM. The separator is found from the first line: comma, semicolon or tab. UTF-8 only: "This file isn't UTF-8. Save it as CSV UTF-8." Our own parser; no new dependency.
- **Write:** UTF-8 with BOM, comma, CRLF, quotes when needed.
- **Formula safety:** a text cell that starts with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`. The import removes a leading `'` before one of these characters. Numbers and dates written by Surface aren't changed.

### 4.3 Columns

**Issues:** ID, Team, Title, Description, Status, Priority, Estimate, Assignee, Creator, Labels, Project, Milestone, Cycle, Parent, Due date, Created, Updated, Started, Completed, Canceled, Archived, URL.
**Projects:** ID, Name, Summary, Status, Lead, Teams, Members, Start date, Target date, Created, Completed, URL.

Description is Markdown. Labels and people are separated by `, `; a label group is written `Group/Label`. People are names, with the email only for Admins in brackets: `Ana Ruiz <ana@example.com>`. Dates are ISO 8601, UTC. Priority is its name.

## 5. Sync and permissions

Imported issues are written through the repo layer like any other, in the team's groups. Nothing else is synced.

| Action | Member | Admin | API key |
|---|---|---|---|
| Export a list as CSV | ✅ up to 250 issues | ✅ up to 2,000 | Read permission, owner's limit |
| Export projects | ✅ up to 200 | ✅ all | Same |
| Export all issues | ❌ | ✅ | Admin permission |
| Export the workspace (JSON) | ❌ | ✅ | ❌ session only |
| Import | ❌ | ✅ in a team they can see | Admin permission, key covers the team |

**Private teams, exports.** An export holds only what the person can read. Being an Admin gives nothing more: a private team they aren't in is left out. The JSON export says which teams are missing, by name and key, because an Admin may see those (permissions §2). A CSV says nothing. A parent, project, milestone or label the person can't see is an empty cell. Never an id, a count or "hidden".

**Private teams, imports.** A team the Admin isn't in is `NOT_FOUND`. A `source_id` match, or a parent, is used only if the person can see that issue; otherwise it is treated as not found and the row is imported.

**Leak tests** (not held):

- L1 `export-leak.int.test.ts`: a private team's issues, projects, names and counts are in no CSV or JSON for a non-member, a non-member Admin, or a key limited to other teams.
- L2 the same: public issues with a private parent or project give an empty cell, the same as for no parent.
- L3 the same: the JSON holds no personal data of others (§6.4), no key, session, token, hash, invite or audit entry.
- L4 `import-leak.int.test.ts`: the skip result for a source id that belongs to an invisible issue equals that for an unknown id.

## 6. API

### 6.1 `export.csv`

Query · domain `io` · `p.any()`.

Input: `{ kind: 'issues', filter?, scope?, team?: TeamRef, orderBy?, includeArchived?, all?: boolean, cursor? }` or `{ kind: 'issues', issues: IssueRef[] (1–250) }` or `{ kind: 'projects', filter?, cursor? }`. Filters are the ones of `issue.list` and `project.list`, with the same SQL visibility.

Output: `{ csv, count, nextCursor, truncated }`. At most 250 rows a page; the header is on the first page only. The client joins the pages. The server counts rows in the cursor, so the limits in §5 hold over all pages. A changed or forged cursor is `INVALID_INPUT` (the cursor is signed like the others).

`all: true` needs an Admin: no 2,000 limit, archived issues included. The first page writes the audit entry `issues.exported`. Recently deleted issues are never exported.

### 6.2 `import.issues`

Mutation · domain `io` · Admin · `keyPermission: 'admin'` · not destructive · not optimistic · no undo entry.

Input:

- `importId`: uuid from the client, `team: TeamRef`, `fileName`, `totalRows` (1–5,000), `createLabels: boolean`, `final: boolean`
- `rows` (1–100): `{ rowIndex, sourceId?, title (1–255), description? (Markdown), status?: StatusRef, priority?, assignee?: UserRef, labels?: string[] (≤ 20), estimate?, dueDate?, parentSourceId? }`

Output: `{ created, skipped: [{ rowIndex, reason }], labelsCreated }`.

Rules:

1. One transaction per call. A bad row is skipped with a reason; the rest are created.
2. A `(importId, rowIndex)` that exists is not created again. Its stored result is returned. An `importId` of another person or team is `CONFLICT`.
3. A `sourceId` already imported into this team in the last 90 days, whose issue still exists and is visible, is skipped: "Already imported as ENG-12."
4. Creation goes through the same core as `issue.create`: numbers, INV rules, history ("imported this issue"), sort order. The creator is the Admin.
5. Issues never enter Triage. Status categories triage and duplicate are refused.
6. `createLabels`: an unknown label becomes a team label. Off: unknown labels are dropped, and named in the result.
7. Parents are linked on the `final` call, from `parentSourceId` to an issue of the same import, or an earlier one into this team. Parents that aren't found, or would make a cycle or pass the depth limit, are left out and reported.
8. Descriptions are read as Markdown with the existing schema. Remote images become links; the server never fetches a URL.
9. No notifications, no emails, and no subscriptions except the creator rule of `issue.create` left out.
10. `final` writes the audit entry `issues.imported { count }`.

### 6.3 `import.get`

Query, the importer or an Admin who sees the team; otherwise `NOT_FOUND`. `{ importId }` → `{ team, fileName, createdAt, finishedAt, created, skipped, issueIds }`. "Delete imported issues" uses `issue.bulkDelete` in chunks, so issues go to Recently deleted.

### 6.4 `GET /api/export/workspace`

A route, not an operation, because the result is a large file (as `/sync/bootstrap` and `GET /files/:id`). It changes nothing.

- Admin session only. API keys get `403`. Same-origin check. One at a time per person: `409`.
- One read-only `REPEATABLE READ` transaction, streamed with cursors. Not held in memory. Closed when the client goes away, with a 10-minute limit.
- `Content-Disposition: attachment; filename="surface-export-YYYY-MM-DD.json"`, `Cache-Control: no-store`.
- The audit entry `workspace.exported` is written before the first byte. If it fails, there is no export.

```json
{ "format": 1, "exportedAt": "…", "surfaceVersion": "…",
  "omittedPrivateTeams": [{ "key": "SEC", "name": "Security" }],
  "workspace": {}, "users": [], "teams": [], "teamMembers": [], "statuses": [], "labels": [],
  "cycles": [], "projects": [], "projectMilestones": [], "issues": [], "issueRelations": [],
  "comments": [], "issueHistory": [], "reactions": [], "attachments": [], "views": [],
  "complete": true }
```

- Each model has an explicit list of fields. Rich text is given as Markdown and as the document JSON. Files have name, type, size and hash, no bytes. Archived records are included; recently deleted aren't.
- Users: id, name, display name, email, role, active. Nothing else.
- Left out: drafts, favorites, preferences, recents, personal views, subscriptions, sessions, tokens, invites, API keys, audit entries, sync data.
- `"complete": true` is the last key. A file without it is broken: a failure after the start can only cut the stream.
- A test fails when a synced model is neither in the export list nor in the left-out list. M4 models add themselves there.

**Events:** none new. Issue creation emits `issue.created` with `importId`, so later consumers can ignore imports.

## 7. UI

No new chords. Commands in `Mod+K`: "Export issues as CSV…" (on lists, or a selection), "Export projects as CSV…", "Import issues from CSV…" (Admin), "Open import and export" (Admin).

**`/settings/workspace/import-export`** (Admin): Import card, Export card with three buttons. The JSON dialog lists private teams left out: "SEC isn't included, because you aren't a member."

**Export of a list:** a small dialog with the count, "Exporting 1,240 issues", progress, cancel. Over the limit: "This list has 3,100 issues. The first 2,000 are exported." The file is `eng-issues-2026-12-30.csv`. The file is made from server data, so changes that aren't sent yet aren't in it; while some are waiting, the dialog says so. Offline: disabled.

**Import, one dialog with five steps:**

1. **File:** team, drop area or button. Up to 10 MB and 5,000 rows. Parsed in the browser; the file isn't uploaded.
2. **Columns:** each CSV column with a sample → a field or "Don't import". Matched by name at first (Title/Summary/Name, Assignee/Owner, ID/Key …). Title is required.
3. **Values:** each status value → a team status, matched by name; not matched → the team's default. Each person → an active member by email, then by name; not matched → Unassigned. Priority words are matched (Urgent, High, Medium, Low; Highest → Urgent, Lowest → Low). "Create missing labels" is on.
4. **Preview:** the first 10 issues and the problems found ("12 rows have no title and are skipped").
5. **Import:** progress "300 of 1,240". Closing warns that the rest isn't imported. Then the result, with "View issues", "Download skipped rows" and "Delete imported issues…".

Keyboard: `Enter` for next, `Esc` closes with a warning, tables use normal focus order. Progress is announced for screen readers.

## 8. Edge cases

- E-1: Rows with fewer or more cells than the header: missing cells are empty, extra cells are reported.
- E-2: A quote that never closes: "Row 12 has an open quote." Nothing is imported.
- E-3: The connection drops during an import: the client repeats the chunk, and no issue is created twice.
- E-4: The tab closes: created issues stay. The page lists the unfinished import with its count; choosing the same file again continues it when a source ID column is mapped.
- E-5: A status or label is deleted during the import: those rows fall back to the default status, or lose the label, and are reported.
- E-6: The Admin loses the role or the team between chunks: the next chunk is `FORBIDDEN` or `NOT_FOUND`. Created issues stay.
- E-7: Two parents name each other: both stay without a parent and are reported.
- E-8: Title over 255 characters: skipped with the reason.
- E-9: An estimate that isn't on the team's scale: left empty and reported.
- E-10: Dates: ISO, or a format chosen in the column step (`DD/MM/YYYY`, `MM/DD/YYYY`). Never guessed.
- E-11: An issue moves into view between export pages: rows may be missing or repeated, never invisible ones. The client removes repeats by ID.
- E-12: Access is lost during a CSV export: the next page has only what is visible now.
- E-13: The person is in a private team, exports, and then leaves: the file is theirs. The JSON is one moment in time.
- E-14: A title `=1+1` survives export and import unchanged.
- E-15: Rate limits: 5,000 rows are 50 calls, below 120 a minute.
- E-16: A row is assigned to someone outside a private team: unassigned and reported (INV-18).

## 9. Acceptance criteria

- AC-1: Exporting a list gives exactly the issues of that list and filter, in its order, with the columns of §4.3.
- AC-2: The limits of §5 hold over all pages, and the person is told.
- AC-3: Reading and writing CSV round-trips any text, with formula safety (property test).
- AC-4: Projects export with their columns.
- AC-5: The JSON holds every exported model the Admin can read, and ends with `complete`.
- AC-6: Every synced model is classified as exported or left out.
- AC-7: Leak rules L1–L4 hold.
- AC-8: Each full export and each import leaves an audit entry with a count and no names.
- AC-9: The import maps columns, statuses, people, priorities and labels as in §7.
- AC-10: A bad row is skipped and reported, and the others are imported.
- AC-11: A repeated chunk creates nothing twice. Rows imported before are skipped.
- AC-12: Parents are linked across chunks.
- AC-13: An import never notifies, never fetches a URL, and never creates people or statuses.
- AC-14: "Delete imported issues" moves exactly those issues to Recently deleted.
- AC-15: Members can't import or export the workspace.

## 10. Metrics

1,000 rows import in under 30 s. A workspace export at the NFR-10 scale uses under 150 MB more memory (⏸ held).

## 11. Open questions

1. **Private teams the Admin isn't in, in the JSON export.** FR-API-06 says "full". Linear lets an Admin include private teams. Surface's rule is that an Admin outside a private team never gets its content. Recommended and used meanwhile: leave them out and name them in the file and the dialog. A full copy is the server backup.

## 12. Changes to other docs (not applied)

- `docs/03-domain/domain-model.md` §7: replace `import.csv` with `import.issues` and `import.get`; replace `export.workspace` with the route in §6.4; keep `export.csv`. Add `Import` and `ImportRow` (server-only).
- `docs/03-domain/permissions.md`: §3, the table of §5 here; §3.5, `import.issues` in the Admin operations; §5, L1–L4.
- `docs/04-architecture/architecture.md`: list `GET /api/export/workspace` with the read-only routes.
- `docs/06-specs/SPEC-003`: add the export route to the routes that aren't operations.
- `docs/02-product/PRD.md` FR-API-06: "full workspace JSON export" → "workspace JSON export of everything the Admin can see".

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Parse in the browser | No upload, instant preview, one set of rows on the wire |
| D2 | Limits 250 and 2,000 | Linear's |
| D3 | CSV as pages of text in a query | API and MCP get it for free |
| D4 | Import creates labels but not people or statuses | People need an invite; statuses are the team's workflow |
| D5 | Created and completed dates aren't imported | The sync rules make them server facts |
