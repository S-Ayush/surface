// ADR-0050: a field its model omits when null costs nothing on the wire or in storage, and no
// reader ever sees it missing. Clearing it reaches the replica as null, since rows travel whole.
import { propertyParameters } from '@surface/config/properties';
import { encodeRow, Issue, PRODUCTION_MODELS } from '@surface/domain/model';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeRow } from '../src/bootstrap.js';
import { ObjectPool } from '../src/pool.js';
import { decodeRecord, encodeRecord } from '../src/storage/row-storage.js';
import { issueRow } from './support/order-fixtures.js';

const at = fc.option(
  fc.integer({ min: 0, max: 4_000_000_000 }).map((s) => new Date(s * 1000).toISOString()),
  { nil: null },
);
const issue = fc
  .record({ triagedAt: at, snoozedUntil: at, archivedAt: at, dueDate: fc.constant(null) })
  .map((fields) => issueRow(1, 'a1', fields));

/** The wire: encoded, as JSON, decoded by the client. */
const overTheWire = (pool: ObjectPool, row: ReturnType<typeof issueRow>) =>
  decodeRow(pool, 'Issue', JSON.parse(JSON.stringify(encodeRow(Issue, row))));

describe('fields omitted when null (ADR-0050)', () => {
  const pool = new ObjectPool(PRODUCTION_MODELS);

  it('are exactly Issue.triagedAt and Issue.snoozedUntil', () => {
    expect(
      PRODUCTION_MODELS.flatMap((m) => m.omittedWhenNull.map((f) => `${m.name}.${f}`)),
    ).toEqual(['Issue.triagedAt', 'Issue.snoozedUntil']);
  });

  it('any row survives encode and decode, on the wire and in storage', () => {
    fc.assert(
      fc.property(issue, (row) => {
        const sent = encodeRow(Issue, row);
        for (const field of Issue.omittedWhenNull) {
          expect(field in sent).toBe(row[field] !== null);
        }
        // Every other null stays explicit.
        expect(sent).toHaveProperty('dueDate', null);
        expect(overTheWire(pool, row)).toEqual(row);
        const record = { id: row.id, version: 1, archived: false, row };
        const stored = structuredClone(encodeRecord('Issue', record));
        expect(stored.row).toEqual(sent);
        expect(decodeRecord('Issue', stored).row).toEqual(row);
      }),
      propertyParameters({ seed: 50_001, numRuns: 200 }),
    );
  });

  it('setting and then clearing snoozedUntil arrives as null', () => {
    fc.assert(
      fc.property(issue, at, (row, until) => {
        const replica = new ObjectPool(PRODUCTION_MODELS);
        for (const snoozedUntil of [until, null]) {
          replica.loadBase('Issue', [
            { row: overTheWire(replica, { ...row, snoozedUntil }), archived: false },
          ]);
          expect(replica.baseOf('Issue', row.id)?.row['snoozedUntil']).toBe(snoozedUntil);
        }
      }),
      propertyParameters({ seed: 50_002, numRuns: 100 }),
    );
  });
});
