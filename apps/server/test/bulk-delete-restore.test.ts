// PLAN-022 S11 (SPEC-022 §4.2, AC-8, AC-10, AC-11 unit halves, E2; SPEC-015 §4.2): the rules of
// `issue.bulkDelete` and `issue.bulkRestore` over the in-memory workspace, whose repo records its
// writes. Every check of every element runs before the first write, a skipped element writes
// nothing, each issue gets its own purge date, and the single forms' words are used.
import { randomUUID } from 'node:crypto';
import { purgeAfter } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  applyBulkDelete,
  applyBulkRestore,
  lifecycleItems,
  type LifecycleItem,
} from '../src/handlers/issues/bulk-lifecycle.js';
import { createIssue, type IssueRow } from '../src/handlers/issues/core.js';
import { ADA_ID, memoryIssues, NOW, type MemoryIssues } from './support/memory-issues.js';

const EARLIER = new Date('2026-10-01T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;

async function create(m: MemoryIssues): Promise<IssueRow> {
  return createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
}

/** Four live ENG issues, ENG-1 to ENG-4, and the records cleared. */
async function workspace() {
  const m = memoryIssues();
  const issues = [await create(m), await create(m), await create(m), await create(m)] as [
    IssueRow,
    IssueRow,
    IssueRow,
    IssueRow,
  ];
  for (const list of [m.calls, m.writes, m.events, m.lockModes, m.lockBatches, m.history]) {
    list.length = 0;
  }
  return { m, issues };
}

const item = (index: number, issue: IssueRow, sent = `ENG-${issue.number}`): LifecycleItem => ({
  index,
  sent,
  issueId: issue.id,
});

const set = (m: MemoryIssues, issue: IssueRow, fields: Partial<IssueRow>) =>
  m.issues.set(issue.id, { ...issue, ...fields });

const issueWrites = (m: MemoryIssues) =>
  m.writes.filter((w) => w.model === undefined).map((w) => `${w.action}:${w.ids.join(',')}`);

const skipOf = (skipped: readonly { index: number; error: SurfaceError }[], index: number) => {
  const found = skipped.find((s) => s.index === index);
  if (found === undefined) throw new Error(`element ${index} was not skipped`);
  return { code: found.error.code, message: found.error.message };
};

describe('issue.bulkDelete (§4.2, SPEC-015 §4.2)', () => {
  it('deletes each live issue in input order, one U, one deleted entry and one event each', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues;
    const done = await applyBulkDelete(m.lifecycle(), [item(0, c), item(1, a), item(2, b)]);
    expect(done.skipped).toEqual([]);
    expect(done.deleted.map((d) => d.identifier)).toEqual(['ENG-3', 'ENG-1', 'ENG-2']);
    expect(issueWrites(m)).toEqual([`update:${c.id}`, `update:${a.id}`, `update:${b.id}`]);
    expect(m.history.map((h) => h.kind)).toEqual(['deleted', 'deleted', 'deleted']);
    expect(m.events.map((e) => e.type)).toEqual([
      'issue.deleted',
      'issue.deleted',
      'issue.deleted',
    ]);
  });

  it('locks the chunk once, in one statement, and reads nothing but the keys after it', async () => {
    const { m, issues } = await workspace();
    await applyBulkDelete(
      m.lifecycle(),
      issues.map((issue, i) => item(i, issue)),
    );
    expect(m.lockBatches).toHaveLength(1);
    expect([...(m.lockBatches[0] ?? [])].sort()).toEqual(issues.map((i) => i.id).sort());
    // `lockIssue` (one issue) is never used, and the only read after the lock is the team keys.
    expect(m.calls.filter((c) => c === 'lockIssue')).toEqual([]);
    expect(m.calls.filter((c) => c.startsWith('lockIssues:'))).toEqual(['lockIssues:4']);
  });

  it('gives each issue its own purge date, from its own deletedAt', async () => {
    const { m, issues } = await workspace();
    const [fresh, old] = issues;
    const deletedAt = new Date(NOW.getTime() - 100 * HOUR);
    set(m, old, { deletedAt, deletedById: ADA_ID });
    const done = await applyBulkDelete(m.lifecycle(), [item(0, fresh), item(1, old)]);
    expect(done.deleted.map((d) => d.purgeAfter)).toEqual([
      purgeAfter(NOW).toISOString(),
      purgeAfter(deletedAt).toISOString(),
    ]);
  });

  it('answers an already deleted issue as a no-op: listed, with nothing written, logged or emitted', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    set(m, b, { deletedAt: EARLIER, deletedById: ADA_ID });
    const done = await applyBulkDelete(m.lifecycle(), [item(0, a), item(1, b)]);
    expect(done.deleted.map((d) => d.id)).toEqual([a.id, b.id]);
    expect(issueWrites(m)).toEqual([`update:${a.id}`]);
    expect(m.history).toHaveLength(1);
    expect(m.events).toHaveLength(1);
  });

  it('deletes an archived issue, keeping archivedAt, and an archived-and-deleted one is a no-op', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    set(m, a, { archivedAt: EARLIER });
    set(m, b, { archivedAt: EARLIER, deletedAt: EARLIER, deletedById: ADA_ID });
    await applyBulkDelete(m.lifecycle(), [item(0, a), item(1, b)]);
    expect(m.issues.get(a.id)).toMatchObject({ archivedAt: EARLIER, deletedAt: NOW });
    expect(issueWrites(m)).toEqual([`update:${a.id}`]);
  });

  it('skips an unknown and a hidden issue exactly alike, and deletes the rest', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues;
    m.hidden.add(b.id);
    const unknown = { index: 2, sent: 'ENG-99', issueId: randomUUID() };
    const done = await applyBulkDelete(m.lifecycle(), [
      item(0, a),
      { ...item(1, b), sent: 'ENG-99' },
      unknown,
      item(3, c),
    ]);
    expect(done.deleted.map((d) => d.id)).toEqual([a.id, c.id]);
    expect(skipOf(done.skipped, 1)).toEqual(skipOf(done.skipped, 2));
    expect(skipOf(done.skipped, 1).code).toBe('NOT_FOUND');
    expect(issueWrites(m)).toEqual([`update:${a.id}`, `update:${c.id}`]);
  });

  it('fails the whole call, writing nothing, when two elements name one visible issue', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    const error = await applyBulkDelete(m.lifecycle(), [
      item(0, a),
      item(1, b),
      { ...item(2, a), sent: a.id },
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SurfaceError);
    expect(error instanceof SurfaceError && error.code).toBe('INVALID_INPUT');
    expect(error instanceof SurfaceError && error.message).toBe('Each issue can be named once.');
    expect(m.writes).toEqual([]);
    expect(m.events).toEqual([]);
  });

  it('does not count an invisible issue named twice: two NOT_FOUND skips', async () => {
    const { m, issues } = await workspace();
    const [a] = issues;
    m.hidden.add(a.id);
    const done = await applyBulkDelete(m.lifecycle(), [item(0, a), { ...item(1, a), sent: a.id }]);
    expect(done.skipped.map((s) => s.error.code)).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    expect(m.writes).toEqual([]);
  });

  it('fails the whole call for a database error, leaving every later element unwritten', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    const boom = new Error('connection lost');
    const ctx = {
      ...m.lifecycle(),
      repo: { ...m.repo, update: () => Promise.reject(boom) },
    };
    await expect(applyBulkDelete(ctx, [item(0, a), item(1, b)])).rejects.toBe(boom);
    expect(m.events).toEqual([]);
  });
});

describe('issue.bulkRestore (§4.2, SPEC-015 §4.2)', () => {
  it('restores archived, deleted and archived-and-deleted issues, each as the single form does', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues;
    const recent = new Date(NOW.getTime() - 24 * HOUR);
    set(m, a, { archivedAt: EARLIER });
    set(m, b, { deletedAt: recent, deletedById: ADA_ID });
    set(m, c, { archivedAt: EARLIER, deletedAt: recent, deletedById: ADA_ID });
    const done = await applyBulkRestore(m.lifecycle(), [item(0, a), item(1, b), item(2, c)]);
    expect(done.skipped).toEqual([]);
    expect(done.restored.map((r) => r.identifier)).toEqual(['ENG-1', 'ENG-2', 'ENG-3']);
    // a: V; b: U; c: V then U.
    expect(m.writes.map((w) => w.action)).toEqual(['unarchive', 'update', 'unarchive', 'update']);
    expect(m.history.map((h) => h.kind)).toEqual(['restored', 'restored', 'restored']);
    for (const issue of [a, b, c]) {
      expect(m.issues.get(issue.id)).toMatchObject({ archivedAt: null, deletedAt: null });
    }
  });

  it('logs each restored issue’s attachments again after its own V or U', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    set(m, a, { archivedAt: EARLIER });
    set(m, b, { archivedAt: EARLIER });
    m.attachments.set(a.id, ['0190f0c0-0000-7000-8000-000000000001']);
    await applyBulkRestore(m.lifecycle(), [item(0, a), item(1, b)]);
    expect(m.writes.map((w) => w.action)).toEqual(['unarchive', 'updateWhere', 'unarchive']);
  });

  it('skips a deleted issue at purgeAfter with the single form’s words, and restores the others', async () => {
    const { m, issues } = await workspace();
    const [a, b, c] = issues;
    const deletedAt = new Date(NOW.getTime() - 720 * HOUR);
    set(m, a, { deletedAt, deletedById: ADA_ID });
    set(m, b, { archivedAt: EARLIER });
    const done = await applyBulkRestore(m.lifecycle(), [item(0, a), item(1, b), item(2, c)]);
    expect(skipOf(done.skipped, 0)).toEqual({
      code: 'CONFLICT',
      message: "ENG-1 was deleted more than 30 days ago and can't be restored.",
    });
    // A live issue is a no-op: listed, nothing written.
    expect(done.restored.map((r) => r.id)).toEqual([b.id, c.id]);
    expect(issueWrites(m)).toEqual([`unarchive:${b.id}`]);
    expect(m.events).toHaveLength(1);
  });

  it('restores 1 ms before purgeAfter and refuses at it', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    const deletedAt = new Date('2026-10-14T09:30:00.000Z');
    set(m, a, { deletedAt, deletedById: ADA_ID });
    set(m, b, { deletedAt, deletedById: ADA_ID });
    const edge = purgeAfter(deletedAt).getTime();
    const before = await applyBulkRestore(m.lifecycle({ now: new Date(edge - 1) }), [item(0, a)]);
    expect(before.skipped).toEqual([]);
    const at = await applyBulkRestore(m.lifecycle({ now: new Date(edge) }), [item(0, b)]);
    expect(skipOf(at.skipped, 0).code).toBe('CONFLICT');
  });

  it('runs every check before the first write, so a refusal later in the chunk still writes nothing for it', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    set(m, a, { archivedAt: EARLIER });
    set(m, b, { deletedAt: new Date(NOW.getTime() - 800 * HOUR), deletedById: ADA_ID });
    const log: string[] = [];
    const base = m.lifecycle();
    const ctx = {
      ...base,
      repo: new Proxy(base.repo, {
        get(target, prop, receiver) {
          const value: unknown = Reflect.get(target, prop, receiver);
          if (typeof value !== 'function' || typeof prop !== 'string') return value;
          return (...args: unknown[]): unknown => {
            log.push(`repo.${prop}`);
            const result: unknown = Reflect.apply(value, target, args);
            return result;
          };
        },
      }),
      access: {
        ...base.access,
        identifiersOf: (rows: Parameters<typeof base.access.identifiersOf>[0]) => {
          log.push('identifiersOf');
          return base.access.identifiersOf(rows);
        },
      },
    };
    await applyBulkRestore(ctx, [item(0, a), item(1, b)]);
    // The identifiers for the refusal are read before the first write.
    expect(log.indexOf('identifiersOf')).toBeLessThan(log.indexOf('repo.unarchive'));
  });

  it('skips an unknown and a hidden issue alike, and fails the call for one issue named twice', async () => {
    const { m, issues } = await workspace();
    const [a, b] = issues;
    set(m, a, { archivedAt: EARLIER });
    m.hidden.add(b.id);
    const done = await applyBulkRestore(m.lifecycle(), [
      item(0, a),
      { ...item(1, b), sent: 'ENG-9' },
      { index: 2, sent: 'ENG-9', issueId: randomUUID() },
    ]);
    expect(skipOf(done.skipped, 1)).toEqual(skipOf(done.skipped, 2));
    const twice = await applyBulkRestore(m.lifecycle(), [
      item(0, a),
      { ...item(1, a), sent: a.id },
    ]).catch((e: unknown) => e);
    expect(twice instanceof SurfaceError && twice.code).toBe('INVALID_INPUT');
  });
});

describe('lifecycleItems (the elements the resolver already refused)', () => {
  const ref = (id: string) => ({ id, teamId: 't1' });

  it('keeps the resolved issues and turns a refused one into its own skip, with its path', () => {
    const { items, skipped } = lifecycleItems(
      ['ENG-1', 'ENG-99'],
      [
        { ok: true, refs: { '': ref('i1') } },
        { ok: false, error: { code: 'NOT_FOUND', message: 'Issue "ENG-99" not found.', path: [] } },
      ],
    );
    expect(items).toEqual([{ index: 0, sent: 'ENG-1', issueId: 'i1' }]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ index: 1, path: [] });
    expect(skipped[0]?.error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Issue "ENG-99" not found.',
    });
  });

  it('fails the call, never skips, for a code that is not an element’s own fault', () => {
    expect(() =>
      lifecycleItems(
        ['ENG-1'],
        [{ ok: false, error: { code: 'INTERNAL', message: 'x', path: [] } }],
      ),
    ).toThrow(/can not be a skip/);
    expect(() => lifecycleItems(['ENG-1'], [])).toThrow(/no result/);
  });
});
