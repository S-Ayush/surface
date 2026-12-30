// PLAN-022 S20 (SPEC-003 §11 rule 9, SPEC-022 AC-38 lint part): exactly the listed mutations declare
// `inverse`, and no other does. Written, not run.
import { describe, expect, it } from 'vitest';
import { ALL_OPERATIONS } from './index.js';
import { lintOperations, UNDOABLE_OPERATIONS } from '../lint.js';

describe('inverse and UNDOABLE_OPERATIONS', () => {
  it('lists exactly the operations of SPEC-022 §4.3', () => {
    expect([...UNDOABLE_OPERATIONS].sort()).toEqual([
      'attachment.delete',
      'document.delete',
      'document.restore',
      'document.update',
      'issue.bulkCreate',
      'issue.bulkDelete',
      'issue.bulkRestore',
      'issue.bulkUpdate',
      'issue.delete',
      'issue.restore',
      'issue.update',
      'relation.create',
      'relation.delete',
      'resourceLink.delete',
      'resourceLink.update',
      // SPEC-040 §6 (PLAN-040 S2).
      'subscription.set',
      'template.delete',
      'template.update',
      // SPEC-042 §6 (PLAN-042 S3).
      'triage.accept',
      'triage.decline',
    ]);
  });

  it('is declared by those mutations and by no other operation', () => {
    const declaring = ALL_OPERATIONS.filter((op) => op.inverse !== undefined).map((op) => op.name);
    expect([...declaring].sort()).toEqual([...UNDOABLE_OPERATIONS].sort());
  });

  it('reports a listed operation without inverse and an inverse on an unlisted one (rule 9)', () => {
    const [update] = ALL_OPERATIONS.filter((op) => op.name === 'issue.update');
    const [team] = ALL_OPERATIONS.filter((op) => op.name === 'team.update');
    if (update === undefined || team === undefined) throw new Error('missing operations');
    const without = { ...update, inverse: undefined };
    const extra = { ...team, inverse: () => [] };
    const problems = lintOperations([without, extra]).filter((p) => p.rule === 9);
    expect(problems.map((p) => p.operation).sort()).toEqual(['issue.update', 'team.update']);
  });
});
