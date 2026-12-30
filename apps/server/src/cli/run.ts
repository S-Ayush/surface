/**
 * `surface <command>` (SPEC-004 §9): argument parsing and dispatch.
 *
 * Commands load what they need on demand, so `surface serve` with a bad config
 * still exits within a second (AC-6) and `surface version` never needs a database
 * or a valid configuration.
 */
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig, type Config } from '../config.js';
import { EXIT, type CliIo } from './io.js';

export interface CliOptions {
  /** Environment for `loadConfig()`; defaults to the process environment. */
  env?: NodeJS.ProcessEnv;
}

const USAGE = `Usage: surface <command> [options]

Commands:
  serve                   Run the server (the default)
  migrate                 Apply pending database migrations, then exit
  doctor [--json]         Check the configuration, database, data volume, email and public URL
  version [--json]        Print the version, commit and schema level
  setup-token             Print a fresh setup link while setup is incomplete
  reset-password <email>  Print a one-time password reset link for a user
  backup [--json]         Back up the database and uploads to DATA_DIR/backups. The file holds
                          everything, password hashes included
  restore <file> [--replace] [--skip-space-check] [--json]
                          Restore a backup, with Surface stopped; --replace deletes what is there,
                          --skip-space-check restores without looking at the free disk space.
                          Checksums find damage, not tampering: restore only files you trust

Options:
  -h, --help              Show this help
  -V, --version           Same as "surface version"

Configuration comes from environment variables. Every one is documented in .env.example.
`;

interface CommandSpec {
  /** Positional arguments after the command name. */
  args: readonly string[];
  /** A sample of `args`, shown when they are missing. */
  example?: string;
  json: boolean;
  /** Takes `--replace`. */
  replace?: boolean;
  /** Takes `--skip-space-check`. */
  skipSpaceCheck?: boolean;
}

const COMMANDS = {
  serve: { args: [], json: false },
  migrate: { args: [], json: false },
  doctor: { args: [], json: true },
  version: { args: [], json: true },
  'setup-token': { args: [], json: false },
  'reset-password': { args: ['email'], example: 'ada@example.com', json: false },
  backup: { args: [], json: true },
  restore: {
    args: ['file'],
    example: 'surface-auto-20261230T020000Z-v1.0.0.tar',
    json: true,
    replace: true,
    skipSpaceCheck: true,
  },
} as const satisfies Record<string, CommandSpec>;

type CommandName = keyof typeof COMMANDS;

/** What the guides may name (SPEC-072 AC-17): each command and the flags it takes. */
export const CLI_COMMANDS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries<CommandSpec>(COMMANDS).map(([name, spec]) => [
    name,
    [
      ...(spec.json ? ['--json'] : []),
      ...(spec.replace ? ['--replace'] : []),
      ...(spec.skipSpaceCheck ? ['--skip-space-check'] : []),
    ],
  ]),
);

function isCommand(name: string): name is CommandName {
  return Object.hasOwn(COMMANDS, name);
}

class UsageError extends Error {}

interface Invocation {
  command: CommandName | 'help';
  json: boolean;
  replace: boolean;
  skipSpaceCheck: boolean;
  /** The positional arguments after the command name, as many as `COMMANDS` declares. */
  args: readonly string[];
}

function parseFlags(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'V' },
        json: { type: 'boolean' },
        replace: { type: 'boolean' },
        'skip-space-check': { type: 'boolean' },
      },
    });
  } catch (error) {
    // parseArgs explains unknown or malformed options in its message.
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

function parse(argv: string[]): Invocation {
  const { values, positionals } = parseFlags(argv);
  if (values.help) {
    return { command: 'help', json: false, replace: false, skipSpaceCheck: false, args: [] };
  }

  if (values.version && positionals.length > 0) {
    throw new UsageError(`--version can't be combined with a command ("${positionals[0]}").`);
  }
  // `docker compose run --rm app surface backup` passes "surface" on to the image's entrypoint.
  const words = positionals[0] === 'surface' ? positionals.slice(1) : positionals;
  const [name = values.version ? 'version' : 'serve', ...rest] = words;
  if (!isCommand(name)) throw new UsageError(`Unknown command "${name}".`);

  const spec: CommandSpec = COMMANDS[name];
  if (rest.length < spec.args.length) {
    const needs = spec.args.map((a) => `<${a}>`).join(' ');
    const example = spec.example ? `, e.g. surface ${name} ${spec.example}` : '';
    throw new UsageError(`surface ${name} needs ${needs}${example}.`);
  }
  if (rest.length > spec.args.length) {
    throw new UsageError(`surface ${name} does not take "${rest[spec.args.length]}".`);
  }
  if (values.json && !spec.json) throw new UsageError(`surface ${name} does not support --json.`);
  if (values.replace && !spec.replace) {
    throw new UsageError(`surface ${name} does not support --replace.`);
  }
  if (values['skip-space-check'] && !spec.skipSpaceCheck) {
    throw new UsageError(`surface ${name} does not support --skip-space-check.`);
  }
  return {
    command: name,
    json: values.json ?? false,
    replace: values.replace ?? false,
    skipSpaceCheck: values['skip-space-check'] ?? false,
    args: rest,
  };
}

/** Load and validate config, printing the problems when it is invalid. */
function configOrExit(io: CliIo, env: NodeJS.ProcessEnv | undefined): Config | undefined {
  try {
    return loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(`${error.message}\n`);
      return undefined;
    }
    throw error;
  }
}

/** Run the CLI and return the exit code. `serve` returns once the server is ready. */
export async function runCli(argv: string[], io: CliIo, options: CliOptions = {}): Promise<number> {
  let invocation: Invocation;
  try {
    invocation = parse(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message} Run "surface --help" to see the commands.\n`);
    return EXIT.usage;
  }

  switch (invocation.command) {
    case 'help':
      io.out(USAGE);
      return EXIT.ok;

    case 'version': {
      const { versionCommand } = await import('./version.js');
      return versionCommand(io, { json: invocation.json });
    }

    case 'serve': {
      const config = configOrExit(io, options.env);
      if (!config) return EXIT.failure;
      const { serve } = await import('../server.js');
      await serve(config);
      return EXIT.ok;
    }

    case 'migrate': {
      const config = configOrExit(io, options.env);
      if (!config) return EXIT.failure;
      const { migrateCommand } = await import('./migrate.js');
      return migrateCommand(config);
    }

    case 'doctor': {
      const { doctorCommand } = await import('./doctor/doctor.js');
      return doctorCommand(io, { json: invocation.json, env: options.env });
    }

    case 'setup-token': {
      const config = configOrExit(io, options.env);
      if (!config) return EXIT.failure;
      const { setupTokenCommand } = await import('./setup-token.js');
      return setupTokenCommand(io, config);
    }

    case 'backup': {
      const config = configOrExit(io, options.env);
      if (!config) return EXIT.failure;
      const { backupCommand } = await import('./backup.js');
      return backupCommand(io, config, { json: invocation.json });
    }

    case 'restore': {
      const config = configOrExit(io, options.env);
      if (!config) return EXIT.failure;
      const { restoreCommand } = await import('./restore.js');
      return restoreCommand(io, config, invocation.args[0] ?? '', {
        json: invocation.json,
        replace: invocation.replace,
        skipSpaceCheck: invocation.skipSpaceCheck,
      });
    }

    case 'reset-password': {
      const config = configOrExit(io, options.env);
      if (!config) return EXIT.failure;
      const { resetPasswordCommand } = await import('./reset-password.js');
      return resetPasswordCommand(io, config, invocation.args[0] ?? '');
    }
  }
}
