// PLAN-042 S2: every place that writes an issue's status follows the triage rules (SPEC-042 §4.3,
// §5). A new writer fails this test until it calls `triageSideEffects`, or says why it need not.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const SRC = path.join(import.meta.dirname, '../src');

/** `applies` calls the triage rules; the others can't move an issue into or out of Triage. */
const WRITERS: Readonly<Record<string, 'applies' | { readonly exempt: RegExp }>> = {
  // create (into), issue.update, issue.bulkUpdate and the triage actions (both ways).
  'handlers/issues/core.ts': 'applies',
  // relation.create {type: duplicate}; unmarking only ever leaves a Duplicate status.
  'handlers/relations/index.ts': 'applies',
  'handlers/issues/move-team.ts': 'applies',
  // Turning triage off (SPEC-042 §4.5): the cascade stamps `triagedAt` itself.
  'handlers/teams/update-triage.ts': { exempt: /triagedAt: ctx\.now\(\),\s*snoozedUntil: null,/ },
  // issue.automate skips Triage issues.
  'handlers/issues/automate.ts': { exempt: /if \(from === 'triage'\) return false;/ },
  // issue.autoClose takes open categories only.
  'handlers/issues/auto-core.ts': {
    exempt: /OPEN_CATEGORIES[^=]*= \['backlog', 'unstarted', 'started'\]/,
  },
};

const WRITES =
  /statusSideEffects(<[^>]*>)?\(|repo\.(insert|update|updateWhere|moveIssue)\(\s*'Issue'[^;]{0,200}?statusId/;

const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
);
const read = (file: string) => readFileSync(path.join(SRC, file), 'utf8');

it('lists every file that writes an issue status', () => {
  const found = sources.filter((file) => WRITES.test(read(file))).sort();
  expect(found.filter((file) => WRITERS[file] === undefined)).toEqual([]);
});

it.each(Object.entries(WRITERS))('%s keeps the triage rules', (file, rule) => {
  const source = read(file);
  expect(source).toMatch(rule === 'applies' ? /triageSideEffects(<[^>]*>)?\(/ : rule.exempt);
});
