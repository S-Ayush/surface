# PLAN-040: Subscriptions, inbox and notifications

Implements: [SPEC-040](../06-specs/SPEC-040-subscriptions-inbox-notifications.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M4**

Prerequisites on main: the M3 storage. The testing hold applies: unit, property and leak tests are written; other integration tests are not.

## Slices

```
S1 ─┬─ S2 ─┬──────────── S7
    ├─ S3 ─┼─ S8 ─┐
    └─ S4 ─┴─ S6 ─┴─ S9
S5 ────────── S6          (S7 also needs S4)
```

After S1, up to four builders work at once: S2, S3, S4 and S5. S5 needs nothing and can start with S1.

### S1: Storage, models and rules · M · **migration: notifications**
Tables `subscriptions`, `notifications` and `notification_email_state`; column `event_outbox.notified_at`; both sync models with their group builders; the purge steps. Pure rules: `subscriptionId`, `isSubscribed`, `addEntry` (§4.4), `notificationState`, `effectiveAt`, the snooze choices and `until` check, the pruning choice, notification settings (read, merge, defaults), event-to-type mapping with recipient categories. Needs: nothing.
Owns: `packages/domain/src/notification.ts`, `notification-settings.ts`, `snooze.ts`, `subscription.ts` (all new), `packages/domain/src/model/notification-models.ts` (new), `apps/server/src/db/schema/notifications.ts` (new), `db/schema/outbox.ts`, `issues/purge-steps.ts`, the migration, one entry each in `model/workspace-models.ts`, `model/index.ts` and `sync/models.ts`.

**✅ Done 2026-12-30. As built:** migration `0027_notifications` (three tables and `event_outbox.notified_at`; additive, no backfill). The pure rules are in `packages/domain/src/{subscription,notification,notification-settings,snooze}.ts`, with `recipientsOf`, `addEntry`, `canNotify` and `notificationsToPrune`. Decisions: "read rows older than 90 days" counts from `readAt`; "In a month" keeps the day of the month, or takes the next month's last day; the snooze choices use the runtime's time zone. The purge-step tests now also list `recents`, which they had missed. Not run: the migration against Postgres, and every `*.int.test.ts` (the schema hash changed).

### S2: Auto-subscribe, cleanup and `subscription.set` · M
The post-handler check of SPEC-040 §5.1 (subscribe, then delete what someone lost), wired in `ExecutorDeps.checks`. `subscription.set` with `optimistic` and inverse. `relation.create` emits `changes.statusId`. Project purge deletes notifications. Needs: S1.
Owns: `apps/server/src/notifications/after-operation.ts` (new), `handlers/subscriptions/set.ts` (new), `packages/operations/src/ops/subscription.ts` (new), the emit in `handlers/relations/index.ts`, one line in the purge of `handlers/projects/index.ts`.
Note: the check reads memberships with plain reads. It takes no team lock, because it runs after the issue lock (SPEC-011 §4.8).

**✅ Done 2026-12-30. As built:** `notifications/after-operation.ts` (§5.1's table in one file), wired in `server.ts` through `ExecutorDeps.checks`; an executor a test builds has no check unless it passes one. Also beyond §5.1: a `project.updated` whose lead team is now private removes non-members' project notifications. `subscription.set` is on the undo stack; its inverse is empty when nothing changes or the client doesn't hold the issue. A duplicate mark now emits `issue.updated` for the source with `changes.statusId`. Not run: every `*.int.test.ts`.

### S3: Fan-out and pruning · L
The producer (executor step 11, on the operation's connection), the worker, `notification.fanOut` with its locks and visibility rule, `notification.prune` and its daily job. Needs: S1.
Owns: `apps/server/src/jobs/notification-queue.ts`, `notification-fanout.ts`, `notification-prune.ts` (new), `handlers/notifications/fan-out.ts`, `recipients.ts`, `prune.ts` (new), `packages/operations/src/ops/notification-system.ts` (new), the enqueue in `executor/execute.ts`.
Note: follow `automation-queue.ts`. Keep the producer apart from the worker, so the executor doesn't import handlers. `data.mentioned`, `data.triage`, `data.triaged` and `issue.triaged` are read here even though PLAN-041 and PLAN-042 emit them: test with hand-made outbox rows.

**✅ Done 2026-12-30. As built:** `jobs/notification-{queue,fanout,prune}.ts`, `handlers/notifications/{fan-out,recipients,prune}.ts`, `ops/notification-system.ts`; step 11 queues the ids of the events `canNotify` matches (`ExecutorDeps.notifications`). Two queues: `notification-fanout` (polled every second) and `notification-prune` (daily 04:07 UTC, with catch-up), [ADR-0040](../04-architecture/adr/0040-m4-job-queues.md). `notification.fanOut` marks `notified_at` also when it stops early. A document event notifies nobody until documents exist (SPEC-043). Two fan-outs that create the same user's row for the same record collide on the unique index; the job's retry then updates it. Unit and property tests run. Not run: `notification-leak.int.test.ts` (written here rather than in S9), and the locks, the selection SQL and the queue against Postgres.

### S4: Inbox operations and `issue.lookup` · M
`notification.list`, `markRead`, `markAllRead`, `snooze`, `delete`, `deleteRead`, `updateSettings`, and `issue.lookup`. All but the queries are optimistic. Needs: S1.
Owns: `packages/operations/src/ops/notification.ts`, `issue-lookup.ts` (new), `apps/server/src/handlers/notifications/{list,mark-read,mark-all-read,snooze,delete,delete-read,update-settings}.ts`, `handlers/issues/lookup.ts` (new).

**As built (2026-12-30), `issue.lookup` only so far** (built first, the mentions branch needed it): `packages/operations/src/ops/issue-lookup.ts` and `handlers/issues/lookup.ts`. Input `{issues: uuid[1..100]}`, output `{issues: IssueSummary[]}` in the order asked, repeats once; archived included; invisible, deleted and unknown ids are absent. Its raw ids are [ADR-0039](../04-architecture/adr/0039-ids-filtered-by-the-handler.md) (`FILTERED_ID_OPERATIONS`). Unit test `apps/server/test/issue-lookup.test.ts` run; the Postgres half of AC-16 comes with the leak test and is not run.

**✅ Done 2026-12-30. As built:** `packages/operations/src/ops/notification.ts` and `handlers/notifications/*`. `notification.list` takes `listInput` for the registry's list rule but refuses `filter`, `orderBy` and `includeArchived`; naming rows returns snoozed ones too; a document row has no record yet, so it is not listed. The notification ids are added to ADR-0039. The seed fixture gained one notification for the operation examples. Not run: the registry contract, the list's SQL against Postgres and every `*.int.test.ts`.

**Review fixes to S1–S4 (2026-12-30).** A category switched off no longer silences the next matching type; the fan-out queue takes 20 jobs at a time and one failing event does not stop the rest; the fan-out locks the issue or project `FOR NO KEY UPDATE`, and an event handled late never moves `lastEventAt` back; `subscription.set` refuses to subscribe to a deleted issue. Tests added for `notification.list` and the bulk statements, and `notification-leak.int.test.ts` now covers list, a limited key, bootstrap, catch-up, a private project and a deleted issue. That file was run on Postgres (12 pass; 3 fail with the list's visibility join removed); no other `*.int.test.ts` was run.

### S5: SplitView and the embedded issue page · M
`SplitView` (list, resizable divider, detail, one column under 768 px, width kept per device), and `embedded` on `IssuePage`: no header, no page title, no `J`/`K`, optional scroll to a comment. With stories. Needs: nothing. **PLAN-042 S5 uses it too.**
Owns: `apps/web/src/shell/SplitView.tsx` and its CSS (new), `apps/web/src/features/issues/IssuePage.tsx`.

**✅ Done 2026-12-30. As built:** `shell/SplitView.tsx` (list 280–480 px, default 360, resized by drag or the arrow, Home and End keys on the divider; `useSplitNarrow()` below 768 px) and `IssuePage embedded={{commentId}}`: no header (a link to the issue and the actions menu take its place), no `issue-page` shortcut scope, no address replacement, list stepping, `Esc` or title edit on open, and the properties in a drawer. Corrected in review: the `issue-page` scope is on when embedded, so all five page keys (`Mod+Enter`, `Ctrl+M`, `Ctrl+Shift+I`, `Mod+Shift+U`, `Ctrl+L`) work; `J`, `K` and `Esc` are unavailable there and fall through to the list. The comment to open reaches the thread through `LinkedCommentContext`.

### S6: Inbox page · L
`/inbox`, rows and wording, server data for rows the replica lacks, read on show, actions and shortcuts, snooze menu, display menu, the sidebar item with its count, `G` `I`, commands and context menu. Reading the full issue page for 1 s marks its row read. Needs: S4, S5.
Owns: `apps/web/src/features/inbox/*` (new), the `/inbox` route, the Inbox lines in `shell/Sidebar.tsx`, the `inbox` bindings.
Note: `SnoozeMenu.tsx` takes the choices and a callback only. PLAN-042 S5 reuses it.

**✅ Done 2026-12-30. As built:** `features/inbox/*`, route `/inbox?n=<id>`. Decisions: the open row stays listed while it is read, whatever Display says; when it leaves (delete, snooze, another device) the next row takes its place and the focus; `U` on the open row holds until it is shown again; on a narrow screen a row opens the issue page. Added `Enter` (open the issue page), and `list` bindings shadow the Inbox's `J`, `K` and `Enter`. `G` `I` left the reserved keys. `BUILD_MILESTONE` is `M4` since this branch, which switched on `G` `I`, the Inbox keys and `Shift+S`. A document row is not listed until the server can describe it. Unit tests run; not looked at against Postgres beyond the browser check. **Review fixes:** retry sends again; rows are read only after 500 ms, visible and not snoozed; focus after a row leaves; Delete all read counts all rows; the list is a `VirtualList`; one cached `readInbox` serves the sidebar, host and page; typed replies and edits are kept in `localStorage`; "Custom date and time" in the snooze choices did not work and now does. A second round: a row menu acts on the row it opened on, however the list moves (and says so if that row has gone); unsent text is removed only by the card that had it open, and never written without a session.

### S7: Subscribe button and the Subscribed tab · M
The bell and `Shift+S` (issue page, focused row, selection), the ⋯ and context menu entries, `/my-issues/subscribed` with `issue.lookup` for issues the device doesn't hold. Needs: S2, S4.
Owns: `apps/web/src/features/subscriptions/*` (new), `features/issues/MyIssuesPage.tsx`, `my-issues-tab.ts`, `MY_ISSUES_TABS` in `packages/domain/src/model/view-preference.ts`, the `subscribed` scope in `features/issues/list-model.ts`.

**✅ Done 2026-12-30. As built:** `features/subscriptions/*`. The bell sits in a new "Activity" heading on the issue page. `Shift+S` comes from `useIssueCommands`, so it works on the page, a focused row or card and a selection; "Subscribe" and "Unsubscribe" are property commands, so `Mod+K` lists them, and the issue page's ⋯ menu has its own entry. **Open:** the list row's context menu is a fixed list in `IssueList` (being changed on another branch), so it has no entry yet. Subscribed adds looked-up issues to the replica rows for its list and board only; their rows open the page but can't be edited from the list. **Open:** `MY_ISSUES_TABS` is unchanged (it feeds a database check, so it needs a migration), so this tab's display is per device; an archived issue the device doesn't hold has no bell. **Review fixes:** the subscriptions are looked up only on the Subscribed tab; `Shift+S` works on issues the device doesn't hold, and other bulk changes say how many they skipped. Bulk delete does the same. `LATER_RESERVED` no longer holds `Shift+S`. Unit tests run.

### S8: Notification settings and the email digest · M
The settings screen; `notification.sendDigest`, its job every 5 minutes and the `digest` template. Needs: S3 (jobs wiring), S4.
Owns: `apps/web/src/features/notifications/*` (new), the section in `app/settings.ts`, `screens.ts` and the route, `apps/server/src/jobs/notification-digest.ts`, `handlers/notifications/send-digest.ts` (new), `mail/templates.ts`, `mail/job.ts`.
Note: `renderEmail` has one layout with one button; the digest needs a list, so give it its own layout function. Escape every title and name.

**✅ Done 2026-12-30. As built:** `handlers/notifications/{send-digest,skip-digests,digest-content}.ts`, `jobs/notification-digest.ts` (`notification-digest`, exclusive queue, registered only with SMTP), the `digest` email (`mail/templates.ts`, `mail/job.ts`; the job holds ids only and `digest-content.ts` builds it at send time), `features/notifications/*` at `/settings/account/notifications`; the row's wording is now `notificationSentence` in `packages/domain`, shared with the Inbox. No migration. Late events are found through `event_outbox.notified_at`, searched by id range and subject (SPEC-040 §6.1), so no new index. Seen end to end on a local stack with a local SMTP catcher. Run: the unit tests and `notification-leak.int.test.ts` (15 pass). Not run: other `*.int.test.ts`, `pnpm check`.

**Known limit (S8 review):** clock skew between replicas is not handled beyond never sending a row twice from a clock behind: it can shift the late-event lookup and the 15-minute limit by the skew. Every replica needs the same mail settings.

### S9: Leak and property sweep, close-out · M
`notification-leak.int.test.ts`, the visibility property, `Subscription` and `Notification` in the sync simulation's generators, the docs edits of SPEC-040 §12 and the queue ADR, "As built" notes. Needs: S2, S3, S4, S8.

## Shared-file hot spots

| File | Slices | Rule |
|---|---|---|
| `packages/operations/src/ops/index.ts`, `catalog.snapshot.json`, `apps/server/src/handlers/index.ts` | S2, S3, S4, S8, all M4 plans | Append only; regenerate the snapshot after a rebase |
| `apps/server/migrations/` | S1, PLAN-042 S1, PLAN-043 S1, PLAN-044 S1 | Take the next free number at merge; after a rebase delete and generate again |
| `model/workspace-models.ts`, `model/index.ts`, `sync/models.ts`, `purge-steps.ts` | S1, other M4 plans | One entry each |
| `apps/server/src/jobs/index.ts` | S3, S8, PLAN-044 | One block per queue |
| `apps/server/src/executor/execute.ts`, `app.ts` | S2, S3 | S2 only passes a check; S3 only adds the enqueue |
| `features/issues/list-model.ts` | S7, PLAN-042 S4 | S7 adds a scope, PLAN-042 a filter. Second to merge rebases |
| `IssuePage.tsx` | S5, S7, PLAN-042 S5, PLAN-045 S6 | S5 first; the others add one line |
| `app/router.tsx`, `shell/Sidebar.tsx`, `shortcuts/registry.ts`, `commands/catalog.ts` | S6, S7, S8, PLAN-042 to PLAN-044 | One block each. `BUILD_MILESTONE` is raised to `M4` once, by the coordinator |

## Migration & rollback

Three new tables and one nullable column. No backfill (SPEC-040 §4.2). The schema hash changes, so clients reload once. Rolling back leaves unused tables.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, E-5 | `subscription-rules.test.ts` (domain), `auto-subscribe.test.ts` (server) |
| AC-2 | `subscription-op.test.ts`, `subscribe-command.test.tsx` |
| AC-3, E-3, E-4 | `notification-recipients.test.ts` |
| AC-4, E-6 | `notification-entries.prop.test.ts` |
| AC-5, E-9 | `notification-ops.test.ts`, `inbox-page.test.tsx` |
| AC-6 | `notification-state.test.ts` (fake clock) |
| AC-7 | `notification-visibility.prop.test.ts` |
| AC-8, AC-9, AC-10, E-1, E-11, E-12, E-14 | `notification-leak.int.test.ts` |
| E-2 | `notification-fanout.test.ts` |
| AC-11 | `notification-settings.test.ts` |
| AC-12, AC-13, E-10 | `notification-digest.test.ts`, `mail-digest.test.ts`, `notification-settings.test.tsx` (web), `notification-leak.int.test.ts` (send-time access) |
| AC-14, E-13 | `subscribed-tab.test.tsx`, `inbox-rows.test.tsx` |
| AC-15 | `notification-prune.test.ts` |
| AC-16 | `issue-lookup.test.ts`; the invisible case in `notification-leak.int.test.ts` |
| E-7 | `notification-queue.test.ts` (chunks of 100, ids only) |
| E-8 | `notification-cleanup.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Fan-out races with a membership or team change | Locks of SPEC-040 §5.2; the leak test runs both commit orders |
| Bulk edits flood the queue | One small transaction per event; at most one row per user and issue |
| A new event forgets a cleanup | §5.1's table lives in one file, with a test that lists every operation that can shrink an issue's audience |
