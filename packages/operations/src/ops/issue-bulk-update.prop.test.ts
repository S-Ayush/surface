// PLAN-022 S9b, AC-7: for any replica state and list of patches, `issue.bulkUpdate`'s optimistic
// leaves the store exactly as `issue.update`'s optimistic does when it is applied to each patch in
// order, `position` included (S10).
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { issueUpdate } from './issue.js';
import { issueBulkUpdate } from './issue-bulk.js';

const uuid = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${n.toString(16).padStart(12, '0')}`;
const ISSUES = [1, 2, 3, 4].map((n) => uuid(n));
const MISSING = uuid(0xff);
const USER = uuid(0x31);

interface Rows {
  readonly rows: Map<string, StoreRow>;
  readonly patches: [string, StoreRow][];
}

function world(labelsOf: readonly (readonly string[])[], statusOf: readonly string[]) {
  const rows = new Map<string, StoreRow>();
  const patches: [string, StoreRow][] = [];
  const put = (row: StoreRow & { id: string }) => void rows.set(row.id, row);
  put({ id: 'team', key: 'ENG', estimateScale: 'linear' });
  put({ id: 'st-todo', teamId: 'team', name: 'Todo', category: 'unstarted' });
  put({ id: 'st-doing', teamId: 'team', name: 'Doing', category: 'started' });
  put({ id: 'st-done', teamId: 'team', name: 'Done', category: 'completed' });
  put({ id: USER, name: 'Ada' });
  // A group of two exclusive labels and two plain ones: INV-07 decides some merges.
  put({ id: 'lg', teamId: 'team', name: 'Area', isGroup: true, exclusive: true, parentId: null });
  put({ id: 'la', teamId: 'team', name: 'Front', isGroup: false, parentId: 'lg', exclusive: true });
  put({ id: 'lb', teamId: 'team', name: 'Back', isGroup: false, parentId: 'lg', exclusive: true });
  put({ id: 'lc', teamId: 'team', name: 'Bug', isGroup: false, parentId: null });
  put({ id: 'ld', teamId: null, name: 'Wide', isGroup: false, parentId: null });
  ISSUES.forEach((id, i) => {
    put({
      id,
      teamId: 'team',
      number: i + 1,
      statusId: statusOf[i] ?? 'st-todo',
      priority: 0,
      assigneeId: null,
      labelIds: [...(labelsOf[i] ?? [])],
      estimate: null,
      dueDate: null,
      title: `Issue ${i + 1}`,
      archivedAt: null,
      deletedAt: i === 3 ? '2026-11-01T00:00:00.000Z' : null,
      sortOrder: `a${i + 1}`,
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
  });
  const store: OptimisticStore & Rows = {
    rows,
    patches,
    now: new Date('2026-12-01T10:00:00.000Z'),
    get: (_model, ref) => rows.get(ref),
    find: (model, fields) =>
      [...rows.values()].filter((r) => {
        const isStatus = 'category' in r;
        const isLabel = 'isGroup' in r;
        const isIssue = 'sortOrder' in r;
        const fits =
          model === 'WorkflowStatus'
            ? isStatus
            : model === 'Label'
              ? isLabel
              : model === 'Issue'
                ? isIssue
                : false;
        return fits && Object.entries(fields).every(([k, v]) => r[k] === v);
      }),
    neighbour: () => undefined,
    patch: (_model, ref, changes) => {
      patches.push([ref, changes]);
      const row = rows.get(ref);
      if (row) rows.set(ref, { ...row, ...changes });
    },
    insert: () => undefined,
    archive: () => undefined,
    unarchive: () => undefined,
    remove: () => undefined,
  };
  return store;
}

const issueRef = fc.constantFrom(...ISSUES, MISSING);
const labelRef = fc.constantFrom('Bug', 'Front', 'Back', 'Area/Front', 'Wide', 'la', 'nope', 'lg');
const field = fc.record(
  {
    status: fc.constantFrom('Todo', 'Doing', 'Done', 'st-done', 'Nope'),
    priority: fc.integer({ min: 0, max: 4 }),
    assignee: fc.constantFrom(null, USER),
    estimate: fc.constantFrom(null, 1, 2, 3, 99),
    dueDate: fc.constantFrom(null, '2026-12-05'),
    addLabels: fc.array(labelRef, { maxLength: 3 }),
    removeLabels: fc.array(labelRef, { maxLength: 3 }),
    // PLAN-022 S10: a neighbour that is missing is absent, as for the single form.
    position: fc.oneof(
      fc.record({ after: issueRef }),
      fc.record({ before: issueRef }),
      fc.record({ after: issueRef, before: issueRef }),
    ),
  },
  { requiredKeys: [] },
);

describe('issue.bulkUpdate optimistic equals issue.update applied in order (AC-7, property)', () => {
  it('leaves the same rows and the same patches, in the same order', () => {
    let predicted = 0;
    let moved = 0;
    fc.assert(
      fc.property(
        fc.array(fc.array(fc.constantFrom('la', 'lb', 'lc', 'ld'), { maxLength: 3 }), {
          minLength: 4,
          maxLength: 4,
        }),
        fc.array(fc.constantFrom('st-todo', 'st-doing', 'st-done'), { minLength: 4, maxLength: 4 }),
        fc.array(fc.tuple(issueRef, field), { minLength: 1, maxLength: 6 }),
        (labelsOf, statusOf, patches) => {
          // Each issue is named once, as the schema demands; a patch needs one change.
          const seen = new Set<string>();
          const updates = patches
            .filter(([issue, fields]) => {
              if (seen.has(issue) || Object.keys(fields).length === 0) return false;
              seen.add(issue);
              return true;
            })
            .map(([issue, fields]) => ({ issue, ...fields }));
          fc.pre(updates.length > 0);
          const bulk = world(labelsOf, statusOf);
          const single = world(labelsOf, statusOf);
          issueBulkUpdate.optimistic?.(bulk, issueBulkUpdate.input.parse({ updates }));
          for (const patch of updates) {
            issueUpdate.optimistic?.(single, issueUpdate.input.parse(patch));
          }
          expect(bulk.patches).toEqual(single.patches);
          expect([...bulk.rows.entries()]).toEqual([...single.rows.entries()]);
          if (bulk.patches.length > 0) predicted += 1;
          if (bulk.patches.some(([, changes]) => 'sortOrder' in changes)) moved += 1;
        },
      ),
      propertyParameters({ seed: 20261205, numRuns: 300 }),
    );
    // Not vacuous: a good share of the runs predicted at least one change (the gate runs a share
    // of the 300 cases, `pnpm test:deep` all of them).
    expect(predicted).toBeGreaterThanOrEqual(10);
    // ... and a share moved an issue in the manual order, so `position` is really compared.
    expect(moved).toBeGreaterThanOrEqual(3);
  });
});
