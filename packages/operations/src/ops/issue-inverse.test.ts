// PLAN-022 S20 (SPEC-022 §4.3, AC-20 fields, E12, E14, E15): the inverses of the undoable issue
// operations, over a fake pre-state. Written, not run.
import { describe, expect, it } from 'vitest';
import type { InverseRead } from '../define.js';
import type { StoreRow } from '../optimistic.js';
import { issueBulkUpdate } from './issue-bulk.js';
import { issueBulkDelete, issueBulkRestore, issueDelete, issueRestore } from './issue-lifecycle.js';
import { issueUpdate } from './issue.js';

const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

function issueRow(n: number, extra: StoreRow = {}): StoreRow {
  return {
    id: id(n),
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
    title: `Issue ${n}`,
    ...extra,
  };
}

/** A pre-state: the team, a status, and the issues given. Rows are found by id or `ENG-n`. */
function readOf(issues: StoreRow[]): InverseRead {
  const rows = new Map<string, StoreRow>();
  rows.set('team', { id: 'team', key: 'ENG', estimateScale: 'off' });
  rows.set('s1', { id: 's1', teamId: 'team', name: 'Todo', category: 'unstarted' });
  rows.set('s2', { id: 's2', teamId: 'team', name: 'Done', category: 'completed' });
  for (const row of issues) {
    const rowId = row['id'];
    if (typeof rowId !== 'string') continue;
    rows.set(rowId, row);
    rows.set(`ENG-${String(row['number'])}`, row);
  }
  return {
    get: (_model, ref) => rows.get(ref),
    find: (_model, fields) =>
      [...new Set(rows.values())].filter((r) =>
        Object.entries(fields).every(([k, v]) => r[k] === v),
      ),
    neighbour: (_model, ref, direction, skip) => {
      const live = issues
        .filter((r) => r['archivedAt'] === null && r['deletedAt'] === null)
        .sort((a, b) => String(a['sortOrder']).localeCompare(String(b['sortOrder'])));
      const at = live.findIndex((r) => r['id'] === rows.get(ref)?.['id']);
      if (at < 0) return undefined;
      const step = direction === 'prev' ? -1 : 1;
      for (let i = at + step; i >= 0 && i < live.length; i += step) {
        const row = live[i];
        const rowId = row?.['id'];
        if (typeof rowId === 'string' && !skip?.has(rowId)) return row;
      }
      return undefined;
    },
  };
}

const update = (input: unknown, read: InverseRead) =>
  issueUpdate.inverse?.(issueUpdate.input.parse(input), read);
const bulk = (input: unknown, read: InverseRead) =>
  issueBulkUpdate.inverse?.(issueBulkUpdate.input.parse(input), read);

describe('issue.update inverse', () => {
  it('sets a changed field back to its pre-value', () => {
    const read = readOf([issueRow(1, { priority: 3, dueDate: '2026-12-01' })]);
    expect(update({ issue: 'ENG-1', priority: 1, dueDate: null }, read)).toEqual([
      { op: 'issue.update', input: { issue: id(1), priority: 3, dueDate: '2026-12-01' } },
    ]);
  });

  it('puts the status back by id and leaves out a field the action did not change', () => {
    const read = readOf([issueRow(1, { priority: 2 })]);
    expect(update({ issue: 'ENG-1', status: 's2', priority: 2 }, read)).toEqual([
      { op: 'issue.update', input: { issue: id(1), status: 's1' } },
    ]);
  });

  it('gives [] for an action that changed nothing (E12, D32)', () => {
    const read = readOf([issueRow(1, { priority: 2 })]);
    expect(update({ issue: 'ENG-1', priority: 2 }, read)).toEqual([]);
  });

  it('gives null when the issue has no pre-state (§4.4)', () => {
    expect(update({ issue: 'ENG-9', priority: 2 }, readOf([]))).toBeNull();
  });

  it('gives null for an issue the prediction refuses (archived), never an empty issue.update', () => {
    const read = readOf([issueRow(1, { archivedAt: '2026-10-01T00:00:00.000Z' })]);
    expect(update({ issue: 'ENG-1', priority: 2 }, read)).toBeNull();
  });
});

describe('issue.bulkUpdate inverse', () => {
  it('gives one patch per changed issue with its own pre-values, leaving a no-op out', () => {
    const read = readOf([issueRow(1, { priority: 1 }), issueRow(2, { priority: 4 })]);
    expect(
      bulk(
        {
          updates: [
            { issue: 'ENG-1', priority: 4 },
            { issue: 'ENG-2', priority: 4 },
          ],
        },
        read,
      ),
    ).toEqual([{ op: 'issue.bulkUpdate', input: { updates: [{ issue: id(1), priority: 1 }] } }]);
  });

  it('gives [] when every issue already had the value', () => {
    const read = readOf([issueRow(1, { priority: 4 }), issueRow(2, { priority: 4 })]);
    expect(
      bulk(
        {
          updates: [
            { issue: 'ENG-1', priority: 4 },
            { issue: 'ENG-2', priority: 4 },
          ],
        },
        read,
      ),
    ).toEqual([]);
  });

  it('gives null when one issue has no pre-state (§4.4, rule 6)', () => {
    const read = readOf([issueRow(1, { priority: 1 })]);
    expect(
      bulk(
        {
          updates: [
            { issue: 'ENG-1', priority: 4 },
            { issue: 'ENG-9', priority: 4 },
          ],
        },
        read,
      ),
    ).toBeNull();
  });

  it('splits the patches into chunks of 250, in order', () => {
    const issues = Array.from({ length: 251 }, (_, i) => issueRow(i + 1, { priority: 1 }));
    // A selection is larger than one call: its chunks are parsed, then inverted whole.
    const updates = issues.map((row) => ({ issue: String(row['id']), priority: 2 }));
    const calls = issueBulkUpdate.inverse?.(
      {
        updates: [updates.slice(0, 250), updates.slice(250)].flatMap(
          (chunk) => issueBulkUpdate.input.parse({ updates: chunk }).updates,
        ),
      },
      readOf(issues),
    );
    expect(calls).toHaveLength(2);
    const sizes = (calls ?? []).map(
      (call) => (call.input as { updates: unknown[] }).updates.length,
    );
    expect(sizes).toEqual([250, 1]);
  });
});

describe('delete and restore inverses', () => {
  const deleted = '2026-10-02T00:00:00.000Z';
  const archived = '2026-10-01T00:00:00.000Z';
  const run = (op: typeof issueDelete | typeof issueRestore, issue: string, read: InverseRead) =>
    op.inverse?.(op.input.parse({ issue }), read);

  it('restores what a delete deleted, and a bulk delete bulk-restores', () => {
    const read = readOf([issueRow(1), issueRow(2)]);
    expect(run(issueDelete, 'ENG-1', read)).toEqual([
      { op: 'issue.restore', input: { issue: id(1) } },
    ]);
    expect(
      issueBulkDelete.inverse?.(issueBulkDelete.input.parse({ issues: ['ENG-1', 'ENG-2'] }), read),
    ).toEqual([{ op: 'issue.bulkRestore', input: { issues: [id(1), id(2)] } }]);
  });

  it('deletes again what a restore restored: a deleted issue has an inverse, an archived one has none (E15)', () => {
    const read = readOf([
      issueRow(1, { deletedAt: deleted }),
      issueRow(2, { archivedAt: archived }),
      issueRow(3, { archivedAt: archived, deletedAt: deleted }),
    ]);
    expect(run(issueRestore, 'ENG-1', read)).toEqual([
      { op: 'issue.delete', input: { issue: id(1) } },
    ]);
    expect(run(issueRestore, 'ENG-2', read)).toBeNull();
    expect(run(issueRestore, 'ENG-3', read)).toEqual([
      { op: 'issue.delete', input: { issue: id(3) } },
    ]);
  });

  it('keeps only the deleted ones of a mixed bulk restore, and gives [] when nothing changed', () => {
    const read = readOf([
      issueRow(1, { deletedAt: deleted }),
      issueRow(2, { archivedAt: archived }),
      issueRow(3),
    ]);
    expect(
      issueBulkRestore.inverse?.(
        issueBulkRestore.input.parse({ issues: ['ENG-1', 'ENG-2', 'ENG-3'] }),
        read,
      ),
    ).toEqual([{ op: 'issue.bulkDelete', input: { issues: [id(1)] } }]);
    expect(
      issueBulkRestore.inverse?.(issueBulkRestore.input.parse({ issues: ['ENG-3'] }), read),
    ).toEqual([]);
  });

  it('gives null for an issue the pre-state does not hold (the real replica holds live issues only)', () => {
    expect(run(issueRestore, 'ENG-7', readOf([]))).toBeNull();
    expect(run(issueDelete, 'ENG-7', readOf([]))).toBeNull();
  });
});

describe('the order part of the inverse (S21, SPEC-020 §4.3 item 11)', () => {
  const four = () => [issueRow(1), issueRow(2), issueRow(3), issueRow(4)];

  it('puts one moved issue back between the issues it was between', () => {
    const read = readOf(four());
    expect(update({ issue: 'ENG-3', position: { before: id(1) } }, read)).toEqual([
      {
        op: 'issue.update',
        input: { issue: id(3), position: { after: id(2), before: id(4) } },
      },
    ]);
  });

  it('keeps the fields of a move that also changed them, with the position', () => {
    const read = readOf(four());
    expect(update({ issue: 'ENG-1', priority: 2, position: { after: id(4) } }, read)).toEqual([
      { op: 'issue.update', input: { issue: id(1), priority: 0, position: { before: id(2) } } },
    ]);
  });

  it('restores a block moved together from its own neighbours, in the old order', () => {
    const read = readOf(four());
    const inverse = bulk(
      {
        updates: [
          { issue: 'ENG-2', position: { after: id(4) } },
          { issue: 'ENG-3', position: { after: id(4) } },
        ],
      },
      read,
    );
    expect(inverse).toEqual([
      {
        op: 'issue.bulkUpdate',
        input: {
          updates: [
            { issue: id(2), position: { after: id(1), before: id(4) } },
            { issue: id(3), position: { after: id(2), before: id(4) } },
          ],
        },
      },
    ]);
  });

  it('gives no position to the only issue in the order', () => {
    expect(update({ issue: 'ENG-1', position: { after: id(9) } }, readOf([issueRow(1)]))).toEqual(
      [],
    );
  });
});
