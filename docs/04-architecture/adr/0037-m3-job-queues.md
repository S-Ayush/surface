# ADR-0037: M3 job queues

Status: **Accepted** (M3 acceptance gate) · Date: 2026-12-16

## Context
ADR-0024 fixes the pg-boss queue names. M3 needs background work for cycle transitions and for parent / sub-issue status automation.

## Options
1. Run the automations inline in the triggering transaction. Parent auto-complete would lock child then parent, the reverse of a delete cascade, and a cycle roll would hold the sync lock for the whole cycle.
2. Add queues (chosen).

## Decision
Option 2. Two queues are added to ADR-0024's list, which otherwise stands: `cycles-tick` (every 5 minutes; close, roll in batches, activate, generate; SPEC-032 §4.3) and `issue-automations` (enqueued in the triggering transaction; SPEC-030 §4.3). Project purge and project auto-archive are steps of the existing `trash-purge` and `auto-archive` jobs.

## Consequences
+ Short transactions, and one lock order.
− Parent auto-complete and rollover are eventually applied, seconds to minutes after their trigger. Each handler re-reads state under its lock and is idempotent.
