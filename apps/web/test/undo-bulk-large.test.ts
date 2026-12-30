// SPEC-022 §4.3, E24: one change to more than 250 issues is one undo entry, sent in chunks; a
// part the server refused is left out of it.
import type { InverseRead } from '@surface/operations';
import type { MutationOutcome } from '@surface/sync-client';
import { afterEach, describe, expect, it } from 'vitest';
import { recordBulkUpdate } from '../src/features/issues/bulk-dispatch.js';
import type { UndoStore } from '../src/features/undo/controller.js';
import { undoController } from '../src/features/undo/runtime.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const TEAM = id(9001);

const rows = new Map<string, Record<string, unknown>>(
  Array.from({ length: 300 }, (_, i) => [
    id(i + 1),
    {
      id: id(i + 1),
      teamId: TEAM,
      number: i + 1,
      statusId: id(9002),
      priority: 1,
      labelIds: [],
      sortOrder: `a${String(i).padStart(4, '0')}`,
      archivedAt: null,
      deletedAt: null,
    },
  ]),
);
let priority = 1;
const read: InverseRead = {
  get: (model, ref) => {
    if (model === 'Team') return { id: TEAM, key: 'ENG', estimateScale: 'off' };
    const row = model === 'Issue' ? rows.get(ref) : undefined;
    return row === undefined ? undefined : { ...row, priority };
  },
  find: () => [],
  neighbour: () => undefined,
};

function store() {
  const sent: { op: string; input: unknown }[] = [];
  const fake: UndoStore = {
    readView: () => read,
    dispatch: (op, input) => {
      sent.push({ op: op.name, input });
      return Promise.resolve<MutationOutcome>({ status: 'confirmed' });
    },
  };
  return { sent, fake };
}

const patches = Array.from({ length: 300 }, (_, i) => ({ issue: id(i + 1), priority: 2 }));
const updatesOf = (input: unknown) => (input as { updates: { issue: string }[] }).updates;

afterEach(() => {
  undoController.stack.clear();
  priority = 1;
});

describe('undoing a change to 300 issues', () => {
  it('is one entry, undone and redone in chunks of 250', () => {
    const { sent, fake } = store();
    const recorded = recordBulkUpdate(fake, patches);
    priority = 2;
    recorded?.settle({ status: 'confirmed' });
    expect(undoController.stack.size).toEqual({ undo: 1, redo: 0 });

    expect(undoController.undo(fake)).toBe('done');
    expect(sent.map((call) => updatesOf(call.input).length)).toEqual([250, 50]);

    priority = 1;
    sent.length = 0;
    expect(undoController.redo(fake)).toBe('done');
    expect(sent.map((call) => updatesOf(call.input).length)).toEqual([250, 50]);
    expect(undoController.stack.size).toEqual({ undo: 1, redo: 0 });
  });

  it('leaves the parts the server did not accept out of the entry', () => {
    const { sent, fake } = store();
    const recorded = recordBulkUpdate(fake, patches);
    priority = 2;
    recorded?.narrow(patches.slice(0, 250).map((patch) => patch.issue));
    recorded?.settle({ status: 'confirmed' });
    undoController.undo(fake);
    expect(sent.map((call) => updatesOf(call.input).length)).toEqual([250]);
  });

  it('does not count a withdrawn change as made', () => {
    const { fake } = store();
    const recorded = recordBulkUpdate(fake, patches.slice(0, 2));
    recorded?.settle({ status: 'withdrawn', error: { code: 'WITHDRAWN', message: 'x' } });
    expect(undoController.stack.size).toEqual({ undo: 0, redo: 0 });
  });
});
