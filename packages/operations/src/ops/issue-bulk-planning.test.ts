// Bulk planning fields (SPEC-030, SPEC-032 §6, SPEC-033 §6): the schema, the prediction and the
// inverse of `cycle`, `project`, `milestone` and `parent` in `issue.bulkUpdate`.
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { issueBulkUpdate } from './issue-bulk.js';

const CYCLE = '0190f0c0-0000-7000-8000-000000000001';

/** Just enough of a store: rows by model and id (an issue also by identifier). */
function memory(tables: Record<string, StoreRow[]>): OptimisticStore {
  const rows = new Map<string, StoreRow[]>(Object.entries(tables));
  const of = (model: string): StoreRow[] => rows.get(model) ?? [];
  const find = (model: string, where: Record<string, unknown> = {}) =>
    of(model).filter((row) => Object.entries(where).every(([k, v]) => row[k] === v));
  return {
    now: new Date('2026-12-30T00:00:00.000Z'),
    get: (model: string, ref: string) =>
      of(model).find((row) => row['id'] === ref || row['identifier'] === ref),
    find,
    neighbour: () => undefined,
    patch(model: string, id: string, changes: StoreRow) {
      const list = of(model);
      const at = list.findIndex((row) => row['id'] === id);
      list[at] = { ...list[at], ...changes };
    },
    insert: () => undefined,
    remove: () => undefined,
  } as unknown as OptimisticStore;
}

const workspace = (category = 'backlog') =>
  memory({
    Team: [{ id: 't1', key: 'ENG' }],
    WorkflowStatus: [
      { id: 's-back', teamId: 't1', category: 'backlog', position: 'a0' },
      { id: 's-later', teamId: 't1', category: 'unstarted', position: 'a2' },
      { id: 's-todo', teamId: 't1', category: 'unstarted', position: 'a1' },
    ],
    Cycle: [{ id: CYCLE }],
    Project: [{ id: 'p1' }],
    Issue: [
      {
        id: 'i1',
        identifier: 'ENG-1',
        teamId: 't1',
        statusId: category === 'backlog' ? 's-back' : 's-todo',
        labelIds: [],
        cycleId: null,
        projectId: 'p0',
        projectMilestoneId: 'm0',
        parentId: null,
      },
    ],
  });

const input = (patch: Record<string, unknown>) =>
  issueBulkUpdate.input.parse({ updates: [{ issue: 'ENG-1', ...patch }] });

describe('issue.bulkUpdate planning fields', () => {
  it('accepts each field alone, and null to clear it', () => {
    for (const field of ['cycle', 'project', 'milestone', 'parent']) {
      expect(() => input({ [field]: null }), field).not.toThrow();
    }
  });

  it('predicts the fields, clearing the milestone of a changed project', () => {
    const store = workspace();
    issueBulkUpdate.optimistic?.(store, input({ project: 'p1' }));
    expect(store.get('Issue', 'i1')).toMatchObject({ projectId: 'p1', projectMilestoneId: null });
  });

  it('predicts the Backlog rule of a cycle, and undoes cycle and status together', () => {
    const inverse = issueBulkUpdate.inverse?.(input({ cycle: CYCLE }), workspace());
    expect(inverse).toEqual([
      {
        op: 'issue.bulkUpdate',
        input: { updates: [{ issue: 'i1', cycle: null, status: 's-back' }] },
      },
    ]);
    const store = workspace();
    issueBulkUpdate.optimistic?.(store, input({ cycle: CYCLE }));
    expect(store.get('Issue', 'i1')).toMatchObject({ cycleId: CYCLE, statusId: 's-todo' });
  });

  it('leaves the status of a started or unstarted issue alone', () => {
    const inverse = issueBulkUpdate.inverse?.(input({ cycle: CYCLE }), workspace('unstarted'));
    expect(inverse).toEqual([
      { op: 'issue.bulkUpdate', input: { updates: [{ issue: 'i1', cycle: null }] } },
    ]);
  });

  it('undoes a new project and milestone together, back to the old pair', () => {
    const inverse = issueBulkUpdate.inverse?.(input({ project: 'p1' }), workspace());
    expect(inverse).toEqual([
      {
        op: 'issue.bulkUpdate',
        input: { updates: [{ issue: 'i1', project: 'p0', milestone: 'm0' }] },
      },
    ]);
  });
});
