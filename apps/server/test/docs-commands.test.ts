// SPEC-072 AC-17: every `surface …` command the operator guides print exists, with its flags.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLI_COMMANDS } from '../src/cli/run.js';

const docs = new URL('../../../docs/ops/', import.meta.url);

/** The commands of a guide: in a shell block or between backticks, after `surface`. */
function commandsIn(markdown: string): { command: string; flags: string[] }[] {
  const code = [
    ...[...markdown.matchAll(/^ *```(?:sh|bash)\n(.*?)^ *```/gms)].flatMap((m) =>
      (m[1] ?? '').replace(/\\\n/g, ' ').split('\n'),
    ),
    ...[...markdown.replace(/^ *```.*?^ *```/gms, '').matchAll(/`([^`]+)`/g)].map(
      (m) => m[1] ?? '',
    ),
  ];
  return code.flatMap((line) => {
    // `surface` as a command: not the database, user or folder of that name.
    const found = /(?:^|exec (?:-T )?app |run --rm app )surface ([a-z][a-z-]*)((?: [^#|>]*)?)/.exec(
      line.trim(),
    );
    if (!found?.[1]) return [];
    return [{ command: found[1], flags: (found[2] ?? '').match(/--[a-z-]+/g) ?? [] }];
  });
}

describe('the operator guides (AC-17)', () => {
  const all = readdirSync(docs)
    .filter((name) => name.endsWith('.md'))
    .flatMap((file) =>
      commandsIn(readFileSync(new URL(file, docs), 'utf8')).map((found) => ({ file, ...found })),
    );

  it('name only commands and flags the CLI has', () => {
    const unknown = all.filter(({ command, flags }) => {
      const known = CLI_COMMANDS.get(command);
      return !known || flags.some((flag) => !known.includes(flag));
    });
    expect(unknown).toEqual([]);
  });

  it('are read: the backup, restore and doctor commands are found', () => {
    const found = new Set(all.map(({ command }) => command));
    for (const command of ['backup', 'restore', 'doctor', 'version']) {
      expect(found, command).toContain(command);
    }
  });

  it('would catch a command or flag that doesn’t exist', () => {
    expect(
      commandsIn('```sh\ndocker compose run --rm app surface resotre x.tar --force\n```'),
    ).toEqual([{ command: 'resotre', flags: ['--force'] }]);
  });
});
