/**
 * `pg_dump`, `pg_restore` and `psql` (SPEC-072 §4.4, §4.6). Where to connect, and the password,
 * travel only in the child's environment: no argument holds them, and nothing a tool prints is
 * passed on before they are redacted. The dump moves through file descriptors and pipes, so the
 * tools are never given a path.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import pg from 'pg';
import { REDACTED } from '../logger.js';

/** Table data that never goes into a backup (SPEC-072 §4.3 item 2, AC-4). */
export const EXCLUDED_TABLE_DATA = [
  'public.sessions',
  'public.magic_link_tokens',
  'public.password_reset_tokens',
  'public.auth_attempts',
  'public.backup_runs',
] as const;

export const DUMP_ARGS: readonly string[] = [
  '--format=custom',
  '--no-owner',
  '--no-privileges',
  '--no-password',
  '--exclude-schema=pgboss',
  ...EXCLUDED_TABLE_DATA.map((table) => `--exclude-table-data=${table}`),
];

/** `--no-comments`: `COMMENT ON EXTENSION` needs the extension's owner (E-5). */
const RESTORE_ARGS = ['--no-owner', '--no-privileges', '--no-comments', '--file=-'];
const PSQL_ARGS = ['-X', '-q', '-t', '-A', '--no-password', '-v', 'ON_ERROR_STOP=1', '--file=-'];
/** Printed by `psql` once the load's `COMMIT` has succeeded. */
const COMMITTED = 'surface-restore-committed';

/** libpq's variable for each URL parameter that matters to it beyond where and who. */
const URL_PARAMETERS: Record<string, string> = {
  sslmode: 'PGSSLMODE',
  sslrootcert: 'PGSSLROOTCERT',
  sslcert: 'PGSSLCERT',
  sslkey: 'PGSSLKEY',
  options: 'PGOPTIONS',
  connect_timeout: 'PGCONNECT_TIMEOUT',
  channel_binding: 'PGCHANNELBINDING',
  gssencmode: 'PGGSSENCMODE',
  target_session_attrs: 'PGTARGETSESSIONATTRS',
};

/**
 * The connection as `PG*` variables. Host, user, password and database are read by node-postgres
 * itself, so the tools reach exactly what the server reaches, whatever the password holds.
 */
export function connectionEnv(databaseUrl: string): Record<string, string> {
  const env: Record<string, string> = {};
  const set = (name: string, value: unknown) => {
    if ((typeof value === 'string' || typeof value === 'number') && `${value}` !== '') {
      env[name] = `${value}`;
    }
  };
  // Parses the URL; it connects to nothing.
  const client = new pg.Client({ connectionString: databaseUrl });
  set('PGHOST', client.host);
  set('PGPORT', client.port);
  set('PGUSER', client.user);
  set('PGPASSWORD', client.password);
  set('PGDATABASE', client.database);
  const query = databaseUrl.split('#')[0]?.split('?').slice(1).join('?') ?? '';
  for (const [parameter, value] of new URLSearchParams(query)) {
    const name = URL_PARAMETERS[parameter];
    if (name) set(name, value);
  }
  // node-postgres's own value; libpq doesn't know it.
  if (env.PGSSLMODE === 'no-verify') env.PGSSLMODE = 'require';
  return env;
}

/** `text` without the connection string or the password. */
export function redact(text: string, databaseUrl: string): string {
  const secrets = [databaseUrl];
  let password: string | undefined;
  try {
    password = connectionEnv(databaseUrl).PGPASSWORD;
  } catch {
    // An unreadable URL: the pattern below still hides its credentials.
  }
  if (password) secrets.push(password, encodeURIComponent(password));
  let result = text.replace(/\b(postgres(?:ql)?:\/\/)[^\s"'@]*@/gi, `$1${REDACTED}@`);
  for (const secret of secrets) result = result.replaceAll(secret, REDACTED);
  return result;
}

export class ToolError extends Error {
  override name = 'ToolError';
}

/** A load that failed: whether the database is certainly as it was, or may have been replaced. */
export class LoadError extends Error {
  override name = 'LoadError';
  constructor(
    message: string,
    readonly database: 'unchanged' | 'unknown',
  ) {
    super(message);
  }
}

export interface PgTools {
  /** The major version of `pg_dump`. */
  major(): Promise<number>;
  /** Dumps the database, as the exported `snapshot` sees it, into the open file `fd`. */
  dump(fd: number, snapshot: string, signal?: AbortSignal): Promise<void>;
  /** Fails unless `pg_restore` can read the dump's table of contents. */
  list(dump: Readable): Promise<void>;
  /**
   * In one transaction: `prologue`, the dump, `epilogue`, `COMMIT`. The `COMMIT` is sent only
   * after `pg_restore` has read the whole dump, so a dump that fails partway is never committed.
   */
  load(dump: Readable, prologue: string, epilogue: string): Promise<void>;
}

const STDERR_KEPT = 4096;

interface Exit {
  readonly code: number | null;
  readonly stderr: string;
}

/** Resolves when the process is gone and its output is read. */
function exitOf(child: ChildProcess, name: string): Promise<Exit> {
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_KEPT);
  });
  return new Promise((resolve) => {
    child.on('error', (error: NodeJS.ErrnoException) => {
      const why = error.code === 'ENOENT' ? `${name} is not installed` : error.message;
      resolve({ code: null, stderr: why });
    });
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

export function pgTools({
  databaseUrl,
  toolPath,
}: {
  databaseUrl: string;
  toolPath: string;
}): PgTools {
  // Made when a tool runs, so a URL the tools can't use fails a backup, never the server's start.
  // Nothing else of the server's environment goes to them: it holds `SESSION_SECRET`.
  const environment = () => {
    try {
      return {
        ...connectionEnv(databaseUrl),
        PATH: toolPath,
        PGAPPNAME: 'surface-cli-backup',
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ToolError(
        redact(`DATABASE_URL can't be used by the PostgreSQL tools: ${reason}`, databaseUrl),
      );
    }
  };
  const failure = (name: string, exit: Exit) =>
    new ToolError(
      redact(`${name} failed (exit ${exit.code ?? 'none'}): ${exit.stderr.trim()}`, databaseUrl),
    );

  /** Feeds `source` to `target`; resolves to the source's error, if it had one. */
  const feed = (source: Readable, target: Writable): (() => Error | undefined) => {
    let failed: Error | undefined;
    source.on('error', (error) => {
      failed = error;
      target.destroy();
    });
    // The tool may stop reading early (`--list` needs only the table of contents).
    target.on('error', () => source.destroy());
    source.pipe(target);
    return () => failed;
  };

  return {
    async major() {
      const child = spawn('pg_dump', ['--version'], { env: environment() });
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      const exit = await exitOf(child, 'pg_dump');
      const major = Number(/\(PostgreSQL\) (\d+)/.exec(out)?.[1]);
      if (exit.code !== 0 || !Number.isInteger(major)) throw failure('pg_dump --version', exit);
      return major;
    },

    async dump(fd, snapshot, signal) {
      const child = spawn('pg_dump', [...DUMP_ARGS, `--snapshot=${snapshot}`], {
        env: environment(),
        stdio: ['ignore', fd, 'pipe'],
        ...(signal ? { signal } : {}),
      });
      const exit = await exitOf(child, 'pg_dump');
      if (exit.code !== 0) throw failure('pg_dump', exit);
    },

    async list(dump) {
      const child = spawn('pg_restore', ['--list'], {
        env: environment(),
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      if (!child.stdin) throw new ToolError('pg_restore has no input.');
      const exited = exitOf(child, 'pg_restore');
      const sourceError = feed(dump, child.stdin);
      const exit = await exited;
      dump.destroy();
      const error = sourceError();
      if (error) throw error;
      if (exit.code !== 0) throw failure('pg_restore --list', exit);
    },

    async load(dump, prologue, epilogue) {
      const env = environment();
      const psql = spawn('psql', PSQL_ARGS, { env });
      const restore = spawn('pg_restore', RESTORE_ARGS, { env });
      let output = '';
      psql.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        output = (output + chunk).slice(-STDERR_KEPT);
      });
      const psqlExit = exitOf(psql, 'psql');
      const restoreExit = exitOf(restore, 'pg_restore');
      // A `psql` that stopped would leave `pg_restore` blocked on a full pipe.
      let psqlGone = false;
      void psqlExit.then(() => {
        psqlGone = true;
        restore.stdout.destroy();
        restore.kill();
      });
      psql.stdin.on('error', () => undefined);
      psql.stdin.write(prologue);
      const sourceError = feed(dump, restore.stdin);
      restore.stdout.pipe(psql.stdin, { end: false });
      const restored = await restoreExit;
      const whole = restored.code === 0 && sourceError() === undefined && !psqlGone;
      // Without the COMMIT, ending the input rolls everything back.
      psql.stdin.end(whole ? `\n${epilogue}\nCOMMIT;\nSELECT '${COMMITTED}';\n` : undefined);
      const loaded = await psqlExit;
      dump.destroy();
      if (output.includes(COMMITTED)) return;
      // Exit 3 is an error in the script, before the COMMIT could run.
      if (!whole || loaded.code === 3) {
        const [name, exit] =
          loaded.code !== 0 && loaded.code !== null
            ? (['psql', loaded] as const)
            : (['pg_restore', restored] as const);
        const reason = sourceError()?.message ?? failure(name, exit).message;
        throw new LoadError(reason, 'unchanged');
      }
      throw new LoadError(failure('psql', loaded).message, 'unknown');
    },
  };
}
