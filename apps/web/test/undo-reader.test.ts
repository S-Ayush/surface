// PLAN-022 S25 (SPEC-022 §4.4, AC-23): the pre-state of a row the replica does not hold comes from
// the list that shows it; with neither, the entry is a barrier. Written, not run.
import type { InverseRead } from '@surface/operations';
import { issueDelete, issueRestore } from '@surface/operations';
import { afterEach, describe, expect, it } from 'vitest';
import { UndoController } from '../src/features/undo/controller.js';
import {
  registerSummaryRows,
  withSummaryRows,
  type SummaryRow,
} from '../src/features/undo/summary-rows.js';

const ID = '01900000-0000-7000-8000-0000000000a1';

const summary = (extra: Partial<SummaryRow> = {}): SummaryRow => ({
  id: ID,
  identifier: 'ENG-7',
  title: 'Fix login',
  status: { id: 's1' },
  priority: 2,
  assignee: null,
  labels: [],
  estimate: null,
  dueDate: null,
  archivedAt: null,
  deletedAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

const empty = {
  get: () => undefined,
  find: () => [],
  neighbour: () => undefined,
} as unknown as InverseRead;

const unregister: (() => void)[] = [];
afterEach(() => {
  for (const off of unregister.splice(0)) off();
});

function controller() {
  return new UndoController({
    operation: () => undefined,
    page: () => '/team/ENG/archive',
    say: () => undefined,
  });
}

describe('the pre-state of rows the store does not hold', () => {
  it('answers an issue from a registered list, by id or identifier', () => {
    unregister.push(registerSummaryRows(() => [summary()]));
    const read = withSummaryRows(empty);
    expect(read.get('Issue', ID)).toMatchObject({
      id: ID,
      number: 7,
      deletedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(read.get('Issue', 'ENG-7')?.['id']).toBe(ID);
  });

  it('prefers the store, and answers nothing for an unknown row', () => {
    const held = { id: ID, title: 'held' };
    const read = withSummaryRows({ ...empty, get: () => held });
    expect(read.get('Issue', ID)).toBe(held);
    expect(withSummaryRows(empty).get('Issue', ID)).toBeUndefined();
  });

  it('records a restore of a deleted issue from the archive list, with its delete as the inverse', () => {
    unregister.push(registerSummaryRows(() => [summary()]));
    const undo = controller();
    undo.beginAction(issueRestore, { issue: ID }, empty);
    expect(undo.nextUndo()?.inverse).toEqual([{ op: 'issue.delete', input: { issue: ID } }]);
  });

  it('makes a barrier when neither the store nor a list has the row', () => {
    const undo = controller();
    undo.beginAction(issueDelete, { issue: ID }, empty);
    expect(undo.nextUndo()?.inverse).toBeNull();
  });

  it('makes a barrier for the restore of an archived issue (E15)', () => {
    unregister.push(
      registerSummaryRows(() => [summary({ deletedAt: null, archivedAt: '2026-12-01T00:00:00Z' })]),
    );
    const undo = controller();
    undo.beginAction(issueRestore, { issue: ID }, empty);
    expect(undo.nextUndo()?.inverse).toBeNull();
  });
});
