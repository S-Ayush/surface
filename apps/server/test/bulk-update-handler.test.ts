// PLAN-022 S9b (SPEC-022 §4.2, AC-8, AC-10, E2-E5, E54): the rules of `issue.bulkUpdate` over the
// in-memory workspace, whose access records its calls and whose repo records its writes. Every
// check of every element runs before the first write, a skipped element writes nothing, and an
// element is judged by the same steps `issue.update` runs (`checkUpdate`, `writeUpdate`).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '@surface/domain';
import { SurfaceError } from '../src/executor/errors.js';
import { issueAccess } from '../src/handlers/issues/access.js';
import {
  applyBulkUpdate,
  bulkItems,
  type BulkItem,
  type PendingSkip,
} from '../src/handlers/issues/bulk-update.js';
import {
  createIssue,
  LABEL_GONE,
  STATUS_GONE,
  type IssueRow,
  type IssueWriteContext,
} from '../src/handlers/issues/core.js';
import type { HandlerContext } from '../src/executor/context.js';
import { ADA_ID, memoryIssues, type MemoryIssues } from './support/memory-issues.js';
import { recordingDb } from './support/scripted-db.js';

async function create(m: MemoryIssues, team = m.eng, ref = 'ENG') {
  return createIssue(m.ctx, {
    id: randomUUID(),
    team,
    teamRef: ref,
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
}

/** A workspace with three live ENG issues and one DES issue, and the records cleared. */
async function workspace() {
  const m = memoryIssues();
  const issues = [await create(m), await create(m), await create(m)];
  const other = await create(m, m.des, 'DES');
  for (const list of [m.calls, m.writes, m.events, m.lockModes, m.lockBatches]) list.length = 0;
  m.historyRows.length = 0;
  return { m, issues, other };
}

const item = (index: number, issue: IssueRow, over: Partial<BulkItem['input']> = {}): BulkItem => ({
  index,
  sent: `ENG-${issue.number}`,
  issueId: issue.id,
  teamId: issue.teamId,
  statusId: over.statusId,
  input: {
    issueId: issue.id,
    teamId: issue.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    ...over,
  },
});

const skipOf = (skipped: readonly PendingSkip[], index: number) => {
  const found = skipped.find((s) => s.index === index);
  if (found === undefined) throw new Error(`element ${index} was not skipped`);
  return { code: found.error.code, message: found.error.message, path: found.path };
};

/** The Issue rows written, in order (the history rows are counted through `m.historyRows`). */
const writesOf = (m: MemoryIssues) =>
  m.writes.filter((w) => w.model === undefined).map((w) => `${w.action}:${w.ids.join(',')}`);

/** The context with each issue write also recorded in `m.calls`, so the order of reads shows. */
const recording = (m: MemoryIssues): IssueWriteContext => ({
  ...m.ctx,
  repo: {
    ...m.repo,
    update: (model, id, patch) => {
      m.calls.push('write:update');
      return m.repo.update(model, id, patch);
    },
  },
});

describe('issue.bulkUpdate: the four phases (SPEC-022 §4.2)', () => {
  it('applies each valid patch in input order, with one write, one history entry and one event per changed issue', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues as [IssueRow, IssueRow, IssueRow];
    const done = await applyBulkUpdate(m.ctx, [
      item(0, c, { priority: 1 }),
      item(1, a, { priority: 2 }),
      item(2, b, { priority: 3 }),
    ]);
    expect(done.skipped).toEqual([]);
    expect(done.updated.map((u) => u.identifier)).toEqual(['ENG-3', 'ENG-1', 'ENG-2']);
    expect(writesOf(m)).toEqual([`update:${c.id}`, `update:${a.id}`, `update:${b.id}`]);
    expect(m.events.map((e) => e.type)).toEqual([
      'issue.updated',
      'issue.updated',
      'issue.updated',
    ]);
    expect(m.historyRows).toHaveLength(3);
  });

  it('locks the keys, then the whole chunk in ONE statement in ascending id, and reads no key row after it', async () => {
    const { m, issues } = await workspace();
    const bug = m.addLabel({ name: 'Bug' });
    const [a, b, c] = issues as [IssueRow, IssueRow, IssueRow];
    await applyBulkUpdate(m.ctx, [
      item(0, c, { statusId: m.status(m.eng, 'In Progress').id, addLabelIds: [bug.id] }),
      item(1, a, { statusId: m.status(m.eng, 'Done').id }),
      item(2, b, { priority: 4 }),
    ]);
    expect(m.lockBatches).toHaveLength(1);
    expect([...(m.lockBatches[0] ?? [])].sort()).toEqual([a.id, b.id, c.id].sort());
    const locks = m.calls.filter((call) =>
      /^(readTeam|shareStatus|shareLabels|lockIssues|lockOrder)/.test(call),
    );
    // The team (a plain read), the statuses ascending by id, the labels, then the issues.
    const statusCalls = locks.filter((call) => call.startsWith('shareStatus'));
    expect(statusCalls).toHaveLength(2);
    expect(locks.at(0)).toBe('readTeam');
    expect(locks.at(-1)).toBe('lockIssues:3');
    expect(locks.indexOf('lockIssues:3')).toBeGreaterThan(
      locks.findIndex((c0) => c0.startsWith('shareLabels')),
    );
    expect(m.calls.some((call) => call === 'lockIssue')).toBe(false);
  });

  it('runs every check of every element before the first write, even when a later element is skipped', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues as [IssueRow, IssueRow, IssueRow];
    m.issues.set(c.id, { ...c, archivedAt: new Date('2026-10-01T00:00:00Z') });
    // `a` carries a label, so adding another reads the current label under the issue lock (a
    // plain read, §4.8): the last read of the checks, which must still come before any write.
    const old = m.addLabel({ name: 'Old', exclusive: false });
    const fresh = m.addLabel({ name: 'Fresh', exclusive: false });
    m.issues.set(a.id, { ...a, labelIds: [old.id] });
    const done = await applyBulkUpdate(recording(m), [
      item(0, a, { addLabelIds: [fresh.id] }),
      item(1, b, { priority: 2 }),
      item(2, c, { priority: 3 }),
    ]);
    expect(done.skipped).toHaveLength(1);
    const firstWrite = m.calls.findIndex((call) => call.startsWith('write:'));
    const lastRead = m.calls.findLastIndex((call) => call.startsWith('readLabels'));
    expect(lastRead).toBeGreaterThan(m.calls.indexOf('lockIssues:3'));
    expect(firstWrite).toBeGreaterThan(lastRead);
  });
});

describe('issue.bulkUpdate: a skipped element writes nothing (AC-8, E2, E3)', () => {
  it('skips an archived and a deleted issue with issue.update’s CONFLICT and words', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues as [IssueRow, IssueRow, IssueRow];
    m.issues.set(b.id, { ...b, archivedAt: new Date('2026-10-01T00:00:00Z') });
    m.issues.set(c.id, { ...c, deletedAt: new Date('2026-10-02T00:00:00Z') });
    const done = await applyBulkUpdate(m.ctx, [
      item(0, a, { priority: 1 }),
      item(1, b, { priority: 1 }),
      item(2, c, { priority: 1 }),
    ]);
    expect(done.updated.map((u) => u.id)).toEqual([a.id]);
    expect(skipOf(done.skipped, 1)).toMatchObject({
      code: 'CONFLICT',
      message: 'ENG-2 is archived. Restore it to edit it.',
    });
    expect(skipOf(done.skipped, 2)).toMatchObject({
      code: 'CONFLICT',
      message: 'ENG-3 was deleted. Restore it to edit it.',
    });
    expect(writesOf(m)).toEqual([`update:${a.id}`]);
    expect(m.events).toHaveLength(1);
    expect(m.historyRows).toHaveLength(1);
  });

  it('skips an element whose status is another team’s, with the unknown status’s words and the status path', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    const desStatus = m.status(m.des, 'In Progress');
    const done = await applyBulkUpdate(m.ctx, [
      {
        ...item(0, a, { statusId: desStatus.id, statusRef: 'In Progress' }),
        statusId: desStatus.id,
      },
      item(1, b, { priority: 2 }),
    ]);
    expect(skipOf(done.skipped, 0)).toMatchObject({ code: 'NOT_FOUND', path: ['status'] });
    expect(writesOf(m)).toEqual([`update:${b.id}`]);
  });

  it('skips a label of another team, a label in both lists, an out-of-scale estimate, with issue.update’s path', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues as [IssueRow, IssueRow, IssueRow];
    const foreign = m.addLabel({ name: 'Foreign', teamId: m.des.id });
    const bug = m.addLabel({ name: 'Bug' });
    m.setEstimates(m.eng, { estimateScale: 'linear' });
    const done = await applyBulkUpdate(m.ctx, [
      item(0, a, { addLabelIds: [foreign.id] }),
      item(1, b, { addLabelIds: [bug.id], removeLabelIds: [bug.id] }),
      item(2, c, { estimate: 99 }),
    ]);
    expect(skipOf(done.skipped, 0)).toMatchObject({
      code: 'INVALID_INPUT',
      path: ['addLabels', 0],
    });
    expect(skipOf(done.skipped, 1)).toMatchObject({
      code: 'INVALID_INPUT',
      message: "A label can't be in both addLabels and removeLabels.",
      path: ['addLabels', 0],
    });
    expect(skipOf(done.skipped, 2).code).toBe('INVALID_INPUT');
    expect(m.writes).toEqual([]);
    expect(m.events).toEqual([]);
  });

  it('skips an element whose status or label was deleted after it resolved, with CONFLICT and its path', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    const gone = m.status(m.eng, 'Done');
    m.statuses.delete(gone.id);
    const label = m.addLabel({ name: 'Old' });
    m.labels.delete(label.id);
    const done = await applyBulkUpdate(m.ctx, [
      item(0, a, { statusId: gone.id }),
      item(1, b, { addLabelIds: [label.id] }),
    ]);
    expect(skipOf(done.skipped, 0)).toMatchObject({
      code: 'CONFLICT',
      message: STATUS_GONE,
      path: ['status'],
    });
    expect(skipOf(done.skipped, 1)).toMatchObject({
      code: 'CONFLICT',
      message: LABEL_GONE,
      path: ['addLabels', 0],
    });
    expect(m.writes).toEqual([]);
  });

  it('skips an issue that moved to another team since it resolved, and never uses its old team’s status', async () => {
    const { m, issues } = await workspace();
    const [a] = issues as [IssueRow];
    const old = m.status(m.eng, 'Done');
    const moving = item(0, a, { statusId: old.id });
    m.issues.set(a.id, { ...a, teamId: m.des.id });
    const done = await applyBulkUpdate(m.ctx, [moving]);
    expect(skipOf(done.skipped, 0)).toMatchObject({
      code: 'CONFLICT',
      message: 'This issue moved to another team. Reload and try again.',
    });
    expect(m.writes).toEqual([]);
  });

  it('skips an issue the caller can no longer see after the locks exactly like an unknown one', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    m.hidden.add(a.id);
    const unknown = { ...item(1, b, { priority: 1 }), issueId: randomUUID(), sent: 'ENG-3' };
    const hidden = { ...item(0, a, { priority: 1 }), sent: 'ENG-3' };
    const done = await applyBulkUpdate(m.ctx, [hidden, unknown]);
    // The same words for both, with the ref as the caller sent it.
    expect(skipOf(done.skipped, 0)).toEqual({
      ...skipOf(done.skipped, 1),
      path: ['issue'],
    });
    expect(skipOf(done.skipped, 0).code).toBe('NOT_FOUND');
    expect(m.writes).toEqual([]);
  });
});

describe('issue.bulkUpdate: each issue is named once (§4.2, AC-8)', () => {
  it('fails the whole call when two elements name one visible issue, and writes nothing', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    const twice = { ...item(2, a, { priority: 4 }), sent: a.id };
    const error = await applyBulkUpdate(m.ctx, [
      item(0, a, { priority: 1 }),
      item(1, b, { priority: 2 }),
      twice,
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SurfaceError);
    expect(error instanceof SurfaceError && error.code).toBe('INVALID_INPUT');
    expect(error instanceof SurfaceError && error.message).toBe('Each issue can be named once.');
    expect(m.writes).toEqual([]);
    expect(m.events).toEqual([]);
  });

  it('does not count an issue the caller can not see: it is two NOT_FOUND skips, like two unknown refs', async () => {
    const { m, issues } = await workspace();
    const [a] = issues as [IssueRow];
    m.hidden.add(a.id);
    const done = await applyBulkUpdate(m.ctx, [
      item(0, a, { priority: 1 }),
      { ...item(1, a, { priority: 2 }), sent: a.id },
    ]);
    expect(done.skipped.map((s) => s.error.code)).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    expect(m.writes).toEqual([]);
  });
});

describe('issue.bulkUpdate: a no-op, the label rules, and what fails the call', () => {
  it('lists a patch that changes nothing as updated and writes, logs and emits nothing for it', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    const done = await applyBulkUpdate(m.ctx, [
      item(0, a, { priority: a.priority }),
      item(1, b, { priority: 2 }),
    ]);
    expect(done.updated.map((u) => u.id)).toEqual([a.id, b.id]);
    expect(writesOf(m)).toEqual([`update:${b.id}`]);
    expect(m.events).toHaveLength(1);
  });

  it('can remove more than 20 different labels across the issues, 20 on each (the user’s decision)', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    const make = (prefix: string) =>
      Array.from({ length: 20 }, (_, i) => m.addLabel({ name: `${prefix}${i}`, exclusive: false }));
    const first = make('a');
    const second = make('b');
    m.issues.set(a.id, { ...a, labelIds: first.map((l) => l.id) });
    m.issues.set(b.id, { ...b, labelIds: second.map((l) => l.id) });
    const done = await applyBulkUpdate(m.ctx, [
      item(0, a, { removeLabelIds: first.map((l) => l.id) }),
      item(1, b, { removeLabelIds: second.map((l) => l.id) }),
    ]);
    expect(done.skipped).toEqual([]);
    expect(m.issues.get(a.id)?.labelIds).toEqual([]);
    expect(m.issues.get(b.id)?.labelIds).toEqual([]);
  });

  it('fails the whole call for an error that is not about one element, and for a database error', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow];
    const refuse = (error: Error): IssueWriteContext => ({
      ...m.ctx,
      repo: { ...m.repo, update: () => Promise.reject(error) },
    });
    for (const error of [
      new Error('connection lost'),
      new SurfaceError('RATE_LIMITED', 'Slow down.'),
      new SurfaceError('INTERNAL', 'Something went wrong.'),
    ]) {
      await expect(
        applyBulkUpdate(refuse(error), [item(0, a, { priority: 1 }), item(1, b, { priority: 2 })]),
      ).rejects.toBe(error);
    }
    // A fault in a check is not a skip either.
    const failing: IssueWriteContext = {
      ...m.ctx,
      access: {
        ...m.ctx.access,
        readLabels: () => Promise.reject(new SurfaceError('RATE_LIMITED', 'Slow down.')),
      },
    };
    // `a` already has a label, so adding one reads it under the issue lock.
    const old = m.addLabel({ name: 'Old', exclusive: false });
    const bug = m.addLabel({ name: 'Bug', exclusive: false });
    m.issues.set(a.id, { ...a, labelIds: [old.id] });
    await expect(
      applyBulkUpdate(failing, [item(0, a, { addLabelIds: [bug.id] })]),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});

describe('issue.bulkUpdate: the elements the resolver already refused (bulkItems)', () => {
  const ref = (id: string, extra: Record<string, unknown> = {}) => ({ id, teamId: 't1', ...extra });

  it('turns a failed element into its own skip, with the resolver’s code, message and path', () => {
    const { items, skipped } = bulkItems(
      [
        { issue: 'ENG-1', status: 'Nope' },
        { issue: 'ENG-2', priority: 1 },
      ],
      [
        {
          ok: false,
          error: { code: 'NOT_FOUND', message: 'Status "Nope" not found.', path: ['status'] },
        },
        { ok: true, refs: { issue: ref('i2') } },
      ],
    );
    expect(items.map((i) => i.index)).toEqual([1]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ index: 0, path: ['status'] });
    expect(skipped[0]?.error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Status "Nope" not found.',
    });
  });

  it('maps the references of a resolved element, and null clears the assignee', () => {
    const { items } = bulkItems(
      [
        {
          issue: 'ENG-1',
          assignee: null,
          addLabels: ['a', 'b'],
          removeLabels: ['c'],
          status: 'Done',
        },
        { issue: 'ENG-2', assignee: 'ada' },
      ],
      [
        {
          ok: true,
          refs: {
            issue: ref('i1'),
            status: ref('s1'),
            addLabels: [ref('la'), ref('lb')],
            removeLabels: [ref('lc')],
          },
        },
        { ok: true, refs: { issue: ref('i2'), assignee: ref('u1') } },
      ],
    );
    expect(items[0]?.input).toMatchObject({
      statusId: 's1',
      assigneeId: null,
      addLabelIds: ['la', 'lb'],
      removeLabelIds: ['lc'],
    });
    expect(items[1]?.input).toMatchObject({
      assigneeId: 'u1',
      addLabelIds: [],
      removeLabelIds: [],
    });
  });

  it('fails the call, never skips, for a code that is not an element’s own fault or a missing result', () => {
    expect(() =>
      bulkItems(
        [{ issue: 'ENG-1', priority: 1 }],
        [{ ok: false, error: { code: 'INTERNAL', message: 'x', path: [] } }],
      ),
    ).toThrow(/can not be a skip/);
    expect(() => bulkItems([{ issue: 'ENG-1', priority: 1 }], [])).toThrow(/no result/);
  });
});

describe('issue.bulkUpdate: its SQL (the real access over a recording connection)', () => {
  const actor: Actor = {
    kind: 'user',
    userId: ADA_ID,
    role: 'member',
    groups: ['workspace', `user:${ADA_ID}`],
    publicTeams: [],
    memberOf: [],
  };

  it('locks the chunk in one statement, ascending, FOR UPDATE, with the visibility filter', async () => {
    const { db, statements } = recordingDb();
    const access = issueAccess({ tx: db, actor } as unknown as HandlerContext);
    await access.lockIssues([
      '0192f0c1-0000-7000-8000-000000000002',
      '0192f0c1-0000-7000-8000-000000000001',
    ]);
    expect(statements).toHaveLength(1);
    const text = statements[0]?.text ?? '';
    expect(text).toMatch(
      /^select .* from "issues" where .* order by "issues"."id" asc for update$/,
    );
    expect(text).toContain('sync_groups');
  });

  // Found on real Postgres by M6's leak tests: an unwrapped array became `ANY(($1)::uuid[])`
  // (SQLSTATE 22P02). The ids must travel as one array parameter, for one id and for several.
  it.each([
    ['one id', ['0192f0c1-0000-7000-8000-000000000001']],
    ['two ids', ['0192f0c1-0000-7000-8000-000000000001', '0192f0c1-0000-7000-8000-000000000002']],
    ['no id', []],
  ])('checks visibility with the ids as one array parameter (%s)', async (_name, ids) => {
    const { db, statements } = recordingDb();
    const access = issueAccess({ tx: db, actor } as unknown as HandlerContext);
    await access.visibleIds(ids);
    expect(statements).toHaveLength(1);
    const { text, params } = statements[0] ?? { text: '', params: [] };
    expect(text).toContain('= ANY($1::uuid[])');
    expect(params[0]).toEqual(ids);
  });
});

describe('issue.bulkUpdate hooks (planning fields)', () => {
  it('skips an element its plan refuses, before the keys are laid out, and writes the others', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues as [IssueRow, IssueRow, IssueRow];
    const after: number[] = [];
    const done = await applyBulkUpdate(
      m.ctx,
      [item(0, a, { priority: 1 }), item(1, b, { priority: 2 })],
      [],
      {
        lock: () => Promise.resolve([]),
        load: () => Promise.resolve(),
        plan: (element) => {
          if (element.index === 0) {
            throw new SurfaceError('INVALID_INPUT', 'That would make a loop.');
          }
          return element;
        },
        accept: () => undefined,
        finish: () => Promise.resolve(),
        written: (element) => {
          after.push(element.index);
          return Promise.resolve();
        },
      },
    );
    expect(skipOf(done.skipped, 0).message).toBe('That would make a loop.');
    expect(done.updated.map((u) => u.identifier)).toEqual(['ENG-2']);
    expect(writesOf(m)).toEqual([`update:${b.id}`]);
    expect(after).toEqual([1]);
  });
});
