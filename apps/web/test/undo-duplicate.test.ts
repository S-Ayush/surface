// SPEC-022 §3.6 item 4, SPEC-030 §6: undoing "mark as duplicate" leaves a status someone changed
// since.
import { relationCreate, relationDelete, type InverseRead } from '@surface/operations';
import type { MutationOutcome } from '@surface/sync-client';
import { afterEach, describe, expect, it } from 'vitest';
import type { UndoStore } from '../src/features/undo/controller.js';
import { undoController } from '../src/features/undo/runtime.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [A, B, TEAM, TODO, DUP, DONE] = [id(1), id(2), id(3), id(4), id(5), id(6)];

let status = TODO;
const read: InverseRead = {
  get: (model, ref) => {
    if (model === 'Team') return { id: TEAM, defaultStatusId: TODO };
    if (model === 'WorkflowStatus')
      return { id: ref, category: ref === DUP ? 'duplicate' : 'unstarted' };
    if (model !== 'Issue') return undefined;
    if (ref === 'ENG-1' || ref === A) return { id: A, teamId: TEAM, statusId: status };
    return ref === 'ENG-2' || ref === B ? { id: B, teamId: TEAM, statusId: TODO } : undefined;
  },
  find: (model, fields) => {
    if (model === 'IssueRelation')
      return status === DUP ? [{ sourceId: A, targetId: B, type: 'duplicate' }] : [];
    return model === 'WorkflowStatus' && fields['category'] === 'duplicate'
      ? [{ id: DUP, teamId: TEAM, category: 'duplicate', position: 0 }]
      : [];
  },
  neighbour: () => undefined,
};

function store() {
  const sent: string[] = [];
  const fake: UndoStore = {
    readView: () => read,
    dispatch: (op) => {
      sent.push(op.name);
      return Promise.resolve<MutationOutcome>({ status: 'confirmed' });
    },
  };
  return { sent, fake };
}

const mark = () => {
  const recorded = undoController.beginAction(
    relationCreate,
    { issue: 'ENG-1', type: 'duplicate', target: 'ENG-2' },
    read,
  );
  status = DUP;
  recorded?.settle({ status: 'confirmed' });
};

afterEach(() => {
  undoController.stack.clear();
  status = TODO;
});

describe('undoing "mark as duplicate"', () => {
  it('unlinks and puts the status back', () => {
    const { sent, fake } = store();
    mark();
    expect(undoController.undo(fake)).toBe('done');
    expect(sent).toEqual(['relation.delete', 'issue.update']);
  });

  it('unlinks only, when a colleague changed the status since', () => {
    const { sent, fake } = store();
    mark();
    status = DONE;
    expect(undoController.undo(fake)).toBe('done');
    expect(sent).toEqual(['relation.delete']);
    // Redo would set Duplicate over the colleague's status.
    expect(undoController.stack.size).toEqual({ undo: 0, redo: 0 });
  });
});

describe('undoing the removal of a duplicate relation', () => {
  const unlink = () => {
    status = DUP;
    const recorded = undoController.beginAction(
      relationDelete,
      { issue: 'ENG-1', type: 'duplicate', target: 'ENG-2' },
      read,
    );
    status = TODO;
    recorded?.settle({ status: 'confirmed' });
  };

  it('links again while the issue is where the removal left it', () => {
    const { sent, fake } = store();
    unlink();
    expect(undoController.undo(fake)).toBe('done');
    expect(sent).toEqual(['relation.create']);
  });

  it('does not link over a status someone set since', () => {
    const { sent, fake } = store();
    unlink();
    status = DONE;
    expect(undoController.undo(fake)).toBe('changed');
    expect(sent).toEqual([]);
  });
});
