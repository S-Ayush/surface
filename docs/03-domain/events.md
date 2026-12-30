# Surface: Domain Events Catalogue

Status: **Draft v0.1** · Date: 2026-11-06 · Related: [domain-model](domain-model.md), [state-machines](state-machines.md)

*Changed 2026-11-12 (M1 acceptance gate, SPEC-010, SPEC-013 and SPEC-015 §12): purge writes no history; `issue.archived` comes from the system job only and `issue.unarchived` is removed; comments write no history; new `comment.resolved` and `comment.reopened`; reactions come from `reaction.set`; settings cascades emit no `issue.updated`.*

*Changed 2026-11-16 (PLAN-011 S6, SPEC-011 D17): a description save emits `issue.updated` with `data: { description: true, version }` and no `changes`.*

*Changed 2026-11-24 (M1 docs catch-up, as built in PLAN-013 S4, PLAN-014 S4a and PLAN-015 S2): the payloads of `reaction.added`/`removed`, `attachment.created`/`deleted` and `issue.purged` are written out below.*

*Added 2026-12-30 (SPEC-041 §4.4, PLAN-041 S2):* `issue.created`, `issue.updated` (a description save), `comment.created`, `comment.updated` and `project.updated` (an overview save) carry `data.mentioned: uuid[]` when the save newly mentions people: at most 50 ids of existing users, in document order. Who is subscribed or notified, and whether they can see the record, is SPEC-040's to decide.

*Changed 2026-11-30 (M2 acceptance gate, SPEC-020 and SPEC-022 §12): a position-only update and a re-space emit no `issue.updated`; a bulk edit emits one event per changed issue. M2 behaviour.*
*Changed 2026-11-30 (M6 acceptance gate, SPEC-060 §6.2, SPEC-061 §12; **not built yet**; [ADR-0032](../04-architecture/adr/0032-api-keys.md)): `api_key.created` and `api_key.revoked` get payload rules, and `api_settings.updated` is a new audit-only event.*

Every committed operation emits one or more **domain events**, inside the same DB transaction (an outbox table). One event stream feeds every consumer, so history, notifications, webhooks, and audit can never disagree.

```
Operation ─► DB transaction ─┬─► entity rows + sync_actions (lastSyncId) ─► WebSocket deltas
                             └─► event_outbox ─► consumers (pg-boss jobs)
                                                  ├─ History writer        (sync)
                                                  ├─ Subscription updater  (sync)
                                                  ├─ Notification fan-out  (async)
                                                  ├─ Webhook dispatcher    (async)
                                                  ├─ Audit logger          (sync, server-only)
                                                  └─ Automations (cycle auto-add, parent auto-complete…)
```

**Event envelope**
```json
{ "id": "uuidv7", "type": "issue.updated", "occurredAt": "…", "lastSyncId": 18234,
  "actor": { "kind": "user|api|mcp|system", "userId": "…", "apiKeyId": "…" },
  "subject": { "type": "issue", "id": "…" },
  "changes": { "statusId": { "from": "…", "to": "…" } },
  "data": { } }
```

Consumer legend: **H** History · **S** Subscriptions · **N** Notifications · **W** Webhooks · **A** Audit · **Auto** Automations

| Event | Emitted when | H | S | N (who is notified) | W | A |
|---|---|---|---|---|---|---|
| `issue.created` | Issue created (any path) | ✓ | creator, assignee, mentioned | assignee (if not the actor). Triage-responsible members if the issue is in triage. | ✓ | — |
| `issue.updated` | Any property change (`changes` lists the fields). **M2:** a position-only update (the manual order, SPEC-020 §4.3) and a re-space emit **no event**, neither for the moved issue nor for any re-spaced row; an edit that combines `position` with a property change emits for the property change as usual. A bulk edit (`issue.bulkUpdate`, SPEC-022) emits **one event per changed issue**, and none for a skipped one; there is no bulk event. | ✓ | new assignee, newly mentioned | see the rows below | ✓ | — |
| ↳ assignee changed | `changes.assigneeId` | ✓ | new assignee | new assignee | ✓ | — |
| ↳ status → Completed / Canceled | category change | ✓ | — | subscribers | ✓ | — |
| ↳ priority → Urgent | priority change | ✓ | — | assignee | ✓ | — |
| ↳ description saved | `issue.updateDescription` that changes the text: `data: { description: true, version }`, no `changes` (the document is never in the payload). A save with the same text emits nothing (SPEC-011 D17). | ✓ | — | — | ✓ | — |
| ↳ description mentions added | new @mention | ✓ | mentioned users | mentioned users | — | — |
| `issue.moved_team` | Team move | ✓ | — | subscribers | ✓ | — |
| `issue.deleted` / `issue.restored` | Delete (to Recently deleted) / restore from archived or deleted | ✓ | — | — | ✓ | — |
| `issue.purged` | Permanent delete (Admin, or the `trash-purge` job). `data: { teamId, number }`. The audit line is SPEC-001 §10's `issue.purged` | — | — | — | ✓ | ✓ |
| `issue.archived` | ⚙️ the auto-archive job only (`issue.autoArchive`) | ✓ | — | creator (M4) | ✓ | — |
| `issue.triaged` | Accept / decline / duplicate | ✓ | — | creator | ✓ | — |
| `relation.created` / `relation.deleted` | Relation change | ✓ (both issues) | — | assignee of the *blocked* issue (on `blocks`) | ✓ | — |
| `comment.created` | New comment or reply | — | commenter, mentioned | subscribers + mentioned (not the actor) | ✓ | — |
| `comment.updated` / `comment.deleted` | Edit / delete | — | newly mentioned | newly mentioned | ✓ | — |
| `comment.resolved` / `comment.reopened` | `comment.resolve` / `comment.reopen`, only when the thread's state changes | — | — | — | ✓ | — |
| `reaction.added` / `reaction.removed` | `reaction.set`, only when the state changes. Subject `{type: "reaction", id}` (the derived `reactionId`); `data: { issueId, commentId, emoji }`, with `commentId` null for a reaction on the issue itself. | — | — | — (no notification in v1) | ✓ | — |
| `attachment.created` / `attachment.deleted` | `attachment.createFile` or `createLink` / `attachment.delete`. Subject `{type: "attachment", id}`; `data: { issueId, kind }` (`file` or `link`). A rename (`attachment.update`) and `attachment.setPreview` emit nothing and write no history (SPEC-014 §6.3). | ✓ | — | — | ✓ | — |
| `cycle.started` / `cycle.completed` | ⚙️ cycle job | — | — | — | ✓ | — |
| `cycle.rolled_over` | ⚙️ an issue moved to the next cycle | ✓ | — | — | — | — |
| `project.created` / `project.updated` / `project.deleted` | Project change | — | lead, members | lead (on assignment), members (status → completed) | ✓ | — |
| `project_update.created` | Update posted | — | — | project lead + members + subscribers | ✓ | — |
| `project_update.reminder_due` | ⚙️ reminder job | — | — | project lead | — | — |
| `initiative.created` / `initiative.updated` | Initiative change | — | owner | owner (on assignment) | ✓ | — |
| `document.created` / `document.updated` / `document.deleted` | Document change | — | — | mentioned users | ✓ | — |
| `team.created` / `team.updated` / `team.privacy_changed` | Team change | — | — | — | ✓ | privacy |
| `team.member_added` / `team.member_removed` | Membership change | — | — | the added user | ✓ | ✓ |
| `user.invited` / `user.joined` | Invite / signup | — | — | Admins (on join) | — | ✓ |
| `user.role_changed` / `user.deactivated` / `user.reactivated` | Admin action | — | — | the affected user | — | ✓ |
| `auth.login` / `auth.login_failed` / `auth.password_reset` | Auth | — | — | — | — | ✓ |
| `api_key.created` / `api_key.revoked` | Key change. *Changed 2026-11-30 (SPEC-060 §6.2, M6 gate; built in PLAN-060 S3b, 2026-12-01, Postgres tests not run yet):* `apiKey.create` / `apiKey.revoke`. The payload and the audit line hold the key id, the owner, the actor, the permissions and `allowDestructive`, never the name, prefix, hash or secret. A password reset or a password change that revokes keys writes one `api_key.revoked` line per key, with `reason` set to `password_reset` or `password_change` (built in PLAN-060 S3a, see its note for test results: audit lines only, no outbox event; a reset has no `actorId`, a change has the owner; `permissions` is `"full"` for full access). | — | — | — | — | ✓ |
| `api_settings.updated` | *Added 2026-11-30 (SPEC-060 §6.2, SPEC-061 §3.3, M6 gate; `memberKeysEnabled` built in PLAN-060 S3b, the MCP fields follow in PLAN-061 S2):* `apiSettings.update` changes a value (Member API keys, or the MCP switch). Audit only. The payload holds the old and new values. No change emits nothing. | — | — | — | — | ✓ |
| `webhook.created` / `webhook.updated` / `webhook.disabled` | Webhook change | — | — | Admins (on auto-disable) | — | ✓ |
| `workspace.updated` | Settings change | — | — | — | — | ✓ |
| `template.created` / `.updated` / `.deleted` | member or Admin changes a team’s issue template (SPEC-044) | — | — | — | — | — |

`issue.created` and `issue.updated` carry `data.triage = true` when the issue enters Triage; `issue.updated` also carries `data.returned = true` when it left Triage less than 10 minutes before (SPEC-040 §4.3), and `data.triaged = true` when it leaves.

**Rules**
- **Notification recipients (M4):** [SPEC-040](../06-specs/SPEC-040-subscriptions-inbox-notifications.md) §4.3 is the rule, over the N column above. No notification in M4 for `issue.moved_team`, `issue.archived`, `relation.created`, `team.member_added`, `user.joined`, `user.role_changed`, or `project.*` except mentions. Auto-subscribe runs as an executor check in the change's transaction.
- **Actor suppression:** the actor is never notified of their own event.
- **Visibility:** notifications and webhook payloads are filtered by the recipient's visibility ([permissions](permissions.md) §2).
- **MCP / API mutations** are always audit-logged (`actorKind = mcp | api`) as well as written to history.
- **What the audit log stores** is the list in [SPEC-071 §4.2](../06-specs/SPEC-071-audit-log.md), which is wider than the A column above.
- **Event names are a public contract** (webhooks), so renaming one requires a new ADR.
- **Settings cascades emit no issue events.** A label delete that removes the label from issues emits no `issue.updated` and writes no history (SPEC-010 §4.2, SPEC-011 §4.9). Auto-close emits `issue.updated` like any status change.
- **Comment and reaction payloads** carry ids and the actor, never the body. Comments write no history of their own (SPEC-013).
- **No-ops emit nothing:** deleting a deleted issue, restoring a live one, resolving a resolved thread, or setting a reaction state that already holds.

> *Changed 2026-12-16 (M3 gate; not built yet; [SPEC-030](../06-specs/SPEC-030-sub-issues-relations.md) §6):* M3 adds the history kinds `relation_added`, `relation_removed`, `rolled_over` and `moved_team`. Relation history is written only on issues whose whole audience can see the other issue.
