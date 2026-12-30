# ADR-0041: A restore replaces synced tables without logging the rows

Status: **Accepted** (decision taken in SPEC-072 §4.6; ADR written after the review of PLAN-072 S3) · Date: 2026-12-30 · A third exception to architecture rule 2 ("every synced write is logged", [architecture §6](../architecture.md#6-data-architecture)), after [ADR-0022](0022-purge-content-unlogged.md) and [ADR-0023](0023-document-migration-unlogged.md); no ADR is superseded.

## Context
Rule 2 says only the repo layer writes synced tables, and every write records a `sync_log` row. `surface restore` (SPEC-072 §4.6) drops every synced table and loads it again from a dump, with `psql`, outside the repo layer. Logging that is neither possible nor useful: the log itself comes from the backup, and the rows a client holds that the backup doesn't have would need a delete for every one of them, which nothing knows.

## Options
1. **Log a row per restored and per removed row.** Needs a comparison of the two databases, and a log that can express it.
2. **Log nothing, and make every client load everything again.**
3. **Restore only into an empty database and leave clients to the operator.** Clients would keep rows that no longer exist.

## Decision
**Option 2.** In the same transaction as the load, a restore empties `sync_log` and sets `sync_state.last_sync_id` 1,000,000 past the higher of the replaced database's position and the backup's (`resetSyncSql`, `sync/repo.ts`). Every client's position is then older than the log, so it gets `resync(too_old)` and loads again.

- The exception covers only the load of a backup by `surface restore`, with Surface stopped.
- The reset statement stays in the repo layer, so the lint rule against synced-table writes outside it still holds.
- A position beyond the head of the log (a client of a database that had handed out more) is also answered with `too_old`.

## Consequences
+ A client can't keep a row the restored database doesn't have.
− Every client downloads the workspace again after a restore.
− `sync_log` doesn't record a restore. Anything that reads it as a complete record must treat a gap in ids as a replaced database.
− One more stated exception to rule 2. Reviewers must check that nothing else loads synced tables this way.
