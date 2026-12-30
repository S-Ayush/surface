// PLAN-022 S23 (SPEC-022 §3.6 item 4): labels and the manual order in the changed-since check.
import type { InverseRead, OperationCall } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { expectedAfter, narrowInverse, withPlaces } from '../src/features/undo/changed-since.js';
import { bulkLabelChoice } from '../src/features/issues/bulk-pickers.js';
import type { IssueFacts } from '../src/features/issues/issue-pickers.js';

const id = (n: number) => `01900000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [A, B, C, L1, L0] = [id(1), id(2), id(3), id(11), id(10)];

function readOf(rows: Record<string, Record<string, unknown>>): InverseRead {
  const ordered = () =>
    Object.values(rows).sort((a, b) =>
      String(a['sortOrder']).localeCompare(String(b['sortOrder'])),
    );
  return {
    get: (model: string, ref: string) => (model === 'Issue' ? rows[ref] : undefined),
    find: () => [],
    neighbour: (_model, ref, direction, skip) => {
      const all = ordered();
      const step = direction === 'prev' ? -1 : 1;
      for (
        let at = all.findIndex((r) => r['id'] === ref) + step;
        all[at] !== undefined;
        at += step
      ) {
        if (!skip?.has(String(all[at]?.['id']))) return all[at];
      }
      return undefined;
    },
  };
}

const call = (fields: Record<string, unknown>): OperationCall => ({
  op: 'issue.update',
  input: { issue: A, ...fields },
});

describe('labels changed since', () => {
  const forward = { issue: A, addLabels: [L1] };

  it('takes back an added label that is still there', () => {
    const read = readOf({ [A]: { id: A, labelIds: [L1] } });
    const calls = [call({ removeLabels: [L1], addLabels: [L0] })];
    const expected = expectedAfter('issue.update', forward, read);
    expect(narrowInverse(calls, expected, read).calls).toEqual(calls);
  });

  it('does not put the replaced label back once someone removed the new one', () => {
    const read = readOf({ [A]: { id: A, labelIds: [] } });
    const expected = expectedAfter('issue.update', forward, read);
    const narrowed = narrowInverse([call({ removeLabels: [L1], addLabels: [L0] })], expected, read);
    expect(narrowed).toMatchObject({ calls: [], changed: 1 });
  });
});

describe('the manual order changed since, by places', () => {
  const rows = () => ({
    [B]: { id: B, sortOrder: 'b' },
    [A]: { id: A, sortOrder: 'c' },
    [C]: { id: C, sortOrder: 'd' },
  });
  const forward = { issue: A, position: { after: B } };
  const back = [call({ position: { after: C } })];

  it('undoes a move that stayed between its neighbours, whatever its key became', () => {
    const expected = withPlaces('issue.update', forward, {}, readOf(rows()));
    const now = readOf({ ...rows(), [A]: { id: A, sortOrder: 'cc' } });
    expect(narrowInverse(back, expected, now).calls).toEqual(back);
  });

  it('leaves an issue someone moved past a neighbour', () => {
    const expected = withPlaces('issue.update', forward, {}, readOf(rows()));
    const now = readOf({ ...rows(), [A]: { id: A, sortOrder: 'a' } });
    expect(narrowInverse(back, expected, now)).toMatchObject({ calls: [], changed: 1 });
  });
});

describe('unchecking a mixed label', () => {
  it('removes it from the issues that have it', () => {
    const facts = [
      { id: A, labelIds: [L1] },
      { id: B, labelIds: [] },
    ] as unknown as IssueFacts[];
    expect(bulkLabelChoice(facts, [], [], [L1])).toEqual([{ issue: A, removeLabels: [L1] }]);
  });
});
