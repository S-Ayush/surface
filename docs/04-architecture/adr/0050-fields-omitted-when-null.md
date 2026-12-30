# ADR-0050: A model may leave a null field off the row

Status: **Accepted** (the replica budget stays: decision of the coordinator for the user, 2026-12-30, on SPEC-011 Q15 and D19) · Date: 2026-12-30 · Adds to [sync-protocol](../sync-protocol.md) §2 and §8; no ADR is superseded.

## Context
Triage (SPEC-042) adds `triagedAt` and `snoozedUntil` to Issue. Rows travel and rest with every field, so two fields that are almost always null cost about 37 bytes on each issue. That put the average row at 665 bytes against a budget of 650, and the worst-case replica at 36 MiB against 35 MB (SPEC-011 AC-14).

## Options
1. **Raise the budget.** It is the user's (SPEC-011 Q15, D19).
2. **Leave these fields off a row while they are null**, declared on the model.
3. **Leave every null field off.** A wider change to every model, for bytes no budget asks for.

## Decision
**Option 2.**

- A model field declares it: `timestamp().nullable().omittedWhenNull()`. Only `Issue.triagedAt` and `Issue.snoozedUntil` do.
- One encode step (`encodeRow`) drops the field while it is null: in the row a client is sent (bootstrap, content, catch-up and live deltas), in `sync_log.data`, and in client storage. SQL columns are unchanged.
- One decode step (`fillOmitted`) puts `null` back: inside the model's `rowSchema` for the wire, and on every storage read. No code outside the codec sees such a field missing.
- Every message carries a whole row, never a patch (sync-protocol §4.3), so an absent field means null. Clearing a field sends a row without it, and the client writes null.
- The declaration is part of the schema hash, so a client that doesn't know it re-bootstraps. Other models' hashes don't change.

## Consequences
+ An issue that was never triaged or snoozed costs what it did before. The AC-14 assertions pass unchanged.
- An accepted issue keeps `triagedAt` and costs about 37 bytes more for good. The budget test's seed has none, so a workspace that triages most of its issues uses more than the test measures.
- A field that could ever travel in a patch must not use this.
