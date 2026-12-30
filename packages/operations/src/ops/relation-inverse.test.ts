// SPEC-030 §6 (PLAN-022): each relation operation's inverse is the other one; a duplicate also
// puts the status back.
import { describe, expect, it } from 'vitest';
import type { InverseRead } from '../define.js';
import { issueBulkCreate } from './issue.js';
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

describe('issue.bulkCreate inverse', () => {
  it('deletes the batch by its ids, and has none without them', () => {
    const input = { team: 'ENG', titles: ['a', 'b'] };
    expect(
      issueBulkCreate.inverse?.(issueBulkCreate.input.parse({ ...input, ids: [A, B] }), readOf()),
    ).toEqual([{ op: 'issue.bulkDelete', input: { issues: [A, B] } }]);
    expect(issueBulkCreate.inverse?.(issueBulkCreate.input.parse(input), readOf())).toBeNull();
  });
});
