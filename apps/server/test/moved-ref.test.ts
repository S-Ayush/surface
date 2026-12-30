// SPEC-031 E-4: the "moved to" answer that replaces a status's NOT_FOUND. The SQL's visibility is
// covered with Postgres in `moved-ref-leak.int.test.ts`.
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import { explainMovedIssue } from '../src/handlers/issues/moved-ref.js';
import { actorFor } from './helpers.js';

const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000c1';
const input = { issue: ISSUE, status: STATUS };
const missing = new SurfaceError('NOT_FOUND', 'Status not found');
const ada = actorFor({ id: '0192f0c1-7e5a-7b3c-9d4e-0000000000a1' });

function fakeTx(rows: unknown[]) {
  const seen: { where?: SQL; queries: number } = { queries: 0 };
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (where: SQL) => ((seen.where = where), chain),
    limit: () => Promise.resolve(rows),
  };
  const tx = { select: () => ((seen.queries += 1), chain) };
  return { tx: tx as unknown as Parameters<typeof explainMovedIssue>[3], seen };
}

const answer = (run: Promise<never>) =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('explainMovedIssue (SPEC-031 E-4)', () => {
  it('names the new identifier', async () => {
    const { tx } = fakeTx([{ key: 'DES', number: 31 }]);
    expect(await answer(explainMovedIssue('issue.update', input, ada, tx, missing))).toMatchObject({
      code: 'CONFLICT',
      message: 'This issue moved to DES-31',
    });
  });

  it('only counts an old status of another team, so A -> B -> A says nothing', async () => {
    const { tx, seen } = fakeTx([]);
    expect(await answer(explainMovedIssue('issue.update', input, ada, tx, missing))).toBe(missing);
    const { sql } = new PgDialect({ casing: 'snake_case' }).sqlToQuery(seen.where as SQL);
    expect(sql).toContain('"from_team_id" <> "issues"."team_id"');
  });

  it.each([
    ['another operation', 'issue.delete', input, missing],
    ['no status', 'issue.update', { issue: ISSUE }, missing],
    ['an identifier', 'issue.update', { issue: 'ENG-1', status: STATUS }, missing],
    ['another error', 'issue.update', input, new SurfaceError('FORBIDDEN', 'No')],
  ])('rethrows without a query for %s', async (_case, operation, given, error) => {
    const { tx, seen } = fakeTx([{ key: 'DES', number: 31 }]);
    expect(await answer(explainMovedIssue(operation, given, ada, tx, error))).toBe(error);
    expect(seen.queries).toBe(0);
  });
});
