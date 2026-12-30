// PLAN-042 S2: every write of an issue's status follows the triage rules (SPEC-042 §4.3, §5). A new
// write, in a new file or in a listed one, fails here until it applies them or says why it need not.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join(import.meta.dirname, '../src');

/** What must hold of one write: a pattern in the write itself, or in its file. */
type Rule = { readonly write: RegExp } | { readonly file: RegExp };

/** One rule for each status write of the file, in source order. */
const WRITERS: Readonly<Record<string, readonly Rule[]>> = {
  'handlers/issues/core.ts': [
    // createIssue: a new row's triage fields are null, which is what entering Triage sets.
    { file: /\.\.\.\(status\.category === 'triage' && \{ triage: true \}\)/ },
    // writeUpdate: issue.update, issue.bulkUpdate and the triage actions, both ways.
    {
      file: /const stamped = triageSideEffects<Date>[\s\S]{0,120}patch\.triagedAt = stamped\.triagedAt;\s*patch\.snoozedUntil = stamped\.snoozedUntil;/,
    },
  ],
  'handlers/relations/index.ts': [
    // relation.create {type: duplicate}.
    { write: /fromTriage && triageSideEffects/ },
    // Unmarking only ever leaves a Duplicate status.
    { file: /if \(current\?\.category !== 'duplicate'\) return undefined;/ },
  ],
  'handlers/issues/move-team.ts': [{ write: /triageSideEffects/ }],
  // Turning triage off (SPEC-042 §4.5): the cascade stamps `triagedAt` itself.
  'handlers/teams/update-triage.ts': [{ write: /triagedAt: ctx\.now\(\),\s*snoozedUntil: null,/ }],
  // issue.automate skips Triage issues.
  'handlers/issues/automate.ts': [{ file: /if \(from === 'triage'\) return false;/ }],
  // issue.autoClose takes open categories only.
  'handlers/issues/auto-core.ts': [
    { file: /OPEN_CATEGORIES[^=]*= \['backlog', 'unstarted', 'started'\]/ },
  ],
};

/** The text from the bracket at `open` to the one that closes it. */
function balanced(source: string, open: number): string {
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if ('([{'.includes(source.charAt(at))) depth += 1;
    else if (')]}'.includes(source.charAt(at))) depth -= 1;
    if (depth === 0) return source.slice(open, at + 1);
  }
  return source.slice(open);
}

/** A call, with the object literal of any local it passes. */
function expanded(source: string, at: number, call: string): string {
  const locals = [...call.matchAll(/,\s*(\w+)\s*(?=[,)])/g)].map(([, name]) => {
    const declared = [
      ...source.slice(0, at).matchAll(new RegExp(`const ${name}\\b[^=]*= \\{`, 'g')),
    ];
    const last = declared.at(-1);
    return last === undefined ? '' : balanced(source, last.index + last[0].length - 1);
  });
  return [call, ...locals].join('\n');
}

function statusWrites(source: string): string[] {
  const calls = source.matchAll(/repo\s*\.\s*(insert|update|updateWhere|updateEach|moveIssue)\(/g);
  return [...calls].flatMap((match) => {
    const [head, method] = match;
    const call = balanced(source, match.index + head.length - 1);
    if (method !== 'moveIssue' && !/^\(\s*'Issue'/.test(call)) return [];
    const whole = expanded(source, match.index, call);
    return /\bstatusId\b\s*[,:}]/.test(whole) ? [whole] : [];
  });
}

const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
);
const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8');

describe('the writes of an issue status', () => {
  it('are all in the files listed, one rule each', () => {
    const found = Object.fromEntries(
      sources.flatMap((file) => {
        const count = statusWrites(read(file)).length;
        return count === 0 ? [] : [[file, count]];
      }),
    );
    const listed = Object.fromEntries(
      Object.entries(WRITERS).map(([file, rules]) => [file, rules.length]),
    );
    expect(found).toEqual(listed);
  });

  it.each(Object.entries(WRITERS))('%s: each keeps the triage rules', (file, rules) => {
    const source = read(file);
    const writes = statusWrites(source);
    rules.forEach((rule, at) => {
      if ('write' in rule) expect(writes[at]).toMatch(rule.write);
      else expect(source).toMatch(rule.file);
    });
  });
});
