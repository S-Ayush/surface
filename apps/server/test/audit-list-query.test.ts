// SPEC-071 AC-5, AC-7, E-4, §5: the statement `audit.list` builds and what a row shows, without a
// database (the Postgres version is `audit-leak.int.test.ts`).
import { PgDialect } from 'drizzle-orm/pg-core';
import { auditList } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_TIMEOUT_MESSAGE,
  auditQuery,
  decodeCursor,
  encodeCursor,
  entryOfRow,
  type AuditRow,
  withAuditTimeout,
} from '../src/handlers/audit/list.js';

const ID = '01930000-0000-7000-8000-000000000001';
const TEAM = '01930000-0000-7000-8000-0000000000e1';
const render = (filters: Parameters<typeof auditQuery>[0]) =>
  new PgDialect().sqlToQuery(auditQuery(filters, [TEAM]));
const flat = (text: string) => text.replace(/\s+/g, ' ');

const row: AuditRow = {
  id: ID,
  at_ms: String(Date.parse('2026-12-30T10:00:00.123Z')),
  action: 'issue.purged',
  actor_kind: 'user',
  actor_id: ID,
  actor_name: 'Ada',
  api_key_id: ID,
  ip: '10.0.0.1',
  target_type: 'issue',
  target_id: ID,
  target_label: 'SEC-4',
  data: { count: 1 },
  hidden: false,
};

describe('audit.list’s statement', () => {
  it('has no condition without filters, and asks for one row more than the page', () => {
    const query = render({ limit: 50 });
    expect(flat(query.sql)).not.toContain('WHERE a.action = ANY');
    // The order the index has, so the page is read from it and not sorted out of every row.
    expect(flat(query.sql)).toContain(
      'ORDER BY a.occurred_at DESC NULLS LAST, a.id DESC NULLS LAST LIMIT',
    );
    expect(query.params).toContain(51);
  });

  it('asks what may be shown only of the rows of the page', () => {
    const text = flat(render({ limit: 50 }).sql);
    const picked = text.slice(text.indexOf('picked AS'), text.indexOf('page AS'));
    expect(picked).toContain('LIMIT');
    expect(picked).not.toContain('open_teams');
    expect(text).toContain('AS own_hidden FROM picked a');
  });

  it('applies every filter together', () => {
    const query = render({
      actions: ['auth.login'],
      actorId: ID,
      actorKind: 'mcp',
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-31T00:00:00Z',
      ip: '10.0.0.1',
      target: { type: 'issue', id: ID },
      cursor: encodeCursor({ ms: 1_000, id: ID }),
      limit: 10,
    });
    const text = flat(query.sql);
    for (const part of [
      /a\.action = ANY\(\$\d+::text\[\]\)/,
      /a\.actor_id = \$\d+::uuid/,
      /a\.actor_kind = \$\d+/,
      /a\.occurred_at >= \$\d+::timestamptz/,
      /a\.occurred_at < \$\d+::timestamptz/,
      /a\.ip = \$\d+::inet/,
      /\(a\.occurred_at, a\.id\) < \(\$\d+::timestamptz, \$\d+::uuid\)/,
    ]) {
      expect(text).toMatch(part);
    }
  });

  it('never matches a hidden entry by target, and does by the other filters (L2)', () => {
    expect(flat(render({ target: { type: 'issue', id: ID }, limit: 1 }).sql)).toMatch(
      /a\.target_id = \$\d+::uuid AND NOT \(a\.action = ANY/,
    );
    expect(flat(render({ actorId: ID, limit: 1 }).sql)).not.toContain('AND NOT (a.action');
  });

  it('gives the viewer’s teams to the private-team check', () => {
    expect(render({ limit: 1 }).params).toContainEqual([TEAM]);
  });
});

describe('the statement timeout', () => {
  it('answers a cancelled query with what to do, and nothing else differently', async () => {
    const cancelled = new Error('query failed', { cause: { code: '57014' } });
    // A 4xx: the page shows its message, where a 5xx would read as “unreachable”.
    await expect(withAuditTimeout(() => Promise.reject(cancelled))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: AUDIT_TIMEOUT_MESSAGE,
    });
    const other = new Error('boom');
    await expect(withAuditTimeout(() => Promise.reject(other))).rejects.toBe(other);
  });
});

describe('a row (L1)', () => {
  it('is shown in full when not hidden', () => {
    expect(entryOfRow(row)).toMatchObject({
      occurredAt: '2026-12-30T10:00:00.123Z',
      actor: { id: ID, name: 'Ada' },
      target: { type: 'issue', id: ID, label: 'SEC-4' },
      data: { count: 1 },
      ip: '10.0.0.1',
      detailHidden: false,
    });
  });

  it('keeps only time, person, source and event when hidden', () => {
    const entry = entryOfRow({ ...row, hidden: true });
    expect(entry).toEqual({
      id: ID,
      occurredAt: '2026-12-30T10:00:00.123Z',
      action: 'issue.purged',
      actorKind: 'user',
      actor: { id: ID, name: 'Ada' },
      apiKeyId: null,
      ip: null,
      target: null,
      data: {},
      detailHidden: true,
    });
    expect(auditList.output.safeParse({ entries: [entry], nextCursor: null }).success).toBe(true);
  });
});

describe('input and cursor (E-4)', () => {
  it('round-trips a cursor and refuses a foreign one', () => {
    expect(decodeCursor(encodeCursor({ ms: 12, id: ID }))).toEqual({ ms: 12, id: ID });
    expect(() => decodeCursor('nonsense')).toThrow('That cursor isn’t from this list');
  });

  it('refuses “from” after “to” and a bad address', () => {
    const parse = (input: object) => auditList.input.safeParse(input).success;
    expect(parse({ from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' })).toBe(false);
    expect(parse({ ip: 'nope' })).toBe(false);
    expect(parse({ ip: '2001:db8::1' })).toBe(true);
    expect(auditList.input.parse({}).limit).toBe(50);
  });
});
