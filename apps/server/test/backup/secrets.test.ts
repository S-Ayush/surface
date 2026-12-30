// SPEC-072 AC-4: no password, connection string or `SESSION_SECRET` in arguments, errors or the
// dump, and a load that fails partway is never committed. The tools are stand-in shell scripts.
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { connectionEnv, DUMP_ARGS, pgTools, redact } from '../../src/backup/pg-tools.js';

const PASSWORD = 'p@ss/word-very-secret';
const URL = `postgres://surface:${encodeURIComponent(PASSWORD)}@db.internal:6000/surface?sslmode=require`;

function toolsWith(scripts: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'surface-tools-'));
  for (const [name, body] of Object.entries(scripts)) {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\ndir='${dir}'\n${body}\n`);
    chmodSync(file, 0o755);
  }
  return { dir, tools: pgTools({ databaseUrl: URL, toolPath: `${dir}:/bin:/usr/bin` }) };
}

describe('connecting the tools', () => {
  it('puts the connection in the environment', () => {
    expect(connectionEnv(URL)).toEqual({
      PGHOST: 'db.internal',
      PGPORT: '6000',
      PGUSER: 'surface',
      PGPASSWORD: PASSWORD,
      PGDATABASE: 'surface',
      PGSSLMODE: 'require',
    });
  });

  it('leaves out session, token, attempt and run rows, and the job queue', () => {
    for (const table of [
      'sessions',
      'magic_link_tokens',
      'password_reset_tokens',
      'auth_attempts',
      'backup_runs',
    ]) {
      expect(DUMP_ARGS).toContain(`--exclude-table-data=public.${table}`);
    }
    expect(DUMP_ARGS).toContain('--exclude-schema=pgboss');
  });

  it('keeps the password out of the arguments, and other secrets out of the environment', async () => {
    process.env.SESSION_SECRET_FOR_TEST = 'never-inherited';
    const { dir, tools } = toolsWith({
      pg_dump: 'echo "$@" > "$dir/args"; env > "$dir/env"',
    });
    await tools.dump(1, '00000003-0000001B-1');
    delete process.env.SESSION_SECRET_FOR_TEST;
    const args = readFileSync(path.join(dir, 'args'), 'utf8');
    expect(args).toContain('--snapshot=00000003-0000001B-1');
    expect(args).not.toContain(PASSWORD);
    expect(args).not.toContain('db.internal');
    const env = readFileSync(path.join(dir, 'env'), 'utf8');
    expect(env).toContain(`PGPASSWORD=${PASSWORD}`);
    expect(env).not.toContain('never-inherited');
    expect(env).not.toContain('postgres://');
  });

  it('redacts what a tool prints', async () => {
    const { tools } = toolsWith({
      pg_dump: `echo "bad ${URL} and $PGPASSWORD" >&2; exit 1`,
    });
    const error = await tools.dump(1, 'snap').then(
      () => undefined,
      (e: unknown) => String(e),
    );
    expect(error).toContain('pg_dump failed');
    expect(error).not.toContain(PASSWORD);
    expect(error).not.toContain(encodeURIComponent(PASSWORD));
    expect(redact(`x postgresql://a:b@h/d`, URL)).not.toContain('a:b');
  });
});

describe('loading a dump', () => {
  // `psql` keeps what it is given and confirms only a script that reached its COMMIT.
  const psql =
    'cat > "$dir/sql"; grep -q "^COMMIT;" "$dir/sql" && echo surface-restore-committed; true';
  const load = (restore: string, loader = psql) => {
    const made = toolsWith({ pg_restore: restore, psql: loader });
    const done = made.tools.load(Readable.from(['dump']), 'BEGIN;\n', 'UPDATE x;');
    return { ...made, done, sql: () => readFileSync(path.join(made.dir, 'sql'), 'utf8') };
  };

  it('sends the prologue, the dump and the epilogue, then commits', async () => {
    const { done, sql } = load('cat >/dev/null; echo "CREATE TABLE t ();"');
    await done;
    expect(sql()).toMatch(/^BEGIN;\nCREATE TABLE t \(\);\n\nUPDATE x;\nCOMMIT;\n/);
  });

  it('never commits a dump that pg_restore could not finish', async () => {
    const { done, sql } = load('cat >/dev/null; echo "CREATE TABLE t ();"; exit 1');
    await expect(done).rejects.toMatchObject({ database: 'unchanged' });
    expect(sql()).not.toContain('COMMIT');
  });

  it('says nothing changed when psql refuses a statement', async () => {
    const { done, dir } = load(
      'cat >/dev/null; echo "nonsense"',
      'cat >/dev/null; echo "syntax error" >&2; exit 3',
    );
    await expect(done).rejects.toMatchObject({ database: 'unchanged' });
    expect(existsSync(path.join(dir, 'sql'))).toBe(false);
  });

  it('does not promise anything when the connection drops during the commit', async () => {
    const { done } = load('cat >/dev/null; echo ";"', 'cat >/dev/null; exit 2');
    await expect(done).rejects.toMatchObject({ database: 'unknown' });
  });
});
