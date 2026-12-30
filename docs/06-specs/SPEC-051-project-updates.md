# SPEC-051: Project updates and health

Status: **Draft** · Milestone: **M5** · Date: 2026-12-30 · Covers: FR-UPD-01…05 · Plan: [PLAN-051](../07-plans/PLAN-051-project-updates.md) · Depends on: [SPEC-040](SPEC-040-subscriptions-inbox-notifications.md) (Draft) for delivery to the inbox and by email

## 1. Problem & goal

People outside a project need to know if it is going well without reading its issues. A project update is a short post with a health value, plus the facts that changed since the last one. Leads get a reminder when it's time to write.

## 2. Scope / non-scope

In: posting, editing and deleting updates; health; the automatic change summary; comments and emoji reactions on an update; the workspace reminder schedule; updates on initiatives (FR-UPD-05, Could, last slice); the health property on projects.

Out: "Update missing" (FR-UPD-06, v2), per-project schedules, reminders for initiatives, initiative change summaries, Slack, files and images in updates, threaded or resolvable comments, reactions on comments, mentions inside updates. The inbox itself, notification rows, settings and email are SPEC-040's; §6.1 only lists the types it leaves to M5.

## 3. User flows

- **Post.** "New update" on the project page (or "Create project update…" in `Mod+K`) opens a composer: a health picker (preset to the last health, On track the first time), an editor, and "Visible to everyone in the workspace" or "Visible to <Team>". `Mod+Enter` posts.
- **Read.** The newest update is at the top of the project's Overview. The Updates tab lists all of them, newest first.
- **React and comment.** Under an update: reaction chips with the emoji picker, and a flat list of comments with a comment box.
- **Edit and delete.** From the update's `…` menu. Your own update can be edited ("edited" is shown). Deleting asks first and can't be undone.
- **Remind.** An Admin turns reminders on in Settings → Project updates: day, hour, every week or every two weeks. The lead gets the reminder in their own timezone.

## 4. Domain changes

### 4.1 Synced model

| Model | Load | Fields |
|---|---|---|
| ProjectUpdate | eager, metadata only | id, projectId?, initiativeId? (exactly one is set), authorId, actorKind (`user` \| `api` \| `mcp`), health (`on_track` \| `at_risk` \| `off_track`), version (from 1), activityVersion (from 1), commentCount, changes (json?, §4.3), editedAt?, createdAt, updatedAt |

`version` goes up with each edit of the update. `activityVersion` goes up with each edit, comment write and reaction change: it tells clients to read the update again. The row never holds text written by a person, apart from milestone names in `changes`.

A project's or initiative's **health** is its newest update's (`createdAt`, then id), or none. It isn't stored anywhere else.

### 4.2 Server-only tables

| Table | Columns |
|---|---|
| `project_update_content` | updateId (PK), body (editor JSON, ≤ 50 KB), snapshot (json, §4.3) |
| `project_update_comments` | id, updateId, userId, actorKind, body (editor JSON, ≤ 50 KB), version, editedAt?, createdAt, updatedAt |
| `project_update_reactions` | (updateId, userId, emoji) PK, createdAt |
| `project_update_reminders` | (projectId, dueOn date, stage 0–2) PK, sentAt |

They reference `project_updates` (the last one `projects`) with `ON DELETE CASCADE`. None is synced, so nothing is lost from `sync_log`. Text is read with `projectUpdate.list` and `projectUpdate.get`, as the project overview is read today (Q1).

### 4.3 The change summary (FR-UPD-02)

At creation, in the same transaction, the server stores a **snapshot** and compares it with the snapshot of the newest remaining update of the project. The result is `changes`, fixed from then on. The first update has `changes: null`.

- **Snapshot:** scope and completed totals (count and points), percent (`completionRatio`, rounded), leadId, startDate, targetDate, and for each milestone its id, name, targetDate, scope count and completed count.
- **`changes`** holds only what differs: `progress {from, to}` when the percent moved by **more than 2 points**, `lead {from, to}` (ids), `startDate {from, to}`, `targetDate {from, to}`, `milestonesCompleted [names]`. A milestone is completed when its scope is above 0 and all of it is completed. Nothing different gives `{}`.

**What the numbers count.** Stored numbers reach everyone who can see the project, so they count only issues that this whole audience can see: in a public project, the issues of its **public teams**; in a private project, its one team's. They never use the author's own view, and private teams' issues in a public project are left out without a word. Scope rules are SPEC-033 §5.3's.

### 4.4 Reminders (FR-UPD-04)

`Workspace.updateReminder` (it exists, unused) becomes `{ weekday: 0–6, hour: 0–23, everyWeeks: 1 | 2, since: timestamp } | null`. 0 is Sunday. `since` is set by the server whenever the schedule changes. Null, the default, is off. With `everyWeeks: 2` the reminder falls in even weeks, counted in Monday weeks from the one that holds 1970-01-01 (week 0).

For each live, unarchived project **In progress** with an active lead who can see it, in the **lead's timezone**:

| Stage | When, at `hour` |
|---|---|
| 0 | The scheduled day |
| 1 | The next working day (Monday to Friday) after stage 0 |
| 2 | Two working days after stage 1 |

A stage is sent when its instant is after `since` and at most 24 h ago, it hasn't been sent for this project and scheduled day, and no update was posted later than 24 h before stage 0. An hour that a clock change skips means the first instant after it. Computed by one pure function, `dueReminder`.

The job `project-update-reminders` runs hourly (`3 * * * *`) and calls ⚙️ `projectUpdate.remind` for each candidate. The operation decides again under the project's lock, inserts the `project_update_reminders` row and emits `project_update.reminder_due`. SPEC-040 turns the event into an inbox notification, and an email when SMTP is configured (§6.1). Until that is built, the event has no consumer.

**Lock order.** Project or initiative row (`FOR NO KEY UPDATE` to post, else `FOR SHARE`) → ProjectUpdate row (`FOR NO KEY UPDATE`).

## 5. Sync & permissions

- **Groups:** a ProjectUpdate has its project's groups (SPEC-033 §5.1), or `workspace` for an initiative's. Every read of text, comments or reactions goes through the update's visibility first.
- **When a private project becomes public,** its updates are rewritten with the new groups, and in the same transaction `changes` is set to null and each snapshot is removed: those numbers counted a private team's issues. The next update then has `changes: null`. The confirm dialog says that updates and their comments become visible too.
- **Reminder for a private project:** sent only if the lead is a member of its team.
- **Keys:** a key limited to some teams reaches an update only through one of its project's teams, as SPEC-033 §5.4. It reads initiative updates and can't write them.

| Action | Who |
|---|---|
| Post, comment, react | Anyone who can see the project or initiative |
| Edit an update or comment | Its author |
| Delete an update or comment | Its author, or an Admin who can see it |
| Change the reminder schedule | Admin |

**Offline:** health, dates and change summaries render from the replica. Text shows "This update is available online". Posting, editing, commenting and reacting need a connection, and their controls say so.

## 6. API

New references `ProjectUpdateRef` and `ProjectUpdateCommentRef` (uuid). Operations are in the `update` domain. The exported constants start with `projectUpdate…`; `projectUpdate` itself is already `project.update`'s.

| Operation | Input | Output |
|---|---|---|
| `projectUpdate.list` (query) | `listInput`, exactly one of `project`, `initiative`. Order: newest first, fixed | connection of Update: the synced fields, `body {markdown, json}`, `reactions` (chips, as SPEC-013 §6.1) |
| `projectUpdate.get` (query) | `update` | Update with `comments[] {id, userId, actorKind, body, version, editedAt, createdAt}`, oldest first, at most the newest 200 |
| `projectUpdate.create` | `id?`, exactly one of `project`, `initiative`, `health`, `body` (Markdown or JSON) | Update |
| `projectUpdate.update` | `update`, `health?`, `body?`, `baseVersion` | Update |
| `projectUpdate.delete` | `update` | `{id}` |
| `projectUpdate.setReaction` | `update`, `emoji`, `reacted` | chip, as `reaction.set` |
| `projectUpdate.addComment` | `id?`, `update`, `body` | Comment |
| `projectUpdate.updateComment` | `comment`, `body`, `baseVersion` | Comment |
| `projectUpdate.deleteComment` | `comment` | `{id}` |
| ⚙️ `projectUpdate.remind` | `project` | `{outcome: 'none' \| 'sent'}` |
| `workspace.update` | gains `updateReminder: {weekday, hour, everyWeeks} \| null` | Workspace, with `updateReminder` |
| `project.get` | | gains `latestUpdate {id, health, authorId, createdAt} \| null` |

`projectUpdate.addComment` also accepts a key's Create comments permission. Deletes are destructive.

| Error | When |
|---|---|
| `INVALID_INPUT` "Write something in the update first." / "Write a comment first." | Empty body |
| `INVALID_INPUT` "This update is too long. Keep it under 50 KB." | Body too large |
| `INVALID_INPUT` "Images and files can't be added to updates yet." | A file or image node |
| `INVALID_INPUT` with `REACTION_MESSAGES` | Not one emoji, or a 21st distinct one |
| `CONFLICT` "This project is deleted. Restore it first." | Any write under a deleted project or initiative |
| `CONFLICT` "This was changed in another tab. Reload it and try again." | A stale `baseVersion` |
| `FORBIDDEN` "Only the author can edit this update." / "…this comment." | Editing someone else's |

**Events** (ids and health only, never text): `project_update.created`, `.updated`, `.deleted` and `.comment_created`, with subject `{type: 'project_update', id}` and data `{projectId, initiativeId}` (`commentId` for a comment); and `project_update.reminder_due`, with the project as its subject and data `{dueOn, stage}`.

### 6.1 Notification types for SPEC-040

SPEC-040 §2 leaves the project update types to M5. They use its rows, rules and settings as they are: the group key is `project:<id>`, the actor is never notified, and only people who can see the project when the notification is written get one.

| Type | Event | Recipients |
|---|---|---|
| `project_update` | `project_update.created` on a project | Its lead and members |
| `project_update_comment` | `project_update.comment_created` on a project's update | The update's author and earlier commenters |
| `update_reminder` | `project_update.reminder_due` (no actor) | The project lead |

One new settings category, `projectUpdates`, on by default, covers the three. Such a row opens the project's Updates tab. Initiative updates notify nobody: SPEC-040 has no initiative rows, and FR-INB-02 doesn't ask for them.

## 7. UI

- **HealthDot** (`packages/ui`): On track `--success`, At risk `--warning`, Off track `--danger`, none `--text-tertiary` (design-system §2.2). Each state also has its own shape, so color isn't the only signal, and a text label.
- **Overview:** the latest update card above the description: health, author, relative time, summary line, body, reactions, comment count. With none: "No updates yet" and "New update".
- **Updates tab** (`/project/:id/updates`): cards newest first, comments open in place. `/project/:id/updates/:updateId` scrolls to one and is what "Copy link" gives.
- **Summary line,** before the body: "Progress 40% → 55% · Target date Mar 1 → Mar 15 · Beta completed". A viewer in a private team that takes part sees "Counts public teams' issues" on the progress part.
- **Card menu:** Edit, Copy link, Copy as Markdown, Delete…. "Delete this update? Its comments are deleted too."
- **Projects list:** the Health column and its filter, group and property come from SPEC-052's view state.
- **Settings → Project updates** (Admin; others see it read-only): "Remind project leads" switch, "Every week / Every 2 weeks", day, hour, and "Sent in each lead's timezone, to projects in progress."
- **Live reading:** an open card reads its update again when `activityVersion` rises. A failed read shows "Couldn't load this update" with "Try again".
- No new shortcut: every action is in `Mod+K` on the project page. `Mod+Enter` sends and `Esc` leaves the composer, asking before it drops text.

## 8. Edge cases

- **E-1** Two people post at once: they serialise on the project row, and the second compares with the first.
- **E-2** The newest update is deleted: health falls back to the one before. Other updates' summaries don't change.
- **E-3** An update is deleted while someone comments: the comment gets `NOT_FOUND`, and its text stays in the box.
- **E-4** A milestone in a summary is later renamed or deleted: the summary keeps the old name.
- **E-5** The lead changes between stages: later stages go to the new lead. Nobody gets the same stage twice.
- **E-6** The server was down at the hour: the reminder is sent on the next run within 24 h, else skipped.
- **E-7** The lead posted within 24 h before stage 0, or after it: no more reminders for that scheduled day.
- **E-8** The schedule is turned on after today's hour: nothing is sent until the next scheduled day.
- **E-9** A project with no counted issues: percent is 0 and no progress line appears.
- **E-10** A participating public team turns private (M7): later snapshots leave it out. `team.setPrivacy` must clear `changes` and snapshots of the updates of its projects. M7 obligation.
- **E-11** A project is purged: its updates are deleted with logged deletes, and their text goes with them.

## 9. Acceptance criteria

- **AC-1** Anyone who can see a project can post an update with a health and text. It appears in another tab by delta, on the Overview and in the Updates tab.
- **AC-2** A project's health is its newest update's everywhere it is shown, and changes when that update is edited or deleted.
- **AC-3** Only the author edits. The author or an Admin deletes. A stale edit is refused.
- **AC-4** The summary lists exactly the changes of §4.3 since the previous update, with progress only above 2 points.
- **AC-5** In a public project, stored numbers are the same with and without a private team's issues in it, whoever posts.
- **AC-6** A non-member receives nothing of a private project's updates by bootstrap, catch-up, deltas or any read; every operation answers `NOT_FOUND`, worded like an unknown id. An Admin outside the team gets the same.
- **AC-7** Making a private project public delivers its updates to everyone with no summary and no snapshot left.
- **AC-8** Comments and reactions can be added, edited and removed by the rules of §5, and an open card in another tab shows them.
- **AC-9** `dueReminder` gives the stages of §4.4 for any timezone, schedule and clock change (property test).
- **AC-10** A reminder event is emitted once per project, scheduled day and stage, also when two workers run at once, and only for projects and leads that qualify.
- **AC-11** Only an Admin can change the schedule. Off is the default.
- **AC-12** An initiative takes updates with health, comments and reactions, and its health shows on the list and page.
- **AC-13** With SPEC-040 built, the three types of §6.1 reach exactly their recipients, and nobody who can't see the project.
- **AC-14** No event, log line or error holds an update's or comment's text.

## 10. Metrics / perf budget

10,000 updates add < 4 MB to the eager replica. `projectUpdate.list` (25) < 100 ms and `create` < 150 ms server time with 2,000 issues. The reminder run for 1,000 projects < 5 s.

## 11. Changes to other docs (not applied)

| Doc | Change |
|---|---|
| New ADR (next free number) | Update text, comments and reactions are server-only and read online; the synced row is metadata. Replaces "ProjectUpdate: content" |
| sync-protocol §2 | Move ProjectUpdate to **eager** (metadata only) |
| domain-model §4.1 | `updateReminder` as §4.4 |
| domain-model §4.8 | Drop `projectUpdateId` from Comment and Reaction: updates have their own tables |
| domain-model §4.12, §7 | ProjectUpdate as §4.1 (no `deletedAt`, `body` or `progressSnapshot`); the operations of §6 |
| events.md | The events of §6. Recipients as §6.1 (no "subscribers": projects have no subscriptions) |
| SPEC-040 §4.3, §4.6 | The three types and the `projectUpdates` category. `projectUpdateId` on Notification isn't needed |
| permissions §2, §3.4 | "Project updates inherit the project's groups; their text is read through them." Rows for comments and the schedule |
| permissions §5 | New item: **Project updates** (AC-5 to AC-7, AC-13, AC-14), `project-update-leak.int.test.ts` |
| SPEC-013 §2, §4.1 | Comments on updates are SPEC-051's, not `comment.*` |
| SPEC-033 §5.2 | The make-public dialog names updates; the transition rewrites them |
| ADR-0024 / 0037 list | New queue `project-update-reminders` (in the same new ADR, or its own) |
| M7 plan | Obligation of E-10 |

## 12. Open questions

| # | Question | Recommended (used meanwhile) |
|---|---|---|
| Q1 | Update text, comments and reactions would be readable **only online**. The accepted sync protocol lists them as cached content, and SPEC-045 S1 (Draft) is about to make that possible for projects. Accept online-only for M5? | **Yes.** Health, dates and summaries still work offline, one set of tables serves projects and initiatives (a content model has a single parent model), and M5 doesn't wait for a sync-core slice. Adding the cache later changes no operation |

## Decisions

| # | Date | Decision |
|---|---|---|
| D1 | 2026-12-30 | (Draft) Stored numbers count only what the whole audience can see (§4.3) |
| D2 | 2026-12-30 | (Draft) Reminder timing, nudges and the 24 h rule copy Linear's docs. Off by default |
| D3 | 2026-12-30 | (Draft) One flat comment list per update. Deletes are permanent |
