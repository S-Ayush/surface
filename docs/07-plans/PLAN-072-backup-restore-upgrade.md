# PLAN-072: Backup, restore, upgrades and the System page

Implements: [SPEC-072](../06-specs/SPEC-072-backup-restore-upgrade.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M7**

Prerequisites on main: none beyond M1. The `backup.restored` entry needs PLAN-071 S1; until then, only a log line.

**Shared-file hot spots:** `apps/server/src/config.ts` and `cli/run.ts` (S1 adds both commands to the table, `restore` pointing to S3's file), `db/locks.ts`, `jobs/index.ts`, `migrations/meta/_journal.json`, `packages/operations/src/ops/index.ts` and snapshot, `apps/web/src/app/{settings,router,screens}`.

## Slices

### S1: Configuration, storage and the backup function · L
Needs: nothing.
- Config rules, migration (next free number) for `backup_runs` and `system_status`, tar writer and reader, `surface backup`.
- First check that `pg_dump` works in the image against the compose database, and which tar code to use: a small own writer (ustar with pax for size) or one already in the lockfile. No new dependency without a reason in the summary.
- Owns: `apps/server/src/backup/{create,tar,manifest,pg-tools,store}.ts`, `cli/backup.ts`, `db/schema/system.ts`, `config.ts`, `db/locks.ts`, `docker/.env.example`.

**As built (2026-12-30).**

- Built: the config rules, `db/schema/system.ts`, an own ustar writer and reader with a pax `size` record (no new dependency), `surface backup [--json]`, `backup/deps.ts` (shared by the job and the CLI). `retention.ts` and `schedule.ts` landed with this slice because `create.ts` and `store.ts` use them.
- Migration `0028_backup_runs_system_status`: `backup_runs` (with its index) and `system_status`, nothing else. Applied to an empty database and to a populated one at 0027 (row counts unchanged).
- Two advisory locks, not one: `backup` (one backup or restore) and `backupFiles` (shared by the file jobs, exclusive for a backup). With one lock, a running cleanup would read as `BACKUP_RUNNING`, or delete a file after the dump.
- Uploads are hashed before they are copied. A missing or damaged one is left out and counted, so one bad file doesn't make the archive unrestorable.
- The tools get `PG*` variables and `PATH` only, and the dump moves through file descriptors and pipes: no argument holds a path or connection detail.
- `surface backup` also works on a database without the new tables (the first upgrade, where the new image runs before its migrations).
- The CLI ignores a leading `surface`, so SPEC-072 §3's `docker compose run --rm app surface …` works with the image's entrypoint.
- **Not run:** `pg_dump` inside the built image against the compose database (no image build here).

### S2: Schedule, retention, doctor · M
Needs: S1. Job, catch-up, overdue rule, prune, `files-cleanup` and `files-sweep` skip, doctor check.
- Owns: `backup/{schedule,retention}.ts`, `jobs/backup.ts`, `jobs/files.ts`, `cli/doctor/*`.

**As built (2026-12-30).**

- Built: the `backup` job (one pg-boss schedule per time, keyed by the time; stale ones removed), one retry after 15 minutes, a two-hour expiry, catch-up at start, the E-1 cleanup at start, retention, the file jobs' skip, the doctor check.
- The skip wraps the handlers in `jobs/index.ts` (`unlessBackingUp`), so `jobs/files.ts` is unchanged.
- "Overdue" and catch-up count from the workspace's creation when no backup has succeeded yet: a new install isn't overdue for 26 hours, and an upgraded one backs up at its first start. After a restore `backup_runs` is empty, so a backup runs at the next start.
- **Not built:** the System page's part (S4).
- **Not run:** the job against a real pg-boss and Postgres; `doctor.int.test.ts`, which may need the new "Backups" line.

### S3: Restore · L
Needs: S1.
- Owns: `backup/restore.ts`, `cli/restore.ts`.

**As built (2026-12-30).**

- Built: `surface restore <file> [--replace] [--json]`, `backup/restore.ts` (checks, extraction, load), `backup/restore-db.ts`. The sync reset is `RESET_SYNC_SQL` in `sync/repo.ts`.
- Differences, written into SPEC-072 §4.6: `COMMIT` is sent by Surface only after `pg_restore` succeeded (not `psql --single-transaction`); the sync reset is inside that transaction and jumps past both databases' positions; a database with other programs' tables is refused.
- The `backup.restored` record was a log line; since PLAN-071 it is also an audit entry.
- **Run by hand** with PostgreSQL 17.12 (the tools of a throwaway `postgres:17` container, called through a shim; **not** the Surface image or a compose stack), seed data plus 8 attachment files up to 3 MB: a backup, a restore into an empty database and over a used one. All public tables and every file matched, except as intended: no `sessions` or `backup_runs` rows, `sync_log` empty, the position moved on. A truncated file, a flipped byte, a `../` entry, a dump cut short (refused, or rolled back mid-load), a running server and a used database without `--replace` all changed nothing. The first `--replace` found that a column's own sequence can't be dropped by itself (fixed); the server start found that a pg-boss schedule key can't hold a colon (fixed).
- **Still to do before a release:** the same on a new compose stack with the built image, and a password login after it (AC-5, FR-OPS-06).
- **Not run:** `test/backup/restore.int.test.ts` (needs the migration and the testing hold lifted); the migration from an earlier schema (AC-9).

**As built (2026-12-30), after review.**

- The dump and the file list now come from one exported snapshot. A backup that left a file out, or of a database without a workspace, prunes nothing; no scheduled backup runs before setup, and there is no catch-up when past runs can't be read.
- Restore recognises Surface by its migration history and refuses anything else in the database. The function and type drop loops are gone: no migration creates either.
- The tools read `DATABASE_URL` as node-postgres does (through `pg.Client`, no new dependency); an unusable URL fails the backup, not the start. `application_name` in the URL is removed for the server's own connections.
- After a restore the daily jobs don't catch up (`jobs/daily-batch.ts`). The marker is `system_status.restore` (migration 0028).
- Known limit: a database that was lost and then set up again has a workspace, so its backups push the old ones out after `BACKUP_RETENTION` runs.
- ADR-0041 records the restore as an exception to the sync log rule.
- Second review: each migration records what it made, with kinds, in its own transaction, and the load drops recorded functions and types too; the manifest carries `workspaceId`, `skipped` and `skippedKeys`, and retention reads it (replacing "a skipped file prunes nothing"); the snapshot turns off `transaction_timeout`; the files lock is polled; a stopped run is `ABORTED`; `--skip-space-check`. An older version restoring over a newer one still leaves any new *schema* the newer one made.
- **Run by hand** with PostgreSQL 17.12 tools on throwaway databases (not the built image), with the migration: a file row deleted after the snapshot stayed in the backup and was restored with its bytes; another program's tables were refused with and without `--replace`; an empty uploads folder and an empty database pruned nothing; with `application_name` in the URL a running server was still refused; a held `backupFiles` lock didn't delay the start; no daily job ran at the start after a restore; no backup ran before setup.
- **Not run:** `restore.int.test.ts` and `doctor.int.test.ts`.

### S4: System page · M
Needs: S1's tables. Operations, email result, page.
- Owns: `packages/operations/src/ops/system.ts`, `handlers/system/*`, `mail/job.ts`, `apps/web/src/features/system/*`.

**As built (2026-12-30).**

- Built: `system.get`, `system.sendTestEmail`, `handlers/system/*` (`ctx.system`), `mail/status.ts` (the email worker records how each send went), the `test` email, `/settings/workspace/system`, "Open system status" and "Send test email" in the menu, and the dot in the settings navigation.
- Added to the spec: `lastSuccess.skipped`, and the `testEmail:<user id>` rows of `system_status`.
- The dot is read when the settings sidebar appears, and again when the System page loads; it is not live.
- **Seen in a browser** (development server, both themes): never backed up, failed, overdue, email off and failing, a test email queued from the page and from the menu. Running and incomplete have unit tests only. No mail was delivered: the SMTP address had no server.

**As built (2026-12-30), after review.**

- A backup file counts as a success (System page, schedule, `doctor`) only if its manifest reads and names this workspace.
- `ctx.system` runs on the operation's own connection, a savepoint per part, and calls at once share one read, so they can't use up the pool. The test email count is part of the operation's transaction.
- A running backup no longer hides "failed", "overdue" or "incomplete".
- `test/docs-links.test.ts` fails on a link to a heading that doesn't exist.

### S5: Guides · S
Needs: S2, S3.
- Owns: `docs/ops/backup-manual.md`, `docs/ops/upgrade.md`, `docs/ops/troubleshooting.md`.

**As built (2026-12-30).**

- `backup-manual.md` is now "Backup and restore"; `upgrade.md` follows SPEC-072 §4.8 and §3 item 4; `troubleshooting.md` has a backups section. `cli/run.ts` exports `CLI_COMMANDS` for the AC-17 test (`test/docs-commands.test.ts`).
- **Open:** `system.get` reads the newest backup file twice per call, and `readManifest` walks the whole archive (about 0.3 s at 20,000 uploads); cache the manifest by name, size and mtime. No `docker compose` command of the guides has been tried yet.
- **Untried with the Docker image: no `docker compose` command in these guides has been run.** `surface backup`, `restore` (refused without `--replace`, with it, and into a new database), `doctor` and `version` were run from source with PostgreSQL 17 tools on throwaway databases. Before a release, the trial must cover `docker compose cp` of backups out of the volume, writing a copy back with `docker compose run … 'cat > …'` (so that uid 10001 can read it), and both restore paths.

**Parallel:** S2, S3 and S4 after S1.

## Migration and rollback

Two new tables. An older version ignores them. Backups start by themselves after the upgrade: say so in the release notes, with `BACKUP_SCHEDULE=off`.

## Test plan

| Criterion | Test |
|---|---|
| AC-1, E-3, E-13 | `backup/schedule.test.ts` (fake clock) |
| AC-2, E-2, E-11, E-12 | `backup/retention.test.ts`, with a property test over file names |
| AC-3, E-1, E-7 | `backup/create.test.ts` with fake tools and a temporary folder; `backup/tar.prop.test.ts` round trip |
| AC-4 | `backup/secrets.test.ts` (arguments, environment, log, dump options) |
| AC-5, AC-7, AC-9 | ⏸ `restore.int.test.ts`: written, run when the hold is lifted. **Run once by hand on a new compose stack before the release** and record it in S3's note: FR-OPS-06 asks for a tested restore |
| AC-6, E-4, E-5, E-6 | `backup/restore-checks.test.ts` |
| AC-8, E-10 | `sync` unit test: any `since` against the reset position gives `too_old`; Postgres version ⏸ |
| AC-10 | `jobs/files.test.ts` "skips while a backup runs" |
| AC-11, AC-13 | `handlers/system/get.test.ts`, registry list test |
| AC-12 | `handlers/system/test-email.test.ts`, `mail/job.test.ts` (fake SMTP) |
| AC-14 | `handlers/system/no-secrets.prop.test.ts` |
| AC-15 | `test/doctor.test.ts` |
| AC-16 | `config.test.ts` |
| AC-17 | Test that each `surface …` command in `docs/ops` exists in the CLI table |
| E-8, E-9, backup time | ⏸ |

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Restore is written but never proved | The manual run above blocks the release |
| The disk fills with backups | Space check with the 1 GB floor, doctor, System page |
| A dump on 2 GB of memory slows the app | Custom format streams to disk; the job runs at night; ⏸ perf |
| `pg_dump` output names a secret | Redaction test with a known password |
