# SPEC-030: Sub-issues and relations

Status: **Accepted** (M3 gate, 2026-12-16) · Milestone: **M3** · Date: 2026-12-16 · Covers: FR-REL-01…06, FR-WF-10, FR-VIEW-07 (show sub-issues), FR-VIEW-08 (has blockers) · Plan: [PLAN-030](../07-plans/PLAN-030-sub-issues-relations.md)

## 1. Problem & goal

Work is rarely one flat issue. A person needs to split an issue into parts, see what blocks what, and fold a duplicate into the original. All of it must work by keyboard, render from the replica, and never reveal an issue from a private team.

## 2. Scope / non-scope

In: parent and sub-issues, bulk set parent, create from pasted lines, blocks / blocked by, related, duplicate of, blocked indicator, "has blockers" filter, "Show sub-issues" display toggle, parent auto-complete, auto-close parent / sub-issues toggles, the delete cascade of SPEC-015 §4.7.

Out: convert to project (v2), notifications for relations (M4), "new sub-issue from comment" (M4, with the comment menu work), dependency graphs, moving an issue between teams (SPEC-031).

## 3. User flows

- **Add a sub-issue.** `Mod+Shift+O` on an issue, or "Add sub-issues" under its description, opens an inline composer. It starts with the parent's team, project and priority. It takes the parent's cycle only when it is created in an Unstarted or Started status (FR-REL-01, as Linear does). Each value can be changed before saving. _Added 2026-12-30:_ choosing no cycle or no project means none: `issue.create` and `issue.bulkCreate` take `null` for both as "don't inherit" (a team's own auto-add to a cycle still applies).
- **Paste a list.** Pasting two or more lines into the sub-issue title field asks "Create 6 sub-issues?", with the lines editable; the composer's status, priority, assignee, project and cycle apply to all of them, and the text is kept until the server accepts it (_added 2026-12-30_). One operation creates them all, in line order. Leading list markers and checkboxes are stripped. Empty lines are skipped.
- **Set or remove a parent.** `Mod+Shift+P` opens an issue picker. Works on a selection. "Remove parent" is in the same picker.
- **Relate.** `M` then `B` / `R` / `D` opens an issue picker for blocking / related / duplicate of. "Blocked by" is in the command menu and the Relations section.
- **Duplicate.** Choosing the canonical issue moves this issue to its team's Duplicate status and links the two in one operation. Removing the relation moves it to the team's default status.
- **See it.** The issue page shows "Sub-issues 2/5" (a progress ring and flat rows) under the description, "Sub-issue of …" above the title and a breadcrumb to the parent, and in the sidebar one section per kind of relation: Blocked by, Blocking, Related and Duplicate. _Changed 2026-12-30: was one Relations section in the body; the layout is Linear's._ A blocked issue shows a blocked icon on its row and card; hovering lists the open blockers.

## 4. Domain changes

### 4.1 Issue

| Field | Type | Rules |
|---|---|---|
| parentId | Issue? | `ON DELETE SET NULL`. No cycles (INV-09). Depth at most 10. Scope rule in §5.2 |
| subIssueSortOrder | fractional key? | Set iff `parentId` is set. Order under the parent |
| deletedWithId | Issue?, server-maintained | Set on a descendant deleted by its ancestor's delete; cleared on restore |

The UI renders one level (FR-REL-01): a sub-issue's own children appear on its page.

### 4.2 IssueRelation (eager)

`id`, `type` (`blocks` | `related` | `duplicate`), `sourceId`, `targetId`, `sourceTeamId`, `targetTeamId`, `sourceOpen` (bool, server-maintained), `creatorId`, `createdAt`.

- "A blocks B" is one row, source A. "Blocked by" is the same row read from B.
- `related` is symmetric and stored with `sourceId < targetId`.
- Unique on (`type`, `sourceId`, `targetId`). `sourceId ≠ targetId`. An issue is the source of at most one `duplicate` row. A duplicate of a duplicate is rewritten to the final canonical issue.
- `sourceOpen` is false when the source is Completed, Canceled, Duplicate, archived or deleted. Every operation that changes those facts updates the source's `blocks` rows in the same transaction, after the issue lock, through the repo.
- **Blocked** = at least one visible `blocks` row with this target and `sourceOpen = true`. The client indicator and the server filter use this one definition, so a client doesn't need the blocker's row.

### 4.3 Locks

- A change to any `parentId` takes a transaction advisory lock `issue-tree` **before** every row lock. Without it, "A under B" and "B under A" can both pass the cycle check and commit. Parent changes are rare, so one workspace-wide lock is enough.
- A relation write locks both issue rows in ascending id, then the relation rows in ascending id.
- Parent auto-complete and the auto-close rules run in a job enqueued in the triggering transaction, never inline. An inline version would lock child then parent, the reverse of a delete cascade.

## 5. Sync & permissions

### 5.1 Relation sync groups

Sync groups are a union (`sync_groups && actorGroups`), so "members of both private teams" can't be expressed. Therefore:

| Source team | Target team | Groups of the row |
|---|---|---|
| T | T | `team:T` |
| public A | public B | `team:A`, `team:B` |
| private P | public B (or the reverse) | `team:P` only |
| private P | private Q, P ≠ Q | **The relation is refused** (D3) |

History for a relation is written only on issues whose entire audience can see the other issue: both sides for the first two rows, the private side only for the third.

### 5.2 Parent scope

`parentId` is a column on the child, so everyone who sees the child sees it. A parent must be in the child's team or in a public team. Otherwise: `INVALID_INPUT` "Pick a parent from this team or a public team". A parent the actor can't see is `NOT_FOUND`.

### 5.3 Derived numbers

"2/5" counts the children the viewer can see, computed by `issue.get` and, for rows, over the replica. No count is stored on the parent: a stored count would include private children.

## 6. API

| Operation | Notes |
|---|---|
| `issue.create`, `issue.update`, `issue.bulkUpdate` | New field `parent: IssueRef \| null`. Inverse restores the previous parent and sort key (ADR-0030) |
| `issue.bulkCreate` | ≤ 50 issues, one team, optional shared `parent`, `status`, `priority`, `assignee`, `cycle` and `project` (_added 2026-12-30_), one transaction, consecutive numbers. Optional `ids`: one client UUIDv7 per title, in order; the web app sends them, and undo needs them. Inverse: `issue.bulkDelete` of `ids` (none without them) |
| `relation.create`, `relation.delete` | Inverse of each other. `type: duplicate` also sets the status |
| `relation.list` | By issue; filtered by the actor's groups and a key's `teamIds` on **both** sides. *Changed 2026-12-30:* a `*.list` of SPEC-003 §7.1 (`nodes`, `pageInfo`; oldest first; filter and order by `createdAt`), filtered in SQL so pages are full. `relation.create` and `relation.delete` still answer `relations` |
| `issue.delete` | Deletes descendants the actor can see, sets their `deletedWithId`. Descendants it can't see are detached (`parentId = null`). `issue.restore` of the root restores exactly the rows with its `deletedWithId` |
| `team.updateAutomations` | New: `parentAutoComplete`, `autoCloseParent`, `autoCloseSubIssues`, all off by default |

Filter engine: `blocked` (bool), `parent` (ref, none, any). History kinds: `parent` in `updated`; `relation_added`, `relation_removed`. Events: as in events.md.

## 7. UI

- Shortcuts as reserved in shortcuts.md. All actions are in `Mod+K` and the context menu.
- Display option "Show sub-issues", on by default. Off hides issues with a `parentId` from lists and boards.
- Delete dialog: `Delete "ENG-28 – <title>" and 3 sub-issues?`. The number is what the actor can see.
- Empty and error states: with no sub-issues the section is an "Add sub-issues" button (_changed 2026-12-30: was "No sub-issues yet"_); a refused parent is a toast.
- Issue page (_added 2026-12-30_): relation rows show the status icon and title, four at first and then "Show N more"; remove appears on hover and focus. Set parent, add sub-issue, add relation and move to team are in the page's ⋯ menu; parent and relations are chosen in the command menu's issue search.

## 8. Edge cases

- **E-1** Two tabs make A the parent of B and B the parent of A at once: one commits, the other gets `CONFLICT`.
- **E-2** A parent is purged: children keep living with `parentId = null`.
- **E-3** One issue of a pasted batch is invalid (title too long): nothing is created, the message names the line.
- **E-4** A sub-issue is deleted by itself, then its parent is deleted, then the parent is restored: the sub-issue stays deleted.
- **E-5** A blocker is reopened after completion: `sourceOpen` returns to true.
- **E-6** The canonical issue of a duplicate is deleted: the relation is hidden with it and returns on restore. The duplicate's status doesn't change.
- **E-7** Parent auto-complete job runs after someone reopened a child: it re-reads under the parent lock and does nothing.
- **E-8** Bulk set parent where one selected issue is the chosen parent's ancestor: that issue is skipped with the reason, the rest apply.
- **E-9** Offline: a relation to an issue created offline is queued after its create.

## 9. Acceptance criteria

- **AC-1** A sub-issue created from a parent starts with the parent's team, project and priority, and takes the parent's cycle only when created in an Unstarted or Started status.
- **AC-2** Pasting N lines creates N sub-issues in line order in one transaction, and one `Mod+Z` removes them all.
- **AC-3** A parent can be set, changed and removed on one issue and in bulk, and each is undoable.
- **AC-4** No sequence of concurrent operations produces a parent cycle or a depth over 10 (property test).
- **AC-5** A parent in another private team is refused; an invisible parent is `NOT_FOUND`.
- **AC-6** blocks, related and duplicate can be created, listed from both sides and removed.
- **AC-7** Marking a duplicate sets the Duplicate status and the relation atomically; removing it sets the default status. A status changed out of Duplicate since the mark stays. Undoing the removal links again and then puts such a status back.
- **AC-8** A non-member of P receives no relation row, history entry, count or filter result that reveals an issue of P, in bootstrap, catch-up, live deltas and every read operation.
- **AC-9** A relation between two different private teams is refused.
- **AC-10** The blocked indicator and the `blocked` filter agree for any sequence of status changes, deletes, restores and archives.
- **AC-11** Deleting a parent deletes its visible descendants and detaches the others; restoring it restores exactly that set.
- **AC-12** With parent auto-complete on, closing the last open sub-issue completes the parent once, with actor `system`.
- **AC-13** With auto-close sub-issues on, completing a parent completes its open sub-issues.
- **AC-14** "Show sub-issues" off hides sub-issues in list and board and is stored like other display options.

## 10. Metrics / perf budget

Blocked indicators add < 5 ms to rendering a 10k-row list (index relations by target once). `issue.bulkCreate` of 50 holds the sync lock < 300 ms.

## 11. Open questions

None. Resolved questions are in Decisions.

## 12. Changes to accepted docs on acceptance

| Doc | Change | ADR |
|---|---|---|
| permissions §2 | Replace "intersection of the two issues' groups" with the §5.1 table; add the parent scope rule | Yes: ADR-0035, cross-team links under union sync groups |
| SPEC-011 §4.8 | Add the `issue-tree` lock and relation rows to the lock order | No |
| SPEC-015 §4.7 | Point to §6 here for the cascade and restore rules | No |
| SPEC-020, 021, 022 | Add the display toggle, the two filter fields, the bulk field and inverses | No |
| domain-model, events | IssueRelation fields, `deletedWithId`, history kinds | No |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-16 | `sourceOpen` is denormalised on the relation row, not a counter on the issue: a counter would count private blockers |
| D2 | 2026-12-16 | Status automations run in a job, not inline (lock order) |
| D3 | 2026-12-16 | A relation between issues in two different private teams is refused in v1: union sync groups can't express "members of both" (was Q1, decided by the user) |
