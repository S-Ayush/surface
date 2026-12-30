# SPEC-072: Backup, restore, upgrades and the System page

Status: **Draft** · Milestone: **M7** · Date: 2026-12-30 · Covers: FR-OPS-05, FR-OPS-06, FR-OPS-08, NFR-09, NFR-23 · Plan: [PLAN-072](../07-plans/PLAN-072-backup-restore-upgrade.md)

## 1. Problem and goal

Today a backup is a manual `pg_dump` and a copy of the uploads, and nothing tells an Admin that it stopped working. This spec makes backups automatic, makes restore one tested command, and shows the state of the server on one page.

## 2. Scope

### 2.1 Already built: don't rebuild

| Done | Where |
|---|---|
| `pg_dump`, `pg_restore` and `psql` 17 in the image; `backups` volume at `/data/backups` | `docker/Dockerfile`, `docker/docker-compose.yml` |
| `BACKUP_SCHEDULE` and `BACKUP_RETENTION` read as raw text, unused | `apps/server/src/config.ts`, `docker/.env.example` |
| CLI with `doctor`, `migrate` and others | `apps/server/src/cli/run.ts`, `cli/doctor/` |
| Migrations with an advisory lock, and the refusal of a newer schema | `apps/server/src/db/migrate.ts`, `db/prepare.ts` |
| Content-addressed uploads, free-disk check | `apps/server/src/files/blob-store.ts`, `files/limits.ts` |
| Daily jobs with catch-up | `apps/server/src/jobs/daily-batch.ts` |
| Manual backup and upgrade guides | `docs/ops/backup-manual.md`, `docs/ops/upgrade.md` |

### 2.2 In scope

Scheduled backups, retention, `surface backup`, `surface restore`, a doctor check, the System page with a test email, and the upgrade guide.

### 2.3 Out of scope

S3 or any other remote target, encryption of backup files, point-in-time recovery, incremental backups, restoring one team or issue, downloading or restoring a backup from the browser, an update check (no outbound calls).

## 3. User flows

1. **Default install.** Surface backs up each day at 02:00 UTC and keeps 14.
2. **New VM.** Install, copy the backup file into the `backups` volume, stop the app, run `docker compose run --rm app surface restore <file>`, start the app.
3. **Upgrade.** `docker compose run --rm app surface backup`, pull, `up -d`. Migrations run by themselves.
4. **Failed upgrade.** Set the previous image version, `surface restore <file> --replace`, start.
5. **Check.** An Admin opens Settings → System and sees the last backup, sends a test email.

## 4. Domain changes

### 4.1 Configuration

| Variable | Default | Rule |
|---|---|---|
| `BACKUP_SCHEDULE` | `02:00` | `off`, or 1–4 different `HH:MM` times in UTC, separated by commas |
| `BACKUP_RETENTION` | `14` | Whole number, 1–365: how many automatic backups to keep |

A wrong value stops the start with: "BACKUP_SCHEDULE must be off or UTC times like 02:00 or 02:00,14:00."

### 4.2 Tables (server-only, never synced)

`backup_runs`: `id` uuid, `skipped_files` int (uploads left out), `kind` (`auto`, `manual`), `status` (`running`, `succeeded`, `failed`), `started_at`, `finished_at` null, `file_name` null, `bytes` bigint null, `error_code` text null, `version` text. Rows older than 90 days are deleted with the prune, except the newest success.

`system_status`: `key` text primary key, `value` jsonb, `updated_at`. Keys:

- `email` = `{ lastSuccessAt, lastFailureAt, lastErrorCode }`, written by the email worker. Never an address or server response text.
- `testEmail:<user id>` = `{ at: [] }`: when that Admin asked for test emails in the last hour, for the limit of §6.
- `restore`: `updated_at` is when a backup was last restored here (§4.6).
- `relations`: what the migrations have made in `public`, as `kind:name` (table, view, materialized view, foreign table, sequence, function, type). Each migration records its own in its own transaction, so that an older version can restore over an upgrade that failed half way (§4.6 step 6).

### 4.3 The backup file

`/data/backups/surface-<auto|manual>-<YYYYMMDDTHHMMSSZ>-v<version>.tar`, an uncompressed tar, mode 0600:

1. `manifest.json`: `format: 1`, `createdAt`, `version`, `migrations` (tags applied), `postgres` (major), `databaseBytes`, `syncPosition`, `workspaceId` (null before setup), `skipped` (files left out), `skippedKeys` (their storage keys, at most 100; no names), `dump: { sha256, bytes }`, `uploads: { count, bytes }`.
2. `database.dump`: `pg_dump --format=custom --no-owner --no-privileges --exclude-schema=pgboss`, with table data excluded for sessions, magic-link tokens, password-reset tokens, login attempts and `backup_runs`.
3. `uploads/sha256/ab/cd/<hash>`: every file known to the database. No temporary files.

`format` changes only when an older Surface could no longer restore the file correctly: restore ignores manifest fields it doesn't know, and refuses a newer `format` by saying which version to install.

The file holds everything in the workspace, private teams included, plus password hashes, API key hashes and the token hashes of invites. Its checksums find damage, not tampering: restore only files you trust. The CLI says both. It never holds `SESSION_SECRET`, `DATABASE_URL`, `SMTP_URL`, `.env` or live sessions. The guide says: keep it as safe as the server, and copy it off the machine. A backup on the same disk doesn't survive that disk.

### 4.4 Taking a backup

One function for the job and the CLI:

1. Take the advisory lock `LOCKS.backup`. Taken: exit with `BACKUP_RUNNING`. While a backup runs, `files-cleanup` and `files-sweep` skip their run, so no upload listed in the dump is deleted. A run already going is waited for: a second lock (`LOCKS.backupFiles`), which the file jobs hold shared and a backup takes exclusive.
2. Insert the `running` row. Delete `.partial` files left by a crash.
3. Check space: uploads size + database size + the 1 GB floor (doctor warns below the same figure). Too little: `NO_SPACE`.
4. Check that the server's Postgres major isn't newer than the tools: `POSTGRES_NEWER`.
5. Export a snapshot (a repeatable-read transaction, released once the dump is written and the reads of step 6 are made, before the archive is written; the server's `idle_in_transaction_session_timeout` and `transaction_timeout` are off inside it) and dump it (`pg_dump --snapshot`) to a temporary file. The password goes in `PGPASSWORD` in the child's environment, never in arguments. Check with `pg_restore --list`. Hash it.
6. Read the list of files, the migrations and the sync position from that same snapshot, so a file deleted while the dump runs is still listed (its bytes stay: step 1), then write the tar to `<name>.tar.partial`. A missing blob, or one whose bytes no longer match its name, is left out, counted in the manifest, logged by its storage key, and doesn't stop the backup. An upload that arrives after the snapshot isn't included.
7. `fsync`, rename, `fsync` the folder. Mark `succeeded`.
8. Only now, only for `auto`, prune. Only `auto` files whose manifest names the current workspace are candidates. Of those, keep the newest `BACKUP_RETENTION` and the newest complete one (`skipped` 0), and delete the rest: a file that is gone for good can't fill the disk, and incomplete backups can't push out the last whole one. Never deleted: a `manual` file, another workspace's (a database set up again), one whose manifest can't be read, and one named later than the new one (which also holds no slot). Nothing is deleted when there is no workspace. The files it never deletes for their workspace or manifest take space for good: doctor warns with their count and size, and `NO_SPACE` names them. Waiting for `LOCKS.backupFiles` (step 1) asks again every second, so a stopped backup leaves nothing queued on the server.

Any failure: delete the partial and temporary files, mark `failed` with an `error_code` (`BACKUP_RUNNING`, `NO_SPACE`, `POSTGRES_NEWER`, `DUMP_FAILED`, `WRITE_FAILED`, `ABORTED` for a run that was stopped, such as at shutdown, `INTERNAL`). Tool output is redacted for the connection string and password before it is logged.

### 4.5 Schedule

The `backup` pg-boss job runs in roles that run jobs, one at a time (`singletonKey`), with one retry after 15 minutes and a two-hour expiry. If the server was off at the time, it runs once at the next start. A backup is **overdue** when backups are on and the last success is older than the longest gap between times plus two hours (26 hours by default). A new install isn't overdue before its first time has passed. Before the workspace is set up (or after the database was lost) no scheduled backup runs. If past runs can't be read, there is no catch-up. A backup file counts as a past success, for the schedule and the System page, only if its manifest reads and names this workspace. A start never waits for a lock and never fails because of backups.

### 4.6 Restoring

`surface restore <file> [--replace] [--skip-space-check]`:

1. `<file>` is a name in `/data/backups` or an absolute path.
2. Read and check the manifest: known format, every dump migration known to this version. Newer: "This backup was made by Surface 1.9.0. This is 1.8.2. Install 1.9.0 or newer, then restore."
3. Refuse any tar entry that isn't one of the three kinds in §4.3, is a link, or is outside its folder.
4. Check the dump hash, and free space.
5. Refuse while another Surface is connected (an `application_name` of `surface`, `surface-jobs` or `surface-sync-hub` in `pg_stat_activity` on this database; restore's own connection uses `surface-cli-restore`): "Surface is running. Stop it first: docker compose stop app."
6. Surface knows its own database by the columns of its migration history and the first migration. A database that holds anything else (another program's tables, or an unknown relation, function or type in `public`) is refused, `--replace` or not; nothing is dropped. In Surface's database that rule covers `public`: besides this version's tables it accepts what `relations` (§4.2) records, which the load then drops. Other schemas there are left as they are (`pgboss` is dropped, step 8). In a database that isn't Surface's, anything in any non-system schema refuses it. If it holds a workspace, `--replace` is required: "This database already has a workspace. Add --replace to delete it and restore the backup."
7. Extract uploads next to the current ones, checking each hash. Names are content hashes, so this changes nothing yet. Before that, check the free space: the missing uploads, the 1 GB floor and, unless the database is clearly on another machine (a public address or a full domain name in `DATABASE_URL`), the dumped database's size. `--skip-space-check` skips the whole check.
8. In **one** transaction (`psql` with `ON_ERROR_STOP`; `BEGIN` before, and `COMMIT` sent only after `pg_restore` has read the whole dump, which `--single-transaction` can't promise for piped SQL): drop Surface's objects and the `pgboss` schema, keep extensions, load the dump (`pg_restore --no-comments`, E-5), and do step 10. A failure leaves the old database as it was.
9. Run migrations.
10. Reset sync (inside step 8's transaction, ADR-0041): empty `sync_log`, and set `last_sync_id` to 1,000,000 past the higher of the replaced and the restored database's. Each client's position is then older than the log, so it gets `resync(too_old)` and loads everything again. Without this a client would keep rows that don't exist.
11. Remove uploads the restored database doesn't list. Write the `backup.restored` audit entry (SPEC-071).
12. Print the version, date, people, issues and files restored, and: that everyone must log in again; that changes since the backup are undone, so revoked API keys and invites work again and deactivated users are active; when trash is next purged; and the warning of §4.3.

After a restore the daily jobs don't catch up: the dropped `pgboss` records would make every one look overdue, and `trash-purge` would delete at once what may be why the backup was restored. A job with no completed run since a restore less than 7 days old waits for its scheduled time.

Exit codes: 0 done, 1 failed with nothing changed, 2 failed after the database was replaced (migration or cleanup). For 2 the message says what to run next. The command is safe to repeat.

### 4.7 CLI

- `surface backup [--json]`: a manual backup. Works while Surface runs. Prints the path and size.
- `surface restore <file> [--replace] [--skip-space-check] [--json]`. No prompt, so scripts work.
- `surface doctor`: a **Backups** check. Fail: `/data/backups` isn't writable, or overdue. Fail also: the newest backup left files out; the first ten storage keys are listed. Warn: backups off, less free space than the next backup needs (§4.4 step 3), or automatic files that belong to another workspace or can't be read (their count and total size).

### 4.8 Upgrades

- A minor upgrade needs no manual step beyond a new image (NFR-23). Migrations run at start, under the existing lock.
- The guide's steps: read the release notes, `surface backup`, change the tag, `docker compose pull`, `up -d`, check Settings → System.
- Going back means the old image **and** a restore. An old image on a new schema refuses to start, as today.
- Each release may upgrade from any earlier v1 release. The migration test starts from the schema of the previous release.

## 5. Sync and permissions

Nothing here is synced. `system.get` and `system.sendTestEmail` are Admin and session-only. The CLI needs shell access to the server, which is already full access.

The System page shows totals only (database size, upload size and count). It shows no team, issue or person, so private teams can't leak. Backup files are never served over HTTP. No file route can reach `/data/backups`.

Secrets: `system.get` returns the SMTP **host, port and from address** only. No user, password or URL. Same for the database: version and size.

## 6. Operations

| Operation | Input → output | Rules |
|---|---|---|
| `system.get` | `{}` → below | Query, Admin, session, domain `platform` |
| `system.sendTestEmail` | `{}` → `{ queued: true }` | Mutation, Admin, session. Goes only to the caller's own address. No SMTP: `CONFLICT` "Email isn't set up. Set SMTP_URL and restart." At most 5 an hour per person: `RATE_LIMITED` |

`system.get` output: `version`, `commit`, `schema`, `startedAt`; `database: { ok, version, bytes }`; `email: { configured, host, port, from, lastSuccessAt, lastFailureAt, lastErrorCode }`; `backup: { schedule, retention, overdue, lastSuccess: { at, kind, fileName, bytes, skipped } | null, lastFailure: { at, errorCode } | null, running }`; `storage: { uploadsBytes, uploadsCount, backupsBytes, freeBytes }`.

Each part is read by itself. A part that fails is `null` and the rest is returned (`schema` too). Sizes (database, uploads, backups, free space) are cached for 60 seconds. `lastSuccess` is the newest successful run, or a newer backup file of this workspace that no run records (after a restore); `skipped` above 0 means that backup is incomplete. `running` is whether a backup holds the lock, so a killed run doesn't show as running. An `SMTP_URL` that parses with credentials where the host belongs shows no host or port.

`system.sendTestEmail` queues the mail in its transaction with a sealed payload, like the other mails. No events. No audit entry either (SPEC-071 §4.2): it is session-only, so never `operation.executed`, it mails nobody but the caller and it changes no data or access.

## 7. UI

`/settings/workspace/system`, Admin only, under Workspace in the settings navigation. `Mod+K`: "Open system status", "Send test email". No chord.

- Sections: Surface (version, commit, "Copy details"), Database, Email, Backups, Storage. Each has a status dot **with** a word: OK, Warning, Problem, Off.
- Email: "Send test email" → "Test email queued for you@…". The section refreshes after 5 s and shows the last result.
- Backups: last success with relative time and size, schedule in UTC with local time, retention, next to it "Overdue" or the last failure with how to fix it. "Backups are stored on this server. Copy them to another machine."
- "Copy details" copies version, schema, Postgres version and states. No host names or addresses.
- A backup that left files out reads "The last backup is incomplete" and counts as failing.
- While backups are overdue or failing, Admins see a warning dot at System in the settings navigation. No banner elsewhere.
- Errors: "Couldn't load system status. Try again."

## 8. Edge cases

- E-1: Killed during a backup: the row is marked `failed` at the next start, the partial file is deleted.
- E-2: The disk fills during the backup: partial deleted, older backups kept, `NO_SPACE`.
- E-3: Two workers at the scheduled time: the lock lets one run. The other isn't a failure.
- E-4: The external database is newer than 17: refused with "Your Postgres is 18. This image has tools for 17 and older."
- E-5: The database role can't create extensions: `pg_trgm` is kept, not re-created. If it is missing on a new server, restore says so before changing anything.
- E-6: A damaged file, a wrong hash, or a renamed `.sql`: refused, nothing changed.
- E-7: A backup without uploads (an empty workspace) restores.
- E-8: Restore on another `SURFACE_URL`: works. Links use the new one.
- E-9: A different `SESSION_SECRET`: works. Everyone logs in again anyway. Queued mail isn't in the backup, because `pgboss` is excluded.
- E-10: A client with unsent changes connects after a restore: the queue is sent; changes to missing records are rolled back with the normal toast.
- E-11: The clock jumps back: retention sorts by the timestamp in the name, and the new file is never the one deleted.
- E-14: The database is re-created and set up again: the old workspace's backups are never pruned. Delete them by hand.
- E-12: Files in the folder that don't match the name pattern are never deleted.
- E-13: `BACKUP_SCHEDULE=off`: Off, never overdue. `surface backup` still works.

## 9. Acceptance criteria

- AC-1: With default settings a backup is made each day, and a missed one at the next start.
- AC-2: Only the newest N automatic files stay. Manual and unknown files stay. A failed backup, and one of a database without a workspace, delete nothing. The newest complete backup and another workspace's backups stay.
- AC-3: The file has the manifest, a dump that `pg_restore` can read, and every upload.
- AC-4: No session, sign-in or password-reset token row, `SESSION_SECRET` or connection string is in the file, arguments, log or row. Invite rows, with their token hashes, are included: they are workspace data.
- AC-5: Restore on an empty server gives back every row and file. Password login works.
- AC-6: Restore refuses a running server, a newer backup, a damaged file, an unsafe tar entry, and a full database without `--replace`, and changes nothing.
- AC-7: A failure while loading the dump leaves the old database whole.
- AC-8: After a restore, a client with any older or newer position loads everything again.
- AC-9: A backup from an earlier version restores and migrates.
- AC-10: An upload can't be deleted between the dump and the copy.
- AC-11: The System page shows each part, and one failing part doesn't hide the others.
- AC-12: The test email goes only to the caller, and its result shows on the page.
- AC-13: Members and API keys can't call either operation.
- AC-14: `system.get` holds no credential, for any valid `SMTP_URL` and `DATABASE_URL` (property test).
- AC-15: Doctor reports backups that are overdue, off, or can't be written.
- AC-16: Wrong configuration stops the start with a message that says how to fix it.
- AC-17: The guides describe restore on a new VM and an upgrade with a way back, and the commands in them are the ones the CLI has.

## 10. Metrics

At the NFR-10 scale with 5 GB of uploads, a backup takes under 10 minutes and the app stays inside its NFR budgets (⏸ held). NFR-09: at most one day of loss by default.

## 11. Open questions

1. **Full copies on a 20 GB disk.** Each backup holds all uploads, so 14 backups of 1 GB of uploads need 14 GB. Recommended and used meanwhile: full files, because one file restores a server. The space check stops before the disk is full, and the guide says to lower `BACKUP_RETENTION` or mount a bigger disk. The other choice, a shared upload store with small daily dumps, saves space but makes "one file" impossible.

## 12. Changes to other docs (not applied)

- `docs/06-specs/SPEC-004`: §7 table, replace the "Effective in M7" row with §4.1 here; §9, add `backup` and `restore`; E5, `/data/backups` is checked by doctor, and a server with a schedule logs a warning if it isn't writable.
- `docs/04-architecture/architecture.md` §Backup: replace `docker compose run app` with `docker compose run --rm app`, and "a tar of the uploads" with "one tar with the dump and the uploads".
- `docs/06-specs/SPEC-002` Q10: closed by §4.6 step 10.
- `docs/ops/backup-manual.md`: becomes "Backup and restore". `docs/ops/upgrade.md`: §4.8. `docker/.env.example`: §4.1. These three are edited by the plan.
- `docs/03-domain/domain-model.md` §7: `system.get`, `system.sendTestEmail`.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | `HH:MM` list, not cron | Smallest format that meets "daily by default" |
| D2 | One uncompressed tar | One file to copy; dumps and images are already compressed |
| D3 | Restore only from the CLI | It replaces the database under the app |
| D4 | One transaction for the load | A failed restore must not destroy the old data |
| D5 | Test email only to yourself | It can't be used to send mail to others |
