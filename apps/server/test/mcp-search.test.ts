// PLAN-061 S3, SPEC-061 §4.4 (AC-7, AC-8, AC-9): `search_operations`, on the real registry.
import { propertyParameters } from '@surface/config/properties';
import { KEY_PERMISSIONS, userActor, type ApiKeyScope } from '@surface/domain';
import { OPERATION_DOMAINS, registry, type AnyOperation } from '@surface/operations';
import fc from 'fast-check';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { createExecutor } from '../src/executor/execute.js';
import { HANDLERS } from '../src/handlers/index.js';
import {
  BROWSE_LIMIT,
  SEARCH_MAX_BYTES,
  clearSearchIndexes,
  searchOperations,
} from '../src/mcp/search.js';
import { SEARCH_QUERIES } from './mcp-search-queries.js';

const executor = createExecutor({
  pool: { connect: () => Promise.reject(new Error('no database')) } as unknown as Pool,
  registry,
  handlers: HANDLERS,
  log: pino({ level: 'silent' }),
  allowInternal: false,
  syncedModels: [],
});
// What a signed-in person can find: everything public (a key sees less, never more).
const visible = executor.operations(userActor({ userId: 'u1', role: 'admin', memberships: [] }));

function names(query: string, limit = 10): string[] {
  const answer = searchOperations(visible, { query, limit });
  return 'operations' in answer ? answer.operations.map((op) => op.name) : [];
}

describe('search quality (AC-8)', () => {
  it('finds the expected operation in the top 3 for at least 95% of the fixed queries, and in the top 10 for all', () => {
    const misses3: string[] = [];
    const misses10: string[] = [];
    for (const { query, expect: want } of SEARCH_QUERIES) {
      const found = names(query, 10);
      if (!found.includes(want))
        misses10.push(`${query} → ${want} (got ${found.slice(0, 3).join(', ')})`);
      if (!found.slice(0, 3).includes(want))
        misses3.push(`${query} → ${want} (got ${found.slice(0, 3).join(', ')})`);
    }
    expect(SEARCH_QUERIES.length).toBeGreaterThanOrEqual(50);
    // At least two queries for every domain that has a public operation (AC-8).
    const perDomain = new Map<string, number>();
    for (const { expect: want } of SEARCH_QUERIES) {
      const domain = visible.find((op) => op.name === want)?.domain;
      if (domain !== undefined) perDomain.set(domain, (perDomain.get(domain) ?? 0) + 1);
    }
    const thin = [...new Set(visible.map((op) => op.domain))].filter(
      (d) => (perDomain.get(d) ?? 0) < 2,
    );
    expect(thin, 'domains with fewer than two fixed queries').toEqual([]);
    expect(misses10, 'not in the top 10').toEqual([]);
    expect(
      misses3.length / SEARCH_QUERIES.length,
      `not in the top 3:\n${misses3.join('\n')}`,
    ).toBeLessThanOrEqual(0.05);
  });
});

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('browsing and limits (AC-9)', () => {
  it('lists the domains with their counts for an empty query, and for blank ones', () => {
    for (const query of ['', '   ', '\n\t']) {
      const answer = searchOperations(visible, { query, limit: 5 });
      expect(answer).toMatchObject({ ok: true });
      expect('domains' in answer).toBe(true);
      if (!('domains' in answer)) continue;
      const counted = answer.domains.reduce((sum, d) => sum + d.count, 0);
      expect(counted).toBe(visible.length);
      expect(
        answer.domains.every((d) => (OPERATION_DOMAINS as readonly string[]).includes(d.domain)),
      ).toBe(true);
    }
  });

  it('lists the operations of one domain for an empty query, at most 100, as name, kind and summary', () => {
    const answer = searchOperations(visible, { query: '', domain: 'issue', limit: 5 });
    if (!('operations' in answer)) throw new Error('expected operations');
    expect(answer.operations.length).toBeGreaterThan(5);
    expect(answer.operations.length).toBeLessThanOrEqual(BROWSE_LIMIT);
    for (const op of answer.operations) {
      expect(Object.keys(op).sort()).toEqual(['kind', 'name', 'summary']);
      expect(op.name.startsWith('issue.')).toBe(true);
    }
  });

  it('answers a limit of 1 with one entry and never more than asked', () => {
    for (const limit of [1, 3, 10]) {
      const answer = searchOperations(visible, { query: 'issue', limit });
      if (!('operations' in answer)) throw new Error('expected operations');
      expect(answer.operations.length).toBeLessThanOrEqual(limit);
    }
  });

  it('keeps to the domain and the kind it was given', () => {
    const answer = searchOperations(visible, {
      query: 'create',
      domain: 'issue',
      kind: 'mutation',
      limit: 10,
    });
    if (!('operations' in answer)) throw new Error('expected operations');
    expect(answer.operations.length).toBeGreaterThan(0);
    for (const op of answer.operations) {
      expect(op.name.startsWith('issue.')).toBe(true);
      expect(op.kind).toBe('mutation');
    }
  });

  it('answers no match with an empty list and a hint, not an error', () => {
    const answer = searchOperations(visible, { query: 'zzzqxv', limit: 5 });
    expect(answer).toMatchObject({ ok: true, operations: [] });
    expect('hint' in answer && typeof answer.hint === 'string').toBe(true);
  });

  it('breaks ties by name, whatever order the operations come in', () => {
    const base = visible.find((op) => op.name === 'issue.get');
    if (base === undefined) throw new Error('issue.get is missing');
    const copy = (name: string): AnyOperation => ({ ...base, name });
    const twins = [copy('issue.zeta'), copy('issue.alpha'), copy('issue.mid')];
    for (const order of [twins, [...twins].reverse(), [twins[1], twins[2], twins[0]]]) {
      const answer = searchOperations(
        order.filter((op): op is AnyOperation => op !== undefined),
        {
          query: 'get an issue',
          limit: 10,
        },
      );
      if (!('operations' in answer)) throw new Error('expected operations');
      expect(answer.operations.map((op) => op.name)).toEqual([
        'issue.alpha',
        'issue.mid',
        'issue.zeta',
      ]);
    }
  });

  it('ranks a deprecated operation below the one that replaces it (E12)', () => {
    const base = visible.find((op) => op.name === 'issue.get');
    if (base === undefined) throw new Error('issue.get is missing');
    const old: AnyOperation = {
      ...base,
      // Sorts first by name, so only the penalty can put it second.
      name: 'issue.aaaOld',
      deprecated: { since: '1.0.0', replacedBy: 'issue.zzzNew' },
    };
    const fresh: AnyOperation = { ...base, name: 'issue.zzzNew' };
    const answer = searchOperations([old, fresh], { query: 'get an issue', limit: 10 });
    if (!('operations' in answer)) throw new Error('expected operations');
    expect(answer.operations.map((op) => op.name)).toEqual(['issue.zzzNew', 'issue.aaaOld']);
  });

  it('tells the caller when a domain has more than 100 operations', () => {
    const base = visible.find((op) => op.domain === 'issue');
    if (base === undefined) throw new Error('no issue operation');
    const many = Array.from({ length: 130 }, (_, i): AnyOperation => ({
      ...base,
      name: `issue.op${String(i).padStart(3, '0')}`,
    }));
    const answer = searchOperations(many, { query: '', domain: 'issue', limit: 5 });
    if (!('operations' in answer)) throw new Error('expected operations');
    expect(answer.operations).toHaveLength(BROWSE_LIMIT);
    expect(answer.omitted).toBe(30);
  });

  it('gives the same answer, in the same order, every time', () => {
    const first = searchOperations(visible, { query: 'update a project', limit: 10 });
    clearSearchIndexes();
    const second = searchOperations(visible, { query: 'update a project', limit: 10 });
    expect(second).toEqual(first);
  });

  it('keeps every entry small and every answer under the size cap, dropping whole entries', () => {
    for (const op of visible) {
      const answer = searchOperations([op], { query: op.name, limit: 1 });
      if (!('operations' in answer)) throw new Error(`no entry for ${op.name}`);
      expect(answer.operations, op.name).toHaveLength(1);
      expect(bytes(answer.operations[0]), op.name).toBeLessThan(8 * 1024);
    }
    const tight = searchOperations(visible, { query: 'issue', limit: 10 }, { maxBytes: 1500 });
    expect(bytes(tight)).toBeLessThanOrEqual(1500);
    if (!('operations' in tight)) throw new Error('expected operations');
    expect(tight.operations.length).toBeLessThan(10);
    expect(tight.omitted).toBeGreaterThan(0);
    expect(bytes(searchOperations(visible, { query: 'issue', limit: 10 }))).toBeLessThanOrEqual(
      SEARCH_MAX_BYTES,
    );
  });
});

describe('odd queries (E10)', () => {
  it.each([
    '.*',
    '[a-',
    '(((',
    '\\',
    '🙂🙂',
    '!!!???',
    "'; DROP TABLE issue; --",
    '\u0000',
    'a'.repeat(200),
  ])('answers ok, with at most the limit, and does not throw, for %j', (query) => {
    const answer = searchOperations(visible, { query, limit: 5 });
    expect(answer).toMatchObject({ ok: true });
    if ('operations' in answer) expect(answer.operations.length).toBeLessThanOrEqual(5);
  });

  it('treats punctuation only and emoji only as no match, not as browsing', () => {
    for (const query of ['!!!', '🙂']) {
      const answer = searchOperations(visible, { query, limit: 5 });
      expect(answer).toMatchObject({ ok: true, operations: [] });
    }
  });
});

describe('what a key cannot run is not found (AC-7)', () => {
  // The same registry plus decoys the executor hides from everyone: one internal and one
  // system-only copy of every operation, named and described to match any query best.
  const decoys = (words: string): AnyOperation[] =>
    registry.list().flatMap((op) => [
      {
        ...op,
        name: `${op.domain}.decoyInternal`,
        summary: words,
        keywords: [words, words],
        internal: true as const,
      },
      {
        ...op,
        name: `${op.domain}.decoySystem`,
        summary: words,
        keywords: [words, words],
        systemOnly: true as const,
      },
    ]);
  const withDecoys = (words: string) =>
    createExecutor({
      pool: { connect: () => Promise.reject(new Error('no database')) } as unknown as Pool,
      registry: {
        ...registry,
        list: () => [...registry.list(), ...decoys(words)],
        get: (name: string) => registry.get(name),
      },
      handlers: HANDLERS,
      log: pino({ level: 'silent' }),
      allowInternal: false,
      syncedModels: [],
    });
  const scopes = fc.record({
    permissions: fc.oneof(fc.constant(null), fc.subarray([...KEY_PERMISSIONS], { minLength: 0 })),
    teamIds: fc.oneof(fc.constant(null), fc.constant(['t1']), fc.constant([] as string[])),
    allowDestructive: fc.boolean(),
  });
  const queries = fc.oneof(
    fc.constantFrom(...SEARCH_QUERIES.map((q) => q.query)),
    fc.string({ maxLength: 40 }),
  );

  function keyActor(
    role: 'admin' | 'member',
    scope: Omit<ApiKeyScope, 'id' | 'readOnly'>,
    readOnly: boolean,
  ) {
    return userActor({
      userId: 'u1',
      role,
      memberships: [],
      via: { kind: 'mcp', apiKey: { id: 'k1', ...scope, ...(readOnly ? { readOnly: true } : {}) } },
    });
  }

  it('answers the same when operations the executor hides are added to the registry', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'admin' | 'member'>('admin', 'member'),
        scopes,
        fc.boolean(),
        queries,
        fc.integer({ min: 1, max: 10 }),
        (role, scope, readOnly, query, limit) => {
          const actor = keyActor(role, scope, readOnly);
          const plain = searchOperations(executor.operations(actor), { query, limit });
          const decoyed = searchOperations(withDecoys(query).operations(actor), { query, limit });
          expect(decoyed).toEqual(plain);
          expect(JSON.stringify(decoyed)).not.toContain('decoy');
        },
      ),
      propertyParameters({ seed: 61031, numRuns: 150 }, { full: true }),
    );
  });

  it('lists no mutation for a key on the read-only address', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'admin' | 'member'>('admin', 'member'),
        scopes,
        queries,
        (role, scope, query) => {
          const answer = searchOperations(executor.operations(keyActor(role, scope, true)), {
            query,
            limit: 10,
          });
          if (!('operations' in answer)) return;
          expect(answer.operations.every((op) => op.kind === 'query')).toBe(true);
        },
      ),
      propertyParameters({ seed: 61032, numRuns: 300 }, { full: true }),
    );
  });
});
