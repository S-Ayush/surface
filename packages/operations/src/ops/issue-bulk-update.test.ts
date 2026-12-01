// PLAN-022 S9b: the schema, the messages and the examples of `issue.bulkUpdate` (SPEC-022 §6.1,
// §6.3), the 20-label limit (the user's decision of 2026-12-01), and that its prediction is
// `issue.update`'s, patch by patch.
import { ISSUE_LABEL_LIMIT } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { issueUpdate } from './issue.js';
import { BULK_UPDATE_MAX, issueBulkUpdate } from './issue-bulk.js';

const parse = (input: unknown) => issueBulkUpdate.input.safeParse(input);
const messages = (input: unknown) => {
  const result = parse(input);
  return result.success
    ? []
    : result.error.issues.map((i) => ({ path: i.path, message: i.message }));
};

const patch = (n: number) => ({ issue: `ENG-${n}`, priority: 2 });
const labels = (n: number) => Array.from({ length: n }, (_, i) => `label-${i}`);

describe('issue.bulkUpdate input', () => {
  it('accepts its own examples and a patch with every field', () => {
    for (const example of issueBulkUpdate.examples) expect(parse(example).success).toBe(true);
    expect(
      parse({
        updates: [
          {
            issue: 'ENG-1',
            status: 'Done',
            priority: 1,
            assignee: null,
            estimate: null,
            dueDate: null,
            addLabels: ['Bug'],
            removeLabels: ['Chore'],
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('asks for 1 to 250 issues, with the same message at both ends', () => {
    expect(messages({ updates: [] })).toEqual([
      { path: ['updates'], message: 'Name 1 to 250 issues.' },
    ]);
    const many = Array.from({ length: BULK_UPDATE_MAX + 1 }, (_, i) => patch(i + 1));
    expect(messages({ updates: many })).toEqual([
      { path: ['updates'], message: 'Name 1 to 250 issues.' },
    ]);
    expect(parse({ updates: many.slice(0, BULK_UPDATE_MAX) }).success).toBe(true);
  });

  it('asks each issue to have at least one change', () => {
    expect(messages({ updates: [{ issue: 'ENG-1' }] })).toEqual([
      { path: ['updates', 0], message: 'Give each issue at least one change.' },
    ]);
    // An empty list is still a change that was given: the handler decides what it does.
    expect(parse({ updates: [{ issue: 'ENG-1', addLabels: [] }] }).success).toBe(true);
  });

  it('names an issue once, comparing trimmed and case-folded text', () => {
    for (const second of ['ENG-1', ' eng-1 ', 'Eng-1']) {
      expect(messages({ updates: [patch(1), { issue: second, priority: 3 }] })).toEqual([
        { path: ['updates', 1, 'issue'], message: 'Each issue can be named once.' },
      ]);
    }
    // The same text is refused whatever the ref is: visible, hidden or unknown look alike.
    expect(messages({ updates: [patch(99), patch(99)] })).toHaveLength(1);
  });

  it('limits addLabels and removeLabels to 20 each, per issue (the user’s decision)', () => {
    expect(ISSUE_LABEL_LIMIT).toBe(20);
    for (const field of ['addLabels', 'removeLabels'] as const) {
      expect(parse({ updates: [{ issue: 'ENG-1', [field]: labels(20) }] }).success).toBe(true);
      expect(messages({ updates: [{ issue: 'ENG-1', [field]: labels(21) }] })).toEqual([
        { path: ['updates', 0, field], message: 'An issue can have up to 20 labels.' },
      ]);
    }
    // Per issue: two patches may each remove 20 different labels, 40 in all.
    expect(
      parse({
        updates: [
          { issue: 'ENG-1', removeLabels: labels(20) },
          { issue: 'ENG-2', removeLabels: labels(20).map((l) => `${l}-b`) },
        ],
      }).success,
    ).toBe(true);
  });

  it('declares the skip channel on updates, and an output with updated and skipped', () => {
    expect(issueBulkUpdate.skips).toEqual({ inputKey: 'updates' });
    expect(issueBulkUpdate.destructive).toBe(false);
    expect(
      issueBulkUpdate.output.safeParse({ updated: [{ id: 'x', identifier: 'ENG-1' }], skipped: [] })
        .success,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The prediction

const I1 = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const I2 = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const NOPE = '0192f0c1-7e5a-7b3c-9d4e-0000000000ff';

function store(): OptimisticStore & { rows: Map<string, StoreRow>; patches: [string, StoreRow][] } {
  const rows = new Map<string, StoreRow>();
  const patches: [string, StoreRow][] = [];
  rows.set('team', { id: 'team', key: 'ENG', estimateScale: 'off' });
  for (const [id, n] of [
    [I1, 1],
    [I2, 2],
  ] as const) {
    rows.set(id, {
      id,
      teamId: 'team',
      number: n,
      statusId: 's1',
      priority: 0,
      assigneeId: null,
      labelIds: [],
      estimate: null,
      dueDate: null,
      archivedAt: null,
      deletedAt: null,
      sortOrder: `a${n}`,
    });
  }
  rows.set('s1', { id: 's1', teamId: 'team', name: 'Todo', category: 'unstarted' });
  const base: OptimisticStore = {
    now: new Date('2026-12-01T10:00:00.000Z'),
    get: (_model, ref) => rows.get(ref),
    find: (model, fields) =>
      [...rows.values()].filter(
        (r) =>
          (model !== 'Issue' || 'sortOrder' in r) &&
          Object.entries(fields).every(([k, v]) => r[k] === v) &&
          (model !== 'WorkflowStatus' || 'category' in r),
      ),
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
  return Object.assign(base, { rows, patches });
}

describe('issue.bulkUpdate optimistic', () => {
  it('patches what issue.update patches, patch by patch, and nothing for an issue it does not hold', () => {
    const bulk = store();
    const single = store();
    const updates = [
      { issue: I1, priority: 3, dueDate: '2026-12-05' },
      { issue: NOPE, priority: 1 },
      { issue: I2, priority: 4 },
    ];
    issueBulkUpdate.optimistic?.(bulk, issueBulkUpdate.input.parse({ updates }));
    for (const one of updates) issueUpdate.optimistic?.(single, issueUpdate.input.parse(one));
    expect(bulk.patches).toEqual(single.patches);
    expect(bulk.patches.map(([id]) => id)).toEqual([I1, I2]);
  });
});
