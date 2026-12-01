/**
 * PLAN-020 S10 (AC-12 and AC-13, client half): `store.neighbour(model, id, 'prev' | 'next', skip)`
 * inside `optimistic()` answers the nearest live Issue by `(sortOrder, id)`, as base plus the
 * mutations so far show it: after inserts, patches, archives and removals in base and in the
 * overlay, with skips, and the same on every rebuild.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  answers,
  archiveIssue,
  insertIssue,
  issueId,
  issueRow,
  moveIssue,
  orderScene,
  readNeighbour,
  removeIssue,
} from './support/order-fixtures.js';

const id = issueId;

beforeEach(() => {
  answers.length = 0;
});

const base = () => [issueRow(1, 'a1'), issueRow(2, 'a2'), issueRow(3, 'a3'), issueRow(4, 'a4')];

describe('store.neighbour', () => {
  it('finds the row before and after, and nothing past either end', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'prev', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'next', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(1), direction: 'prev', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(4), direction: 'next', skip: [] }));
    expect(answers).toEqual([id(1), id(3), null, null]);
  });

  it('breaks a tie of keys by id', () => {
    const { engine, mutation } = orderScene([
      issueRow(3, 'a1'),
      issueRow(1, 'a1'),
      issueRow(2, 'a1'),
    ]);
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'prev', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'next', skip: [] }));
    expect(answers).toEqual([id(1), id(3)]);
  });

  it('skips the ids it is given, walking past several', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(mutation(readNeighbour, { id: id(4), direction: 'prev', skip: [id(3), id(2)] }));
    engine.push(mutation(readNeighbour, { id: id(1), direction: 'next', skip: [id(2)] }));
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'next', skip: [id(3), id(4)] }));
    expect(answers).toEqual([id(1), id(3), null]);
  });

  it('knows nothing of a row the store lacks', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(mutation(readNeighbour, { id: id(99), direction: 'next', skip: [] }));
    expect(answers).toEqual([null]);
  });

  it('leaves archived rows out of the order, in base and after an overlay archive', () => {
    const { engine, mutation } = orderScene([
      ...base().slice(0, 2),
      issueRow(3, 'a3', { archivedAt: '2026-11-15T10:00:00.000Z' }),
      issueRow(4, 'a4'),
    ]);
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'next', skip: [] }));
    engine.push(mutation(archiveIssue, { id: id(4) }));
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'next', skip: [] }));
    expect(answers).toEqual([id(4), null]);
  });

  it('sees an overlay patch of the key, for the patched row and for its old slot', () => {
    const { engine, mutation } = orderScene(base());
    // Issue 1 moves to the end: 2 is now first, and 1 comes after 4.
    engine.push(mutation(moveIssue, { id: id(1), sortOrder: 'a5' }));
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'prev', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(4), direction: 'next', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(1), direction: 'prev', skip: [] }));
    expect(answers).toEqual([null, id(1), id(4)]);
  });

  it('sees a patch made by the same mutation', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(
      mutation(moveIssue, {
        id: id(1),
        sortOrder: 'a25',
        read: { id: id(2), direction: 'next', skip: [] },
      }),
    );
    expect(answers).toEqual([id(1)]);
  });

  it('sees overlay inserts and removals', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(mutation(insertIssue, { n: 10, sortOrder: 'a15' }));
    engine.push(mutation(removeIssue, { id: id(3) }));
    engine.push(mutation(readNeighbour, { id: id(1), direction: 'next', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(2), direction: 'next', skip: [] }));
    engine.push(mutation(readNeighbour, { id: id(10), direction: 'prev', skip: [] }));
    expect(answers).toEqual([id(10), id(4), id(1)]);
  });

  it('follows base changes: a delta moves a row, and an overlay anchored on it rebuilds', () => {
    const { pool, engine, mutation } = orderScene(base());
    const read = mutation(readNeighbour, { id: id(2), direction: 'next', skip: [] });
    engine.push(read);
    expect(answers).toEqual([id(3)]);
    // The server moves issue 3 to the end, and the overlay is rebuilt from the changed base.
    pool.applyBase([{ kind: 'upsert', model: 'Issue', row: issueRow(3, 'a9') }]);
    expect(engine.dependsOn('Issue', id(3))).toBe(true);
    engine.rebuild([read]);
    expect(answers).toEqual([id(3), id(4)]);
    // An archive in base removes it from the order; a delete does too.
    pool.applyBase([
      {
        kind: 'archive',
        model: 'Issue',
        row: issueRow(4, 'a4', { archivedAt: '2026-11-16T09:00:00.000Z' }),
      },
    ]);
    engine.rebuild([read]);
    pool.applyBase([{ kind: 'delete', model: 'Issue', id: id(3) }]);
    engine.rebuild([read]);
    expect(answers.slice(2)).toEqual([id(3), null]);
  });

  it('gives the same answers on every rebuild of the same mutations', () => {
    const { engine, mutation } = orderScene(base());
    const list = [
      mutation(moveIssue, { id: id(1), sortOrder: 'a35' }),
      mutation(readNeighbour, { id: id(3), direction: 'next', skip: [] }),
      mutation(insertIssue, { n: 7, sortOrder: 'a2' }),
      mutation(readNeighbour, { id: id(1), direction: 'prev', skip: [id(7)] }),
    ];
    for (const m of list) engine.push(m);
    const first = [...answers];
    for (let i = 0; i < 3; i++) {
      answers.length = 0;
      engine.rebuild(list);
      expect(answers).toEqual(first);
    }
  });
});
