# SPEC-042: Triage

Status: **Draft** · Milestone: **M4** · Date: 2026-12-30 · Covers: FR-TRI-01…04 · Plan: [PLAN-042](../07-plans/PLAN-042-triage.md) · Related: [SPEC-040](SPEC-040-subscriptions-inbox-notifications.md)

## 1. Problem & goal

Issues filed by people outside a team should not land in its backlog unread. Triage holds them in one queue where a team member accepts, declines, marks as duplicate or snoozes each one (journey J5).

## 2. Scope / non-scope

In: triage per team, how issues enter and leave, the four actions, the Triage page, triage-responsible members, hiding triage issues from normal views.

Out: triage rules (FR-TRI-05), rotation (FR-TRI-06), forms and email intake (FR-TRI-08), requiring a priority before accepting (v2 option), intake from integrations.

## 3. User flows

1. **Turn it on.** Team settings → Triage → Enable triage, and choose who is notified.
2. **File.** Dana, not in Platform, creates an issue there. The composer shows the status Triage, fixed. The issue lands in Platform's Triage.
3. **Review.** `G` `T` opens the queue. `1` accepts, `2` declines with an optional comment, `3` marks as duplicate, `H` snoozes. The next issue is selected.
4. **Hear back.** Dana gets a notification with the outcome.

## 4. Domain changes

### 4.1 Fields

Issue gains `triagedAt` (timestamp, null) and `snoozedUntil` (timestamp, null), both synced. `Team.triageEnabled` and `TeamMembership.triageResponsible` exist since M0. Each team already has one Triage status (INV-04).

New invariant **INV-27** (kept by the handlers; the category isn't on the issue row, so no check constraint): `snoozedUntil` is set only on an issue in the Triage category.

### 4.2 Entering

| How | Rule |
|---|---|
| Created by someone who isn't a member of the team, with triage on | Always Triage. A `status` other than Triage is `INVALID_INPUT`: "New issues for ENG go to Triage first. Leave the status out." A `cycle` is `INVALID_INPUT`: "ENG reviews this issue in Triage first. Leave the cycle out." |
| Created by a member | The status given, else the team's default. `Triage` may be given when triage is on. The composer opened on the Triage page starts with it |
| Moved to Triage by a status change | Any member of the team, or an Admin, when triage is on |
| Moved from another team (`issue.moveTeam`) by a non-member of the target team, triage on | Triage. By a member: a Triage issue keeps Triage when the target has triage on, else the default status |
| A duplicate moved from another team, whoever moves it | It stays a Duplicate, in the target's Duplicate status, and keeps its relation (INV-11) |

An API key follows its owner's membership. An Admin who isn't a member is a non-member here: their issues go to Triage, though they may act on them (§5). Sub-issues and `issue.bulkCreate` follow the same rules per issue.

Entering clears `cycleId` (INV-14), and sets `triagedAt` and `snoozedUntil` to null. Setting a cycle on a Triage issue is refused: "Accept this issue before adding it to a cycle." Cycle inheritance from a parent and cycle auto-add skip Triage issues.

With triage off, giving the Triage status is `INVALID_INPUT`: "Triage is off for ENG. Turn it on in team settings, or pick another status."

### 4.3 Leaving

Any change to a status outside Triage leaves it: the four actions, the status picker, board drag, bulk edit, a duplicate relation or a team move. Every path sets `triagedAt = now` and clears `snoozedUntil`, with `triageSideEffects(from, to, now, issue)` next to `statusSideEffects`, and emits `issue.triaged` beside `issue.updated`.

| Action | Result | `outcome` |
|---|---|---|
| Accept | the team's default status, or the status given | `accepted` |
| Decline | the team's first Canceled status, with the comment if given | `declined` |
| Duplicate | the Duplicate status and a `duplicate` relation (SPEC-030 §4) | `duplicate` |

A plain status change maps to an outcome by category: Canceled is `declined`, Duplicate is `duplicate`, all others `accepted`.

*As built (2026-12-30).* `issue.automate` leaves a Triage issue alone, as auto-close does. Sub-issue progress ("1/5") still counts Triage sub-issues, since sub-issue lists show them. Snoozing has no undo.

### 4.4 Snooze

`snoozedUntil` hides the issue from the queue **for everyone** until then. As in SPEC-040 §4.5 no job runs: an issue is snoozed while `snoozedUntil > now`. **A new comment ends the snooze** in the comment's transaction. Same choices and limits as SPEC-040 §4.5.

### 4.5 Turning triage off

The team's Triage issues, archived and deleted ones included, move to the default status with `triagedAt = now`, in the same transaction, through `repo.updateWhere`. It is a settings cascade: no history, no events, no notifications. The dialog names the count first. The Triage page and sidebar item disappear; `triageResponsible` is kept for the next time.

### 4.6 Hidden from normal views

One domain function, `showsTriage(filter, statuses)`, used by the client lists and by `issue.list`, `issue.count` and `issue.groupBy`: Triage issues are left out **unless the filter names Triage**, by an `eq` or `in` condition, at any depth, on `status` (the Triage status, by id or name) or `status.category` (`triage`), or asks for an issue's sub-issues with such a condition on `parent`. A negative condition doesn't count. The three operations also take `includeTriage?: boolean`.

| Leaves them out | Shows them |
|---|---|
| Team tabs, custom views, label pages, project issues, profile lists, My issues → Assigned | The Triage page, My issues → Created and Subscribed, search, the issue page, sub-issue lists, relations, mentions, the archive, Recently deleted |

Project and cycle progress leave Triage issues out. Auto-close never touches them (already so).

## 5. Sync & permissions

- No new model and no new group. A triage issue has the groups of any issue, so its non-member creator keeps seeing it on a public team.
- **Who may act:** members of the team and Admins who can see the issue (permissions §3.3). Everyone else gets `FORBIDDEN`: "Only members of ENG can review its triage issues." The check covers **every** path out of Triage and into it by status change: `issue.update`, `issue.bulkUpdate` (that issue is skipped), `relation.create {type: duplicate}` with the Triage issue as source, and `issue.moveTeam`. Other fields and comments stay open to anyone who can see the issue.
- **Private teams:** only members can see or create there, so everything enters by a member's choice. A non-member's attempt is `NOT_FOUND`, as for an unknown team: the triage messages above are never reached.
- `triage_new` notifications go only to responsible **current members**; removing a membership deletes the flag with it.
- **Lock order.** `triage.accept` and any change that sets the Triage status lock the team row `FOR SHARE` before the issue; `issue.create` already shares it; `team.updateTriage` takes it `FOR NO KEY UPDATE`. So no issue enters Triage after it was turned off.

## 6. API

| Operation | Input → output | Permission and notes |
|---|---|---|
| `triage.list` | `{team, includeSnoozed?, cursor?, limit?}` → connection of IssueSummary with `snoozedUntil` | `p.any()`. Newest first by `createdAt` |
| `triage.accept` | `{issue, status?: StatusRef}` → issue | §5. `status` may not be Triage, Canceled or Duplicate: `INVALID_INPUT` "Pick a status that keeps the issue open or done." |
| `triage.decline` | `{issue, comment?: Markdown or JSON}` → issue | The comment is written by the comment core in the same transaction, before the status change |
| `triage.snooze` | `{issue, until: datetime \| null}` → issue | |
| `team.updateTriage` | `{team, enabled?: bool, responsible?: UserRef[] (0–50)}` → `{triageEnabled, responsible, moved}` | `p.teamMember(team) \|\| p.admin()`. `responsible` replaces the list; each must be a member |

- Marking as duplicate is the existing `relation.create {type: 'duplicate'}`.
- `accept`, `decline` and `snooze` on an issue that isn't in Triage: `CONFLICT` "This issue is no longer in triage."
- All but `team.updateTriage` are optimistic. Accept, decline and duplicate are undoable: the inverse sets the Triage status back by `issue.update`. A decline's comment stays.
- `team.updateTriage` emits `team.updated`.
- **Events.** `issue.created` and `issue.updated` carry `data.triage: true` when the issue enters Triage. `issue.updated` carries `data.triaged: true` when it leaves, with `issue.triaged {data: {outcome}}`. History: the usual status change.

## 7. UI

- **Sidebar:** Triage is the first item under a team with triage on, for its members, with the number of unsnoozed issues.
- **`/team/:key/triage`:** `SplitView` (SPEC-040 §7) with the queue on the left and the embedded issue on the right. Rows: priority, identifier, title, creator, age. Newest first. Display menu: Show snoozed (off); snoozed rows show a clock and the time. A non-member of a public team can open the page and read it, without the action bar.
- **Action bar** above the issue, on the Triage page and on the issue page of any Triage issue: Accept `1`, Decline `2`, Duplicate `3`, Snooze `H`. While snoozed it reads "Snoozed until Mon 9:00" with "End snooze".
- **Decline** opens a small dialog with a comment box; `Mod+Enter` declines. **Duplicate** opens the issue picker of `M` `D`. **Accept** needs no dialog.
- **Selection:** with rows selected, `1` and `2` run `issue.bulkUpdate` with the status, without a comment; `3` and `H` need one issue.
- **Commands:** the four actions, "Go to ENG triage", and `G` `T` with the team rule of `G` `E`; when that team has triage off, a toast says "Triage is off for ENG."
- **Status pickers** list Triage first when the team has triage on. For a non-member it isn't changeable on a Triage issue.
- **Composer:** for a non-member's new issue the status pill is fixed to Triage with the tooltip "ENG reviews new issues first", and the cycle pill is hidden.
- **Settings → team → Triage:** the switch, and "Notify these members about new triage issues" (a member picker). Turning off: "Turn off triage? 7 issues will move to Backlog." The workflow page shows the Triage group when triage is on.
- **Empty:** "Nothing to triage", "Issues from people outside ENG show up here."
- Below 768 px: one column, with the action bar at the bottom.

## 8. Edge cases

- **E-1** Two members act on one issue at once: the second gets `CONFLICT` "This issue is no longer in triage." and sees the first one's result.
- **E-2** Triage is turned off while a non-member's create runs: it either lands in Triage and is moved with the rest, or gets the default status.
- **E-3** The creator joins the team after filing: the issue stays in Triage.
- **E-4** A composer opened before triage was turned on sends a status: the refusal of §4.2, and the text is kept.
- **E-5** A comment arrives while the issue is snoozed: it is back in the queue at once.
- **E-6** The default status changes while Accept runs: the status read under the team lock is used.
- **E-7** Undoing an accept after triage was turned off is refused with the message of §4.2.
- **E-8** A Triage issue is archived or deleted and later restored with triage on: it returns to Triage. Archiving never happens to it (auto-archive takes closed issues only).
- **E-9** An issue is created assigned to someone and in Triage: the assignee is notified, and Assigned doesn't list it until it is accepted.
- **E-10** A user drags a Triage card on a board that filters for Triage: the same rules as a status change.

## 9. Acceptance criteria

- **AC-1** With triage on, every issue created by a non-member lands in Triage by every path (composer, sub-issue, bulk create, API, MCP, team move), and a member's doesn't unless they choose it.
- **AC-2** Accept, decline, duplicate and snooze do what §4.3 and §4.4 say, by key and by command.
- **AC-3** Only members of the team and Admins who can see the issue can move an issue into or out of Triage, by any operation.
- **AC-4** Triage issues are in none of the lists, counts and groups of §4.6's left column, and appear when the filter names Triage; client and server agree (property test).
- **AC-5** A snoozed issue leaves everyone's queue and count, and returns at its time or on a new comment.
- **AC-6** `triagedAt`, `snoozedUntil` and `cycleId` follow INV-14 and INV-27 after any sequence of operations (property test).
- **AC-7** Responsible members get one notification per new triage issue, and the creator gets one with the outcome.
- **AC-8** Turning triage off moves every Triage issue to the default status with no events, and no issue can enter afterwards.
- **AC-9** For a private team with triage on, a non-member learns nothing: every triage operation, message and count answers as for an unknown team or issue.
- **AC-10** Accept, decline and duplicate can be undone.
- **AC-11** Team settings show and change triage and its responsible members.

## 10. Metrics / perf budget

The Triage page renders 500 issues from the replica in under 100 ms. Turning triage off with 1,000 issues takes under 2 s.

## 11. Open questions

| # | Question | Recommendation (builders use it meanwhile) |
|---|---|---|
| Q1 | May a non-member choose another status when creating an issue for a team with triage? Linear lets templates override it; its docs don't say more. | **No.** FR-TRI-01 says these issues land in Triage, and a way round it empties the feature. |

## 12. Changes to other docs

Not applied yet.

| Doc | Change |
|---|---|
| domain-model §6, §7 | INV-27. `triage` mutations stay as listed; `team`: add `team.updateTriage`. |
| state-machines §1, §3 | Any status change out of Triage counts as accept, decline or duplicate. "Snoozed → InTriage" is derived from the clock. "Move to triage" is picking the Triage status. |
| permissions §3.3 | "Triage actions" includes any status change into or out of Triage. |
| permissions §5 | New item for AC-9: `triage-leak.int.test.ts`. |
| events.md | `data.triage` and `data.triaged`; `issue.triaged {data: {outcome}}`. |
| SPEC-010 §7 | Triage on the workflow page when it is on. |
| SPEC-011 §4.6 | "Never Triage" applies only while triage is off; `includeTriage` on list, count and group. |
| SPEC-020, SPEC-021, SPEC-023 | §4.6 of this spec for lists, filters and My issues. |
| SPEC-031 §4 | Team moves into a team with triage. |
| SPEC-032 | Triage issues take no cycle. |
