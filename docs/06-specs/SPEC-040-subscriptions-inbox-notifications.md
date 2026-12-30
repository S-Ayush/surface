# SPEC-040: Subscriptions, inbox and notifications

Status: **Draft** · Milestone: **M4** · Date: 2026-12-30 · Covers: FR-INB-01…05, FR-NAV-10 (Subscribed) · Plan: [PLAN-040](../07-plans/PLAN-040-subscriptions-inbox-notifications.md) · Related: [SPEC-041](SPEC-041-mentions.md), [SPEC-042](SPEC-042-triage.md)

## 1. Problem & goal

People must learn that something needs them without watching every issue. The Inbox collects those events, one row per issue, and never shows anything the person can't open.

## 2. Scope / non-scope

In: subscriptions to issues; the Inbox and its actions; snooze; notification settings; an email digest through the workspace's own SMTP server; the Subscribed tab of My issues.

Out:
- Reminders (FR-INB-07), the Priority tab (FR-INB-08), browser and desktop notifications (FR-INB-06), view subscriptions (FR-VIEW-12): all v2 in the PRD. See Q1.
- Project updates (FR-INB-02, last item): the posts themselves arrive in M5, and their notification type arrives with them.
- Showing or managing other people's subscriptions. Subscriptions are personal data (permissions §3.4), so nobody sees who else follows an issue. Linear shows them.
- Events in events.md that no v1 PRD row asks for: team moves, auto-archive, blocking relations, team membership, sign-ups and role changes notify nobody in M4.

## 3. User flows

1. **Follow.** Creating, being assigned, being mentioned in, or commenting on an issue subscribes you. `Shift+S`, the bell button on the issue page and the ⋯ menu subscribe or unsubscribe.
2. **Read.** `G` `I` opens the Inbox: a list on the left, the issue on the right. `J` / `K` move, and showing a row's issue marks it read.
3. **Clear.** `U` toggles read, `Alt+U` reads all, `H` snoozes, `Backspace` deletes, `Shift+Backspace` deletes all read ones.
4. **By email.** If you leave notifications unread, one email lists them.
5. **Settings → Notifications** chooses which events notify, and which are emailed.

## 4. Domain changes

### 4.1 Models

Both are eager, user-scoped models in `user:<userId>` only. Like `Recent`, they declare no `groups`, no `refs` and no foreign key to the issue, project or document, and hold ids only: never a title, name or comment text.

**Subscription**, table `subscriptions`

| Field | Type | Rules |
|---|---|---|
| id | uuid | `subscriptionId(issueId, userId)`: a UUIDv5 with its own namespace, so the optimistic and server rows agree |
| userId | uuid | FK `users`, RESTRICT |
| issueId | uuid | |
| reason | `creator` \| `assignee` \| `mention` \| `commenter` \| `manual` | The first reason. Never changed later |
| active | bool | False: the user unsubscribed |
| createdAt, updatedAt | timestamp | |

Unique (`userId`, `issueId`). Index on `issueId`.

**Notification**, table `notifications`

| Field | Type | Rules |
|---|---|---|
| id | uuid | UUIDv7 from the server |
| userId | uuid | FK `users`, RESTRICT |
| groupKey | text | `issue:<id>`, `project:<id>` or `document:<id>` |
| issueId, projectId, documentId | uuid? | Exactly one is set (check constraint). Documents: SPEC-043 |
| type | enum §4.3 | The newest entry's type |
| actorId | uuid? | The newest entry's actor. Null: the system |
| commentId | uuid? | The newest entry's comment |
| entries | json | `NotificationEntry[]`, oldest first, at most 10 |
| eventCount | int ≥ 1 | Events since the row was last read, dropped entries included |
| lastEventAt | timestamp | |
| readAt | timestamp? | Null: unread |
| snoozedUntil | timestamp? | |
| createdAt, updatedAt | timestamp | |

`NotificationEntry = { type, actorId: uuid | null, commentId: uuid | null, statusId: uuid | null, outcome: 'accepted' | 'declined' | 'duplicate' | null, at: ISO time }`.

Unique (`userId`, `groupKey`). Indexes on `issueId`, `projectId`, `documentId` (partial, not null) and (`userId`, `lastEventAt`).

**Server-only.** `event_outbox.notified_at` (timestamp, null). Table `notification_email_state` (`user_id` primary key, `last_digest_at` not null).

### 4.2 Subscription rules

A user is **subscribed** to an issue when their row is active, or when they have no row and are the issue's creator or assignee. The second half covers issues older than M4, so there is no backfill. One pure function, `isSubscribed`, holds the rule for client and server.

Auto-subscribe runs in the transaction of the change (§5.1). It inserts a row only when the user has none, so it never re-subscribes someone who unsubscribed:

| Event | Subscribes | Reason |
|---|---|---|
| `issue.created` | the creator, the assignee | `creator`, `assignee` |
| `issue.updated` with a new assignee | the new assignee | `assignee` |
| `comment.created` | the author | `commenter` |
| any event with `data.mentioned` (SPEC-041) on an issue or its comments | the mentioned users who can see the issue | `mention` |

System changes follow the same table. Inactive users are skipped.

### 4.3 Who is notified

| Type | Event | Recipients | Settings category |
|---|---|---|---|
| `mentioned` | `data.mentioned` on an issue, comment, project or document event | the mentioned users | mentions |
| `assigned` | `issue.created` with an assignee, or a new assignee | the assignee | assignments |
| `triage_new` | `issue.created` or `issue.updated` with `data.triage = true` (SPEC-042) | the team's triage-responsible members | triage |
| `triage_outcome` | `issue.triaged` (SPEC-042) | the creator | triage |
| `status_changed` | `changes.statusId` into Completed, Canceled or Duplicate from another category | subscribers. With `data.triaged = true` the creator is left out: they get `triage_outcome` | statusChanges |
| `made_urgent` | `changes.priority` to 1 | the assignee | statusChanges |
| `commented` | `comment.created` | subscribers | comments |

*A `triage_new` or `triage_outcome` that repeats the row's last one of that type and outcome within 10 minutes adds nothing, read or not, so an action undone and done again isn't notified twice. An issue back in Triage within 10 minutes of leaving it carries `data.returned = true` and sends no `triage_new`. After that it is a new stay: it notifies again, and a second decline reaches the creator. The server can't tell an undo from a change by hand, so a time window stands for "the same action" (2026-12-30, SPEC-042).*

Rules, in order:
1. The actor is never a recipient (for an API key, its owner).
2. Only active users **who can see the record when the notification is written** (§5.2).
3. The category is on in the user's settings.
4. One event adds at most one entry per user: the first matching row of the table that rule 3 allows wins. A category that is off doesn't silence a later match.
5. Mention, assignment and triage don't need a subscription. Someone who unsubscribed still gets them.

### 4.4 One row per issue

A new event for a (user, group) with a row updates that row, read or not:
- **Unread row:** append the entry (drop the oldest past 10), `eventCount + 1`.
- **Read row:** `entries` becomes the new entry alone, `eventCount` 1, `readAt` null.
- Both: `type`, `actorId`, `commentId` and `lastEventAt` follow the new entry. `snoozedUntil` is unchanged: a snoozed row stays hidden until its time, as in Linear.
- Events can be handled out of order (a retry). An older event than the row's `lastEventAt` joins the entries in time order, and `type`, `actorId`, `commentId` and `lastEventAt` stay.
- An unread row that already holds a `mentioned` entry with the same `commentId` (null for a description) and the same actor is not changed by another one, so removing and re-adding a mention doesn't notify twice.

### 4.5 Snooze

Snoozing sets `snoozedUntil` and clears `readAt`. Nothing runs when the time comes: a row is **snoozed** while `snoozedUntil > now`, and after that it is an ordinary unread row. Rows sort by `effectiveAt = snoozedUntil if set and past, else lastEventAt`, newest first, then `id`. An event after the snooze ended clears `snoozedUntil`. Client and server share `notificationState(row, now)`. The client re-evaluates at the nearest `snoozedUntil`.

`until` must be in the future and at most 1 year ahead. Choices in the user's time zone: In 1 hour, Tomorrow (09:00), Next week (Monday 09:00), In a month (09:00), Custom date and time.

### 4.6 Settings

Stored in `UserPreferences.values.notifications`:

```
{ inbox: { assignments, mentions, comments, statusChanges, triage },   // booleans
  email: { enabled, assignments, mentions, comments, statusChanges, triage } }
```

Every value defaults to true. `readNotificationSettings(values)` reads each field on its own, like `readPreferences`. A category off for the Inbox makes no notification, so it isn't emailed either. Turning a category off leaves existing rows.

## 5. Sync & permissions

### 5.1 In the transaction of the change

One post-handler check (executor step 10) reads the buffered events and, through the repo:
1. applies §4.2;
2. **removes what someone can no longer see:**

| Event | Deletes |
|---|---|
| `team.member_removed` from a private team | that user's Subscription and Notification rows for the team's issues, documents and private projects (with their documents) |
| `issue.updated` with `changes.team` into a private team | the rows on that issue of every user outside that team |
| `issue.deleted`, `project.deleted`, `document.deleted` | every Notification of it; for a project, of its documents too. Subscriptions stay, so restoring brings them back |

Issue purge gets two purge steps, Notification and Subscription, each `D` logged only to its owner. Project and document purge delete any notifications left.

Every Subscription write happens under its issue's row lock. `subscription.set` takes it with `lockIssueForWrite` in `cascade` mode, so an archived issue can be unsubscribed. `subscribed: true` on a deleted issue is `CONFLICT`.

### 5.2 Fan-out

At step 11 the executor queues the ids of events that §4.3 can match on `notification-fanout`, on the operation's own connection, at most 100 ids per job. The payload is ids only. The worker runs `notification.fanOut {event}` as the system actor, one transaction per event:

1. Lock the outbox row `FOR UPDATE`. Stop if it is gone or `notified_at` is set.
2. Lock the issue's team row `FOR SHARE`, then the issue `FOR NO KEY UPDATE`, so one issue's events run one at a time. If the issue's team is not the one just locked, answer `CONFLICT` and the job retries. For a project: its lead team, then the project. For a document: its team, or its project's lead team and project, then the document.
3. Stop if the issue, project or document is deleted or gone, or the event's comment is deleted or gone.
4. Compute recipients (§4.3). **Visibility:** every active user for a public team; the current TeamMembership rows for a private one. For a project or document, the same rule on its sync groups (`workspace`: everyone; `team:<id>`: its members).
5. Write the rows through the repo in ascending user id, and set `notified_at`.

`removeMember` and `issue.moveTeam` lock the same team and issue rows in a conflicting mode. So either the fan-out sees the change, or the cleanup of §5.1 sees the fan-out's rows. No notification survives lost access.

`notified_at` makes retries harmless. `processed_at` stays for webhooks.

Queue: 5 retries with backoff, polled every second, 20 jobs at a time and on again while a poll is full. `notification-prune` runs daily and calls `notification.prune {user}` per user: it deletes read rows older than 90 days, then keeps at most 2,000 rows, removing the oldest read ones first and the oldest unread ones next.

### 5.3 Permissions

Every operation acts on the actor's own rows. Another user's notification id is `NOT_FOUND`, worded as for an unknown id. For an API key limited to some teams: rows whose issue is in another team don't exist (`NOT_FOUND`, left out of lists), project rows follow SPEC-033 §5.4, and `notification.markAllRead`, `notification.deleteRead` and `notification.updateSettings` are `FORBIDDEN` (`p.allTeamsKey`).

## 6. API

Domain `personal`. Permission `p.any()` unless said otherwise.

| Operation | Input → output | Notes |
|---|---|---|
| `subscription.set` | `{issue: IssueRef, subscribed: bool}` → `{issue: uuid, subscribed}` | Reason `manual` for a new row. Setting the state that holds writes nothing. Optimistic. Inverse: the opposite call |
| `notification.list` | `{unread?: bool, includeSnoozed?: bool, notifications?: uuid[1..100], cursor?, limit? 1–100}` → connection of `{id, type, actor, entries, eventCount, lastEventAt, readAt, snoozedUntil, issue: IssueSummary \| null, project: {id, name} \| null, document: {id, title} \| null}` | Query. Visibility joined in SQL: a row whose record the actor can't see is left out and not counted |
| `notification.markRead` | `{notifications: uuid[1..200], read?: bool = true}` → `{}` | Ids already gone are skipped |
| `notification.markAllRead` | `{}` → `{count}` | Unsnoozed rows only |
| `notification.snooze` | `{notification: uuid, until: datetime \| null}` → `{}` | Null ends the snooze |
| `notification.delete` | `{notifications: uuid[1..200]}` → `{}` | Hard delete. `destructive` |
| `notification.deleteRead` | `{}` → `{count}` | Unsnoozed read rows only. `destructive` |
| `notification.updateSettings` | `{inbox?: partial, email?: partial}` → the whole settings | Merges into `UserPreferences.values` |
| `issue.lookup` | `{issues: uuid[1..100]}` → `{issues: IssueSummary[]}` | Query, domain `issue`. Visible, not deleted issues; every other id is left out with no word about it |
| ⚙️ `notification.fanOut`, `notification.prune`, `notification.sendDigest` | | System only |

All mutations but the system ones have an `optimistic` part. Inbox actions aren't on the undo stack.

Errors: `until` in the past: `INVALID_INPUT` "Pick a time in the future." Over a year: `INVALID_INPUT` "Pick a time within a year."

**Events.** Changed: `relation.create` of a duplicate emits `issue.updated` for the source issue with `changes.statusId`. No new event types.

### 6.1 Email digest

`notification-digest` runs every 5 minutes. With SMTP configured, for each active user with `email.enabled`, `notification.sendDigest {user}` runs in one transaction:
1. Lock the user's `notification_email_state` row. A missing row is inserted with `last_digest_at = now`, and nothing is sent.
2. **Eligible:** unread, not snoozed, newest entry's category on for email, that entry newer than the last time email or that category was turned on, the record visible to the user now, and not yet seen by a digest: `effectiveAt > last_digest_at`, or the newest entry reached the Inbox after it (below).
3. **Due:** the oldest eligible row is at least 60 minutes old, or an eligible row at least 5 minutes old is about an Urgent issue. A row's age counts from its first entry newer than `last_digest_at`, else from `effectiveAt`, so one that keeps getting events is not put off for ever.
4. When due, queue one job on the same transaction and set `last_digest_at` to now, or to the latest `effectiveAt` it covers if that is later.

**What is queued and what is sent.** The job holds the user, the time, and each row's id with its entry's time: no address, title or name. Right before SMTP the worker reads the database again and builds the email from what the person may see then. A row since read, snoozed, deleted, out of their sight or of a kind turned off is dropped. Nothing is sent if no row is left, if the person is deactivated or has turned email off, or if the job is more than 15 minutes old. A status is named only if it belongs to the issue's current team. Digest jobs have a lower priority than sign-in, reset and invite mail.

**Late events.** An event can be handled after a digest that covered its time: the fan-out lagged, or a retried older event made a read row unread again while the row kept the newer time (§4.4). The newest entry is such an event when the fan-out handled it (`event_outbox.notified_at`) after `last_digest_at`; it is then eligible once. The event is looked up by its time and subject, through the primary key (event ids are UUIDv7); one more than 7 days old is not looked for. When in doubt (two events of the same moment, one handled before the digest) it is left: a missed email is better than a repeated one.

**Never twice.** The state row's lock serialises two servers, and the job is queued on the transaction that records the time. It is sent again only when the server certainly did not take the message: no connection or greeting, or a refusal before `DATA`; up to 5 times (after 30, 60, 120, 180 and 300 s), within the 15 minutes. A digest that cannot be built, say for a database error, is queued again the same way, and the error is logged with the user id and code. A timeout, a dropped connection, any reply after `DATA`, a crash while sending, or a failure to queue the retry (logged as lost) loses that digest, and the rows stay in the Inbox.

**No backlog.** Turning email or a category back on emails only what happens afterwards (`notification.updateSettings` notes the time in the preferences). Without SMTP the job runs `notification.skipDigests`, which moves every digest clock to now, so setting SMTP up later sends nothing from before. Each run with SMTP first moves the clocks of deactivated users, so reactivating one sends nothing from before either.

New template `digest`, sealed like the others. Subject: "3 unread notifications in <workspace>", or for one row "ENG-42: Leo commented". At most 20 rows, each with the identifier, title, what happened, who did it and a link; then "and 5 more in your Inbox"; a button to the Inbox; and a line saying where to turn the email off. **It never contains comment or description text.** No images and no remote content. Each row says what its newest entry was. The log of a failed send holds no address and no title.

## 7. UI

- **Sidebar:** Inbox is the first item, with the number of unread, unsnoozed rows (99+ at most). `G` `I`, and "Go to inbox" in `Mod+K`.
- **`/inbox?n=<notification id>`:** `SplitView`, a shared component: list 360 px (resizable 280–480, kept per device), detail on the right. Below 768 px one column, where opening a row navigates to the issue page.
- **Row, two lines:** unread dot, actor avatar, `ENG-42` and title, status icon; then what happened, "and 2 more" when `eventCount > 1`, and a relative time. Wording: "Leo mentioned you", "Leo assigned the issue to you", "Leo commented", "Leo marked it as Done", "Leo made it urgent", "New issue in ENG triage from Dana", "Leo accepted / declined your issue", "Leo marked your issue as a duplicate". A null actor reads "Surface".
- **Issue data** comes from the replica, else from one `notification.list {notifications}` for the rows on screen, kept in memory only. A row whose record the server doesn't return is hidden and not counted.
- **Detail:** the issue page in `embedded` form: no breadcrumb header, no page title, no `J`/`K` stepping of its own (they move in the list). Its other page keys work: `Mod+Enter`, `Ctrl+M`, `Ctrl+Shift+I`, `Mod+Shift+U`, `Ctrl+L`. It scrolls to the comment of the row's newest entry once, opening its thread if it is resolved; a comment that arrives later does not move the page. A project or document row opens a short panel with a link to it.
- **Read:** a row is marked read once its issue has been shown for half a second, so holding `J` reads nothing it passes. So does having the full issue page open for 1 s. Nothing is marked while the window is hidden; it is checked again when the window is shown. A snoozed row is not marked by being shown (it would come back read). `U` marks a row unread, and it stays so until the row is shown again.
- **Unsent text:** a reply or a comment edit still being typed is kept on the device when another row is opened, restored on return, and cleared on sign out.
- After delete or snooze the next row is selected, else the previous one. Focus follows it, also when the row went because of another device; with no row left it goes to the empty state.
- **Delete all read** takes every read row, shown or not, and says how many.
- A list that failed to load is asked for again by "Try again" and when the window regains focus.
- The list is virtualised, so it stays quick at 2,000 rows.
- **Display menu** (per device): Show read (on), Show snoozed (off), Unread first (off).
- **Shortcuts, `inbox` scope:** as in shortcuts.md §3.5. `Enter` opens the issue page. In the detail pane, issue shortcuts act on the issue.
- **Empty:** "Nothing in your inbox", "Mentions, assignments and updates on issues you follow show up here."
- **Issue page:** a bell button in the Activity header, "Subscribe" / "Unsubscribe". `Shift+S` also works on the focused row and on a selection (all become subscribed unless all are). A selection with issues the device doesn't hold: `Shift+S` covers them; other bulk changes skip them and say how many and why.
- **My issues → Subscribed**, `/my-issues/subscribed`: issues with `isSubscribed` for the user, open and closed, with the same filters, display options and board as Created. Ids not in the replica come from `issue.lookup` in chunks of 100, kept in memory and re-read when the window regains focus. `MY_ISSUES_TABS` gains `subscribed`, so its display syncs like the other tabs'; that widens a database check, and until a migration does, the Subscribed display is kept on the device. Empty: "You aren't subscribed to any issues".
- **Settings → Account → Notifications:** a row per category with an Inbox and an Email switch, and the digest switch. Email switches are disabled when that category's Inbox switch or the digest is off. Without SMTP the email column is replaced by "Email isn't set up on this server."
- **Offline:** the Inbox renders from the replica; actions queue. A row whose issue isn't on the device reads "Available when online".

## 8. Edge cases

- **E-1** A member leaves a private team while a fan-out for one of its issues runs: whichever commits first, no row of theirs is left.
- **E-2** The fan-out job runs twice, or is retried after a crash: one entry.
- **E-3** A comment is deleted before the fan-out: nobody is notified. After it: the row stays and opens the issue.
- **E-4** Someone unsubscribes between a comment and its fan-out: not notified.
- **E-5** An unsubscribed user is assigned again: notified as assignee, still unsubscribed.
- **E-6** Two events on one issue reach a user at the same time: the issue's and row's locks and the unique key keep one row with both entries.
- **E-7** A bulk edit completes 1,000 issues: one event each, fanned out in the background. The edit itself waits for none of it.
- **E-8** An issue is deleted and restored: its notifications don't come back; subscriptions do.
- **E-9** A notification is deleted in one tab while an event updates it: whichever commits last. If the delete was last, the row is gone until the next event.
- **E-10** SMTP is unset later: no digest is queued, and settings are kept.
- **E-11** A user who rejoins a private team gets no old notification back. Creator and assignee count as subscribed again by §4.2.
- **E-12** An issue moves from a public to a private team: people outside lose their rows in the move's transaction.
- **E-13** The replica still holds a row whose record just became invisible: the `D` removes it. Until then the row shows no title, because the issue left the replica and the server returns none.
- **E-14** Someone is mentioned at the moment they are removed from the private team: a Subscription row may remain. It holds only an id, §5.2 still refuses to notify them, and `issue.lookup` and `subscription.set` treat the issue as unknown.

## 9. Acceptance criteria

- **AC-1** Creating, being assigned, being mentioned and commenting subscribe the user; an explicit unsubscribe is never undone by them.
- **AC-2** `Shift+S` and the bell toggle the subscription at once and in every tab.
- **AC-3** Each row of §4.3 notifies exactly its recipients, never the actor, at most one entry per event and user.
- **AC-4** Several events on one issue give one Inbox row that follows §4.4.
- **AC-5** Read, unread, mark all read, snooze, delete and delete read work by keyboard and sync across tabs.
- **AC-6** A snoozed row is hidden and not counted until its time, then returns as unread at the top, with no server job.
- **AC-7** **No notification is ever written for a user who can't see the record**, for any event type (a property test over random teams, members and events).
- **AC-8** After a user leaves a private team, or an issue moves out of their sight, they have no Notification, list row, count or email line for it, and their subscriptions to it are deleted (but see E-14).
- **AC-9** Notification and Subscription rows reach only their owner, by bootstrap, catch-up and deltas, and hold no text.
- **AC-10** Another user's notification id, an unknown id, and a limited key's out-of-reach id get the same answer.
- **AC-11** Settings stop the chosen categories, and take effect for the next event.
- **AC-12** The digest is sent at most once per batch of notifications, only for unread, visible ones, at the times of §6.1, and contains no comment or description text.
- **AC-13** Without SMTP nothing is queued and the settings page says so.
- **AC-14** Subscribed lists every issue the user follows, including ones in teams their device doesn't hold.
- **AC-15** Pruning keeps the limits of §5.2 and logs each `D` only to its owner.
- **AC-16** `issue.lookup` leaves out invisible, deleted and unknown ids identically.

## 10. Metrics / perf budget

A notification is written within 3 s of its event at normal load (p95). The post-handler check adds under 5 ms to a single edit. 2,000 notifications add under 1.5 MB to the replica. The Inbox opens in under 100 ms from the replica.

## 11. Open questions

| # | Question | Recommendation (builders use it meanwhile) |
|---|---|---|
| Q1 | Should reminders ("remind me about this issue") come into v1? The PRD puts them in v2 (FR-INB-07), METHODOLOGY's M4 row names them, and Linear has them. | **No, keep v2.** Snoozing a notification covers M4's demo. If yes: one new type `reminder`, written as a Notification row with `snoozedUntil` set, plus `Shift+H`; no new table. |
| Q2 | Is the email digest on by default for everyone once SMTP is configured? | **Yes**, with the switch linked in every email. |

## 12. Changes to other docs

Applied with PLAN-040 S1–S4 (2026-12-30): domain-model, state-machines, events, permissions, sync-protocol, SPEC-011 §4.8, SPEC-015 §4.5 and the queue ADR ([ADR-0040](../04-architecture/adr/0040-m4-job-queues.md)). The rows about pages and shortcuts are not applied yet.

| Doc | Change |
|---|---|
| domain-model §4.15 | Subscription: issues only in M4, replaces `targetType`/`targetId`, reasons `lead` and `member` leave. Notification: §4.1; `data` becomes `entries`; `deletedAt` and `projectUpdateId` leave (M5 adds the latter). |
| domain-model §7 | `personal`: add `notification.markAllRead`, `notification.deleteRead`, `notification.updateSettings` and the three ⚙️ operations. `issue`: add `issue.lookup`. |
| state-machines §7 | Grouping: "a new event updates the row of the same `groupKey`, read or not". "⚙️ until reached" is derived from the clock, not a job. |
| events.md | Recipients follow §4.3. Mark as "no notification in M4": `issue.moved_team`, `issue.archived`, `relation.created`, `team.member_added`, `user.joined`, `user.role_changed`, `project.*` except mentions. Subscription updates run as an executor check. |
| permissions §2, §5, §6 | §2: "removed by the server" happens in the transaction that takes the access away. §5: tick "A notification is never generated…" when `notification-leak.int.test.ts` passes, and add AC-8 to AC-10, and an M7 obligation: `team.setPrivacy` (public to private) deletes non-members' notifications and subscriptions of the team's records in its transaction. §6: the two purge steps. |
| sync-protocol, SPEC-011 §4.8 | Fan-out's lock order (outbox row → team → issue → notification rows). |
| SPEC-012 §3.9, SPEC-023 §3.8 | The Subscribed tab. |
| SPEC-015 §4.5 | Purge steps Notification and Subscription. |
| ADR | New ADR extending ADR-0024's queue list, as ADR-0037 did: `notification-fanout`, `notification-digest`, `notification-prune`. |
| shortcuts.md | §3.5: add `Enter`. |
| METHODOLOGY M4 row | Drop "reminders" unless Q1 is yes. |
| PRD FR-INB-02 | "Project updates … (M5)". |
