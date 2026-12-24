/**
 * PLAN-022 S20 (SPEC-022 §4.3): `view()` of the overlay, behind `SyncStore.readView()`, reads base
 * plus every pending mutation: what `inverse()` needs as the pre-state of the next action.
 * Written, not run.
 */
import { describe, expect, it } from 'vitest';
import { issueId, issueRow, moveIssue, orderScene, removeIssue } from './support/order-fixtures.js';

const id = issueId;
const base = () => [issueRow(1, 'a1'), issueRow(2, 'a2'), issueRow(3, 'a3')];

describe('the overlay view (readView)', () => {
  it('reads base rows when nothing is pending', () => {
    const { engine } = orderScene(base());
    expect(engine.view().get('Issue', id(2))?.['sortOrder']).toBe('a2');
    expect(engine.view().get('Issue', id(99))).toBeUndefined();
  });

  it('shows the effect of the mutations pending before it (base plus pending)', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(mutation(moveIssue, { id: id(1), sortOrder: 'a9' }));
    engine.push(mutation(removeIssue, { id: id(3) }));
    const view = engine.view();
    expect(view.get('Issue', id(1))?.['sortOrder']).toBe('a9');
    expect(view.get('Issue', id(3))).toBeUndefined();
    expect(view.neighbour('Issue', id(2), 'next')?.['id']).toBe(id(1));
  });

  it('is a read: it leaves the overlay and the pending queue as they were', () => {
    const { engine, mutation } = orderScene(base());
    engine.push(mutation(moveIssue, { id: id(1), sortOrder: 'a9' }));
    engine.view();
    engine.view();
    expect(engine.view().get('Issue', id(1))?.['sortOrder']).toBe('a9');
  });

  it('finds rows by field values, ordered by id', () => {
    const { engine } = orderScene(base());
    const rows = engine.view().find('Issue', { teamId: base()[0]?.['teamId'] });
    expect(rows.map((row) => row['id'])).toEqual([id(1), id(2), id(3)]);
  });
});
