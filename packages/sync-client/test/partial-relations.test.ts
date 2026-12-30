// PLAN-030 S5: relations in partial loading (SPEC-030 §5.1). They are held by their groups, not by
// one issue: a partial answer adds and sweeps them, and an unsubscribe removes those no kept group
// holds.
import { describe, expect, it } from 'vitest';
import { planPartialWrite, planTeamRemoval, shapeModels } from '../src/storage/partial-plan.js';
import type { IssueShape, StoredRecord } from '../src/storage/types.js';

const shape: IssueShape = {
  issue: 'Issue',
  children: [],
  content: [],
  relations: ['IssueRelation'],
};

const record = (id: string, groups: string[], version = 1): StoredRecord => ({
  id,
  version,
  archived: false,
  row: { id, groups },
});

const reading = (records: StoredRecord[]) => (model: string) =>
  model === 'IssueRelation' ? records : [];

describe('relations and partial loading', () => {
  it('reads and writes the relation model with the issues', () => {
    expect(shapeModels(shape)).toEqual(['Issue', 'IssueRelation']);
  });

  it('adds the answer’s relations and drops the team’s relations it lacks', () => {
    const puts = planPartialWrite(
      {
        shape,
        teams: ['x'],
        version: 5,
        through: 5,
        rows: [{ model: 'IssueRelation', archived: false, row: { id: 'new', groups: ['team:x'] } }],
      },
      reading([record('gone', ['team:x']), record('elsewhere', ['team:y'])]),
    );
    expect(puts.map((p) => [p.record.id, p.record.row === null])).toEqual([
      ['new', false],
      ['gone', true],
    ]);
  });

  it('removes on unsubscribe only the relations no kept group holds', () => {
    const deletes = planTeamRemoval(
      { shape, teams: ['x'], keep: ['workspace', 'team:y'] },
      reading([
        record('only-x', ['team:x']),
        record('both', ['team:x', 'team:y']),
        record('other', ['team:z']),
      ]),
    );
    expect(deletes).toEqual([{ model: 'IssueRelation', id: 'only-x' }]);
  });
});
