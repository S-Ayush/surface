// PLAN-043 S3, SPEC-043 §5.3, §5.4: what the DocumentRef and ResourceLinkRef lookups ask the
// database, and what they answer for a row it does not return. The filters themselves need
// Postgres (`document-leak.int.test.ts`, not run).
/* eslint-disable @typescript-eslint/require-await -- the fakes answer at once. */
import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { lookup, type LookupContext } from '../src/executor/refs/sources.js';
import { actorFor } from './helpers.js';

const ID = '01930000-0000-7000-8000-000000004301';
const key = actorFor(
  { id: 'ada', publicTeams: ['eng'] },
  {
    kind: 'api',
    apiKey: { id: 'k', permissions: null, teamIds: ['eng'], allowDestructive: true },
  },
);

function at(rows: object[]) {
  const calls: [string, unknown[]][] = [];
  const db = {
    query: async (text: string, params: unknown[]) => {
      calls.push([text.replace(/\s+/g, ' '), params]);
      return { rows };
    },
  } as unknown as Queryable;
  const ctx: LookupContext = { db, actor: key, path: ['document'], allowInactive: false };
  return { ctx, calls };
}

describe('the document and link lookups', () => {
  it.each([
    ['DocumentRef', ID],
    ['DocumentRef', 'Canary title'],
    ['ResourceLinkRef', ID],
  ] as const)('filters %s %s by sync groups and the key’s teams', async (type, value) => {
    const db = at([]);
    await expect(lookup(type, value, db.ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const [text, params] = db.calls[0] ?? ['', []];
    expect(text).toContain('.sync_groups && $2::text[]');
    expect(text).toContain('pt.team_id = ANY($3::uuid[])');
    expect(params[1]).toContain('workspace');
    expect(params[2]).toEqual(['eng']);
  });

  it('never names a deleted document or project by title', async () => {
    const db = at([]);
    await expect(lookup('DocumentRef', 'Notes', db.ctx)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(db.calls[0]?.[0]).toContain('d.deleted_at IS NULL AND p.deleted_at IS NULL');
  });

  it('asks for an id when a title is shared, listing only what was returned (E-1)', async () => {
    const db = at([
      { id: 'one', title: 'Notes', syncGroups: ['workspace'] },
      { id: 'two', title: 'Notes', syncGroups: ['workspace'] },
    ]);
    await expect(lookup('DocumentRef', 'Notes', db.ctx)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      details: {
        candidates: [
          { id: 'one', label: 'Notes' },
          { id: 'two', label: 'Notes' },
        ],
      },
    });
  });

  it('knows no link by name', async () => {
    const db = at([{ id: 'one' }]);
    await expect(lookup('ResourceLinkRef', 'Guide', db.ctx)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(db.calls).toHaveLength(0);
  });
});
