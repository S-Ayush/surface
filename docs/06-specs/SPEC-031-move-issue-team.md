# SPEC-031: Move an issue to another team

Status: **Accepted** (M3 gate, 2026-12-16) · Milestone: **M3** · Date: 2026-12-16 · Covers: FR-ISS-09 · Plan: [PLAN-031](../07-plans/PLAN-031-move-issue-team.md)

## 1. Problem & goal

An issue filed in the wrong team has to move without losing its comments, files or links to it. It gets a new ID in the new team, and the old ID keeps working for anyone who was allowed to know it.

## 2. Scope / non-scope

In: moving one issue or a selection, ID aliases, status mapping, label handling, the effect on project, cycle, parent and relations, sync group rewrite of the issue and every child.

Out: renaming team keys (v2), merging teams, moving views or cycles, moving sub-issues with their parent automatically.

## 3. User flows

1. `Mod+Shift+M`, or "Move to team…" in the command or context menu. A picker lists the teams the actor can see.
2. A confirmation lists what will change: new status, labels that will be dropped, cycle removed, project or relations or parent removed. When the source team is private and the target is not, the first line reads "Everyone who can see <Team> will be able to read this issue, its comments and its files."
3. `Mod+Enter` moves it. The open page replaces its URL with the new ID. A toast says "Moved to DES-31".
4. Opening `/issue/ENG-42` later lands on `/issue/DES-31/…`.

The move needs the server: offline, the action is disabled with "Connect to move issues".

## 4. Domain changes

One operation, one transaction. For the issue:

| Field | After the move |
|---|---|
| teamId, number | Target team, next number from its counter |
| statusId | Same category and same name (case-insensitive); else the first status of the same category; else the target's default status. Category timestamps follow SPEC-011 §4.6 |
| labelIds | Workspace labels kept. A team label maps to a target-team label with the same name and group; otherwise it is dropped |
| estimate | Kept if valid on the target's scale, else cleared |
| cycleId | Cleared (INV-06). Auto-add may set the target's cycle |
| projectId, projectMilestoneId | Kept if SPEC-033 §5.2 allows the target team on the project (the team is added, INV-17); else both cleared |
| parentId; children's parentId | Kept where SPEC-030 §5.2 still holds; else cleared |
| relations | Groups recomputed per SPEC-030 §5.1; a row that would join two private teams is deleted |
| assigneeId | Kept if the user can see the target team; else cleared |
| sortOrder | First in the target team |

Children (IssueContent, IssueHistory, Comment, Reaction, Attachment, file rows) get the new `teamId` and groups.

**IssueIdentifierAlias is server-only**: `identifier` (PK), `issue_id`, `from_team_id`. It is never synced, because the string `SEC-12` alone reveals a private team's key. It resolves only for an actor who can see both the issue **and** `from_team_id`. Aliases are deleted with the issue at purge. Numbers are never reused (INV-08).

**History.** A `moved_team` entry stores `{}` plus both team ids; names and keys are resolved when read, and render as "another team" for a viewer who can't see that team. When the source team is private and the target's audience is wider, older entries are rewritten in the same transaction to drop every status and label name and id of the source team.

## 5. Sync & permissions

- The actor must be able to see the issue and the target team, with the same right as editing an issue. Archived and deleted issues are refused (read-only).
- Lock order: `issue-tree` advisory lock → both team rows in ascending id → target counter row → target status and label key locks → issue row → child rows in ascending id → relation rows.
- `repo.updateWhere` refuses `teamId` today. This spec adds one narrow repo function, `repo.moveIssue`, which is the only writer allowed to change `teamId`. It logs `D` with the old groups and `U` with the new groups for the issue and every eager child in one flush. Content rows are not logged one by one: a client that keeps the issue drops its hydration mark and refetches content, and a client that loses it drops the content with the parent.
- API keys restricted by `teamIds` need both teams.

## 6. API

- `issue.moveTeam { issue, team, expect }`. `expect` is the digest of the confirmation from `issue.moveTeamPreview`; if what would be dropped has changed, the answer is `CONFLICT` and the dialog refreshes.
- `issue.bulkMoveTeam`: ≤ 250 issues, per-issue outcomes (ADR-0029 shape).
- `IssueRef` resolution falls back to aliases; a miss and a hidden alias are the same `NOT_FOUND`.
- Not on the undo stack (D1).

## 7. UI

Picker and confirmation dialog, both keyboard-complete. Activity line: "<name> moved the issue from ENG to DES", or "from another team".

## 8. Edge cases

- **E-1** An issue moves A → B → A: it gets a new number in A, and all three IDs resolve.
- **E-2** Two people move the same issue to different teams at once: one wins, the other gets `CONFLICT`.
- **E-3** A comment is posted while the move is in flight: it serialises on the issue row and lands with the new team's groups.
- **E-4** A tab is offline during the move and then sends an edit that sets an old-team status: `CONFLICT`, the edit is rolled back with "This issue moved to DES-31".
- **E-5** The target team is deleted or turned private before commit: `NOT_FOUND` if the actor lost sight of it.
- **E-6** A draft comment points at the issue: drafts hold the issue id, so it still opens.
- **E-7** A favorite or recent of the issue: kept while the owner can see the issue, hidden otherwise.

## 9. Acceptance criteria

- **AC-1** A moved issue has the next number in the target team, and its old ID opens it.
- **AC-2** Status, labels, estimate, assignee, cycle and project follow the table in §4 (property test against the domain function).
- **AC-3** The preview lists exactly what the move then drops; a changed outcome is `CONFLICT`.
- **AC-4** After the move, every child row and file row has the target `teamId` and groups.
- **AC-5** Moving into a private team removes the issue and all its children from non-members' replicas (live and catch-up).
- **AC-6** Moving out of a private team reveals no name, key or label of the source team through history, aliases, search or any read operation.
- **AC-7** An alias resolves only for an actor who can see the issue and the source team.
- **AC-8** A bulk move reports per-issue outcomes and numbers issues in selection order.
- **AC-9** `teamId` of an issue cannot be changed by any repo function except `repo.moveIssue`.

## 10. Metrics / perf budget

Moving an issue with 500 comments holds the sync lock < 500 ms.

## 11. Open questions

None. Resolved questions are in Decisions.

## 12. Changes to accepted docs on acceptance

| Doc | Change | ADR |
|---|---|---|
| domain-model §1, §4 | IssueIdentifierAlias becomes server-only (it is listed as synced, eager) | Yes: ADR-0036, server-only identifier aliases |
| sync-protocol §6 | Team change of an issue: `D`/`U` for eager rows, hydration mark dropped for content | No |
| SPEC-011 §5.1 | Name `repo.moveIssue` as the one writer of `teamId` | No |
| SPEC-014 E6, SPEC-013 | Point to this spec for the child rewrite | No |
| SPEC-022 §4.3 | `issue.moveTeam` declares no inverse, with the reason | No |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-16 | A team move is not undoable with `Mod+Z`. Moving the issue back is the way back (was Q1, decided by the user) |
| D2 | 2026-12-16 | D1 is a deliberate deviation: Linear's docs say `Mod+Z` reverses a team move (checked at the M3 gate) |
