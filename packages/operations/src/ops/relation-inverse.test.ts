// SPEC-030 §6 (PLAN-022): each relation operation's inverse is the other one; a duplicate also
// puts the status back.
import { describe, expect, it } from 'vitest';
import type { InverseRead } from '../define.js';
import { issueBulkCreate } from './issue.js';
import type { OptimisticStore } from '../optimistic.js';
import { relationCreate, relationDelete } from './relation.js';

const id = (n: number) => `01900000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [A, B, TODO] = [id(1), id(2), id(9)];

function readOf(relations: Record<string, unknown>[] = []): InverseRead {
  const issues: Record<string, Record<string, unknown>> = {
    'ENG-1': { id: A, statusId: TODO },
    'ENG-2': { id: B, statusId: TODO },
  };
  return {
    get: (model: string, ref: string) => (model === 'Issue' ? issues[ref] : undefined),
    find: (model: string, fields: Record<string, unknown>) =>
      model === 'IssueRelation'
        ? relations.filter((row) => Object.entries(fields).every(([k, v]) => row[k] === v))
        : [],
    neighbour: () => undefined,
  };
}

const link = (type: 'blocks' | 'blocked_by' | 'duplicate') =>
  relationCreate.input.parse({ issue: 'ENG-1', type, target: 'ENG-2' });

describe('relation inverses', () => {
  it('unlinks what a create linked, and adds no entry when it existed', () => {
    expect(relationCreate.inverse?.(link('blocked_by'), readOf())).toEqual([
      { op: 'relation.delete', input: { issue: 'ENG-1', type: 'blocked_by', target: 'ENG-2' } },
    ]);
    const held = readOf([{ sourceId: B, targetId: A, type: 'blocks' }]);
    expect(relationCreate.inverse?.(link('blocked_by'), held)).toEqual([]);
  });

  it('puts the status back after a duplicate', () => {
    expect(relationCreate.inverse?.(link('duplicate'), readOf())).toEqual([
      { op: 'relation.delete', input: { issue: 'ENG-1', type: 'duplicate', target: B } },
      { op: 'issue.update', input: { issue: A, status: TODO } },
    ]);
  });

  it('links again what a delete unlinked', () => {
    const input = relationDelete.input.parse({ issue: 'ENG-1', type: 'blocks', target: 'ENG-2' });
    const held = readOf([{ sourceId: A, targetId: B, type: 'blocks' }]);
    expect(relationDelete.inverse?.(input, held)).toEqual([
      {
        op: 'relation.create',
        input: { issue: 'ENG-1', type: 'blocks', target: 'ENG-2' },
        freshId: 'id',
      },
    ]);
    expect(relationDelete.inverse?.(input, readOf())).toEqual([]);
  });
});

// SPEC-030 AC-7: the prediction writes what the server's handler does.
describe('removing a duplicate relation', () => {
  const [DUP, STARTED, TEAM] = [id(5), id(6), id(7)];
  const statuses: Record<string, Record<string, unknown>> = {
    [DUP]: { id: DUP, category: 'duplicate' },
    [TODO]: { id: TODO, category: 'unstarted' },
    [STARTED]: { id: STARTED, category: 'started' },
  };
  const unlink = relationDelete.input.parse({ issue: 'ENG-1', type: 'duplicate', target: 'ENG-2' });

  function predict(statusId: string) {
    const rows: Record<string, Record<string, unknown>> = {
      'Issue ENG-1': { id: A, teamId: TEAM, statusId },
      'Issue ENG-2': { id: B, teamId: TEAM, statusId: TODO },
      [`Team ${TEAM}`]: { id: TEAM, defaultStatusId: TODO },
    };
    const patches: unknown[] = [];
    const store = {
      now: new Date('2026-12-30T12:00:00.000Z'),
      get: (model: string, ref: string) =>
        model === 'WorkflowStatus' ? statuses[ref] : rows[`${model} ${ref}`],
      find: () => [{ id: 'r', sourceId: A, targetId: B, type: 'duplicate' }],
      remove: () => undefined,
      patch: (...args: unknown[]) => patches.push(args),
    } as unknown as OptimisticStore;
    relationDelete.optimistic?.(store, unlink);
    return patches;
  }

  it('predicts the team default status while the issue is still in Duplicate', () => {
    expect(predict(DUP)).toEqual([
      [
        'Issue',
        A,
        {
          statusId: TODO,
          startedAt: null,
          completedAt: null,
          canceledAt: null,
          updatedAt: '2026-12-30T12:00:00.000Z',
        },
      ],
    ]);
  });

  it('leaves a status changed since the mark, and its undo puts it back after relinking', () => {
    expect(predict(STARTED)).toEqual([]);
    const read: InverseRead = {
      get: (model, ref) => {
        if (model === 'WorkflowStatus') return statuses[ref];
        if (model !== 'Issue') return undefined;
        return { id: ref === 'ENG-1' ? A : B, statusId: STARTED };
      },
      find: () => [{ sourceId: A, targetId: B, type: 'duplicate' }],
      neighbour: () => undefined,
    };
    expect(relationDelete.inverse?.(unlink, read)).toEqual([
      {
        op: 'relation.create',
        input: { issue: 'ENG-1', type: 'duplicate', target: 'ENG-2' },
        freshId: 'id',
      },
      { op: 'issue.update', input: { issue: A, status: STARTED } },
    ]);
  });
});

describe('issue.bulkCreate inverse', () => {
  it('deletes the batch by its ids, and has none without them', () => {
    const input = { team: 'ENG', titles: ['a', 'b'] };
    expect(
      issueBulkCreate.inverse?.(issueBulkCreate.input.parse({ ...input, ids: [A, B] }), readOf()),
    ).toEqual([{ op: 'issue.bulkDelete', input: { issues: [A, B] } }]);
    expect(issueBulkCreate.inverse?.(issueBulkCreate.input.parse(input), readOf())).toBeNull();
  });
});
