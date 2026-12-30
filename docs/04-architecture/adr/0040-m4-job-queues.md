# ADR-0040: M4 job queues

Status: **Accepted** (with PLAN-040) · Date: 2026-12-30

## Context
ADR-0024 fixes the pg-boss queue names, and ADR-0037 added M3's. M4's notifications need background work: fan-out after a change, an e-mail digest and pruning (SPEC-040 §5.2, §6).

## Options
1. Write notifications inside the triggering transaction. A comment would then write one row per subscriber while holding the sync lock, and a slow or failing write would fail the change itself.
2. Add queues (chosen).

## Decision
Option 2. Three queues are added to the list, which otherwise stands: `notification-fanout` (enqueued in the triggering transaction, ids of outbox events only), `notification-digest` (SPEC-040 §6) and `notification-prune` (daily).

## Consequences
+ The change stays short, and a fan-out can be run again (`event_outbox.notified_at`).
+ Visibility is checked when the row is written, not when the event happened.
− Notifications appear a second or so after the change. Two fan-outs that create the same user's row for the same issue collide on the unique index; the loser's job is retried.
