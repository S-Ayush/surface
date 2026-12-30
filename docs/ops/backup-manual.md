# Backup and restore

Surface backs itself up every day. A backup is one file that holds the whole workspace. This guide
says where the files are, how to get them off the machine, and how to put one back.

Run every command in the `docker/` directory, on the machine where Surface runs. With your own
PostgreSQL, set `COMPOSE_FILE=docker-compose.external-db.yml` in `.env` (README step 4), so the
same commands use that file.

The commands that start with `docker compose` have not been run against the published image yet.

## What happens by itself

- A backup is made every day at **02:00 UTC** and written to the `backups` volume
  (`/data/backups` in the container).
- The newest **14** automatic backups are kept. Backups you make yourself are never deleted.
- **Settings → Workspace → System** (Admins only) shows when the last one succeeded, and says so
  if backups are failing or overdue.

To change the times or the number, set these in `.env` and run `docker compose up -d`:

```sh
BACKUP_SCHEDULE=02:00,14:00   # 1 to 4 times in UTC, or off
BACKUP_RETENTION=14           # how many automatic backups to keep
```

**A backup on the same disk as Surface is lost with that disk. Copy your backups to another
machine** ([below](#copy-backups-off-the-machine)).

## Keep it safe

A backup holds everything: every team's issues, private teams included, all uploaded files, and
password and key hashes. Treat it like the server itself. Only restore files you made and trust:
the checks inside a backup find damage, not tampering.

It does **not** hold your `.env` or `Caddyfile`. Copy those two somewhere safe yourself; `.env`
holds secrets.

## Back up now

Surface can keep running:

```sh
docker compose exec app surface backup
```

It prints the file's name, like `surface-manual-20261230T101500Z-v1.0.0.tar`. To see every backup:

```sh
docker compose exec app ls -lh /data/backups
```

## Copy backups off the machine

1. Copy the files out of the volume into a folder only you can read:

   ```sh
   umask 077
   docker compose cp app:/data/backups ./backup-copies
   ```

2. Send that folder to another machine with the tool you already use, for example:

   ```sh
   scp -r backup-copies you@other-machine:surface-backups
   ```

To do this every night, put both steps in a script and run it from `cron` a while after the backup,
such as `0 3 * * *`. `cron` uses the machine's local time and backups run at 02:00 **UTC**, so
work out the local hour first (`date -u` shows the time in UTC): pick one after the backup is made.
Delete `backup-copies` before each copy, or it keeps files that Surface has
already pruned. Check now and then that new files arrive: nothing in Surface can tell you that.

## Restore

A restore **replaces everything** in Surface with the backup: what changed since is gone. Use the
same Surface version the backup was taken with, or a newer one.

1. Stop Surface. The database keeps running:

   ```sh
   docker compose stop app
   ```

2. Restore, with the file's name:

   ```sh
   docker compose run --rm app surface restore surface-auto-20261230T020000Z-v1.0.0.tar --replace
   ```

   `--replace` confirms that the current workspace may be deleted. Without it, a database that
   already has one is left alone. The whole file is checked before anything changes.

3. Start Surface and check it:

   ```sh
   docker compose up -d
   docker compose exec app surface doctor
   ```

Then:

- Everyone must log in again.
- API keys and invites that were revoked after the backup **work again**, users deactivated since
  are active again, and passwords are the old ones. Revoke and reset what you need to.
- Trash is purged at its next scheduled time. The restore prints when: recover what you need first.

If the restore stops with an error, read it: it says whether anything changed, and what to run.
It is safe to run again. See [troubleshooting](troubleshooting.md#backups-and-restore).

### On a new machine

1. Install Surface there by the [README](../../README.md), with your saved `.env`. Do not finish
   the setup screen.

   ```sh
   docker compose up -d
   docker compose stop app
   ```

2. Put your copy of the backup into the `backups` volume. This writes it as the user Surface runs
   as, so that it can be read:

   ```sh
   docker compose run --rm -T --no-deps --entrypoint sh app \
     -c 'umask 077; cat > /data/backups/surface-auto-20261230T020000Z-v1.0.0.tar' \
     < surface-auto-20261230T020000Z-v1.0.0.tar
   ```

3. Restore and start. `--replace` isn't needed on a machine that was never set up:

   ```sh
   docker compose run --rm app surface restore surface-auto-20261230T020000Z-v1.0.0.tar
   docker compose up -d
   ```

Test a restore now and then, on a spare machine. A backup you have never restored is a guess.

## Versions without `surface backup`

An image built before scheduled backups has no `surface backup` or `surface restore`. Back it up by
hand, before you upgrade it:

```sh
umask 077
docker compose exec -T db pg_dump -U surface surface | gzip > surface-$(date +%F).sql.gz
docker compose exec -T app tar czf - -C /data uploads > uploads-$(date +%F).tar.gz
```

Check that the first file is more than a few hundred bytes: a failed dump still writes a small one.

**With your own PostgreSQL** there is no `db` service. Dump with the `pg_dump` 17 in the Surface
image, which reads the same `DATABASE_URL`, in place of the first `docker compose` line:

```sh
docker compose exec -T app sh -c 'pg_dump --no-owner --no-privileges "$DATABASE_URL"' | gzip > surface-$(date +%F).sql.gz
```

`pg_dump` refuses to dump a server newer than itself. For PostgreSQL 18 or later, use that server's
own `pg_dump` or your provider's backups.

To go back to it, with the old version set in `.env`:

```sh
docker compose stop app
docker compose exec -T db dropdb -U surface --force surface
docker compose exec -T db createdb -U surface surface
gunzip -c surface-2026-11-06.sql.gz | docker compose exec -T db psql -U surface -d surface -v ON_ERROR_STOP=1 --single-transaction -q > /dev/null
docker compose run --rm -T --no-deps --entrypoint sh app \
  -c 'rm -rf /data/uploads/* && tar xzf - -C /data' < uploads-2026-11-06.tar.gz
docker compose up -d
```

With your own PostgreSQL, drop, create and load the database with your administrator's tools.

## Don't lose the volumes

`docker compose down` keeps your data. **`docker compose down -v` deletes it**: the database, the
uploads and Caddy's certificates. Never add `-v` unless you mean to start from nothing.
