// PLAN-020 S9, SPEC-020 §4.3 (AC-11, AC-12 server half, AC-14 unit half; E2, E3, E4, E5, E6, E21):
// `issue.update` with `position`, on the in-memory workspace (`support/memory-issues.ts`). The SQL
// of the neighbour reads and the leak checks on Postgres are `order-position-leak.int.test.ts`.
import { randomUUID } from 'node:crypto';
import { issueUpdate } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  createIssue,
  updateIssue,
  type IssueRow,
  type UpdateIssueInput,
} from '../src/handlers/issues/core.js';
import { ADA_ID, memoryIssues, type MemoryIssues } from './support/memory-issues.js';

/** Creates an issue, then fixes its key, so the bounds of a test are exact. */
async function issueAt(m: MemoryIssues, sortOrder: string): Promise<IssueRow> {
  const row = await createIssue(m.ctx, {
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
  const next = { ...row, sortOrder };
  m.issues.set(row.id, next);
  return next;
}

/** Issues at keys a1 < a3 < a5 (A, B, C) and the one to move at a9 (M). */
async function board() {
  const m = memoryIssues();
  const a = await issueAt(m, 'a1');
  const b = await issueAt(m, 'a3');
  const c = await issueAt(m, 'a5');
  const moved = await issueAt(m, 'a9');
  m.writes.length = 0;
  m.calls.length = 0;
  m.events.length = 0;
  m.jitters('jjjj', 'jjjj', 'jjjj');
  return { m, a, b, c, moved };
}

function move(
  m: MemoryIssues,
  issue: IssueRow,
  position: UpdateIssueInput['position'],
  extra: Partial<UpdateIssueInput> = {},
) {
  return updateIssue(m.ctx, {
    issueId: issue.id,
    teamId: issue.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    position,
    ...extra,
  });
}

const keyOf = (m: MemoryIssues, issue: IssueRow) => m.issues.get(issue.id)?.sortOrder ?? '';

async function failure(run: Promise<unknown>): Promise<SurfaceError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof SurfaceError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('issue.update position: the key (AC-11)', () => {
  it('places the issue strictly between after and before', async () => {
    const { m, a, b, moved } = await board();
    await move(m, moved, { afterId: a.id, beforeId: b.id });
    const key = keyOf(m, moved);
    expect(key > 'a1' && key < 'a3').toBe(true);
    expect(key.endsWith('jjjj')).toBe(true);
  });

  it('with only after, goes directly after it, below the next visible key and not at the end', async () => {
    const { m, a, moved } = await board();
    await move(m, moved, { afterId: a.id });
    const key = keyOf(m, moved);
    expect(key > 'a1' && key < 'a3').toBe(true);
  });

  it('with only before, goes directly before it, above the previous visible key', async () => {
    const { m, c, moved } = await board();
    await move(m, moved, { beforeId: c.id });
    const key = keyOf(m, moved);
    expect(key > 'a3' && key < 'a5').toBe(true);
  });

  it('with only after the last issue, goes after it (no upper bound)', async () => {
    const { m, c, moved } = await board();
    m.issues.set(moved.id, { ...moved, sortOrder: 'a0' });
    await move(m, moved, { afterId: c.id });
    expect(keyOf(m, moved) > 'a5').toBe(true);
  });

  it('with lo >= hi (a neighbour moved meanwhile, E4) goes directly after `after`', async () => {
    const { m, a, c, moved } = await board();
    // after = C (a5), before = A (a1): the bounds are crossed, so `hi` is recomputed from C.
    await move(m, moved, { afterId: c.id, beforeId: a.id });
    expect(keyOf(m, moved) > 'a5').toBe(true);
  });

  it('counts live visible issues only, and leaves the moved issue out, when it looks for a bound', async () => {
    const { m, a, b, moved } = await board();
    m.issues.set(b.id, { ...b, archivedAt: new Date() });
    await move(m, moved, { afterId: a.id });
    // B is archived, so the next live visible key above A is C's (a5).
    const key = keyOf(m, moved);
    expect(key > 'a3' && key < 'a5').toBe(false);
    expect(key > 'a1' && key < 'a5').toBe(true);
  });

  it('is deterministic for an injected jitter', async () => {
    const one = await board();
    const two = await board();
    await move(one.m, one.moved, { afterId: one.a.id });
    await move(two.m, two.moved, { afterId: two.a.id });
    expect(keyOf(one.m, one.moved)).toBe(keyOf(two.m, two.moved));
  });
});

describe('issue.update position: neighbours that do not resolve (E5, E6, E21)', () => {
  it('uses the other neighbour when one is absent', async () => {
    const { m, a, moved } = await board();
    await move(m, moved, { afterId: undefined, beforeId: a.id });
    // Only `before: A` is left: the key goes directly before A, with nothing visible below it.
    expect(keyOf(m, moved) < 'a1').toBe(true);
  });

  it('answers an invisible neighbour exactly like an unknown one (same key, same writes)', async () => {
    const unknown = await board();
    const hidden = await board();
    // The invisible issue exists in one database and never existed in the other.
    hidden.m.hidden.add(hidden.b.id);
    unknown.m.issues.delete(unknown.b.id);
    // The executor drops an unresolved ref; here the unknown id reaches the rules and reads absent.
    await move(unknown.m, unknown.moved, { afterId: randomUUID(), beforeId: unknown.c.id });
    await move(hidden.m, hidden.moved, { afterId: hidden.b.id, beforeId: hidden.c.id });
    expect(keyOf(hidden.m, hidden.moved)).toBe(keyOf(unknown.m, unknown.moved));
    expect(hidden.m.writes.map((w) => w.fields)).toEqual(unknown.m.writes.map((w) => w.fields));
    expect(hidden.m.writes.map((w) => w.action)).toEqual(unknown.m.writes.map((w) => w.action));
  });

  it('gives "after A" the same key whether or not an invisible issue lies between A and its visible successor', async () => {
    const without = await board();
    const withHidden = await board();
    const secret = await issueAt(withHidden.m, 'a2');
    withHidden.m.hidden.add(secret.id);
    withHidden.m.jitters('jjjj');
    await move(without.m, without.moved, { afterId: without.a.id });
    await move(withHidden.m, withHidden.moved, { afterId: withHidden.a.id });
    expect(keyOf(withHidden.m, withHidden.moved)).toBe(keyOf(without.m, without.moved));
  });

  it('ignores position when both neighbours are absent: a position-only update writes nothing', async () => {
    const { m, moved } = await board();
    const result = await move(m, moved, { afterId: undefined, beforeId: undefined });
    expect(m.writes).toEqual([]);
    expect(m.events).toEqual([]);
    expect(result.row.sortOrder).toBe('a9');
  });

  it('ignores position when both neighbours are absent and still applies the rest of the edit', async () => {
    const { m, moved } = await board();
    await move(m, moved, { afterId: undefined, beforeId: undefined }, { priority: 2 });
    expect(m.issues.get(moved.id)).toMatchObject({ priority: 2, sortOrder: 'a9' });
  });

  it('still resolves an archived or deleted neighbour in a visible team, and uses its key (E5)', async () => {
    for (const lifecycle of [{ archivedAt: new Date() }, { deletedAt: new Date() }]) {
      const { m, a, moved } = await board();
      m.issues.set(a.id, { ...a, ...lifecycle });
      await move(m, moved, { afterId: a.id });
      const key = keyOf(m, moved);
      expect(key > 'a1' && key < 'a3').toBe(true);
    }
  });
});

describe('issue.update position: refusals', () => {
  it('refuses the issue itself as a neighbour with INVALID_INPUT, and writes nothing', async () => {
    for (const side of ['afterId', 'beforeId'] as const) {
      const { m, moved } = await board();
      const error = await failure(move(m, moved, { [side]: moved.id }));
      expect(error.code).toBe('INVALID_INPUT');
      expect(error.message).toBe("An issue can't be placed next to itself.");
      expect(m.writes).toEqual([]);
    }
  });

  it('refuses an archived or deleted moved issue with CONFLICT', async () => {
    for (const lifecycle of [{ archivedAt: new Date() }, { deletedAt: new Date() }]) {
      const { m, a, moved } = await board();
      m.issues.set(moved.id, { ...moved, ...lifecycle });
      const error = await failure(move(m, moved, { afterId: a.id }));
      expect(error.code).toBe('CONFLICT');
      expect(m.writes).toEqual([]);
    }
  });
});

describe('issue.update position: what it writes (AC-12)', () => {
  it('writes a position-only change through updateWhere with touchUpdatedAt false, never update', async () => {
    const { m, a, moved } = await board();
    const history = m.historyRows.length;
    const result = await move(m, moved, { afterId: a.id });
    expect(m.writes).toHaveLength(1);
    expect(m.writes[0]).toMatchObject({
      action: 'updateWhere',
      ids: [moved.id],
      fields: ['sortOrder'],
      touchUpdatedAt: false,
    });
    expect(m.writes.some((w) => w.action === 'update')).toBe(false);
    expect(m.historyRows).toHaveLength(history);
    expect(m.events).toEqual([]);
    expect(result.row.sortOrder).toBe(keyOf(m, moved));
    expect(result.row.updatedAt).toEqual(moved.updatedAt);
  });

  it('writes a combined edit through update with sortOrder and its fields, records history and emits', async () => {
    const { m, a, moved } = await board();
    const history = m.historyRows.length;
    // Past the fold window, so the edit is a new entry and not folded into `created` (§4.4).
    m.at(new Date('2026-11-13T12:00:00.000Z'));
    await move(m, moved, { afterId: a.id }, { priority: 3 });
    const update = m.writes.find((w) => w.action === 'update');
    expect([...(update?.fields ?? [])].sort()).toEqual(['priority', 'sortOrder']);
    expect(m.writes.some((w) => w.action === 'updateWhere')).toBe(false);
    expect(m.historyRows.length).toBe(history + 1);
    expect(m.events.map((e) => e.type)).toEqual(['issue.updated']);
  });

  it('keeps the last write when two moves name the same issue (E2)', async () => {
    const { m, a, c, moved } = await board();
    await move(m, moved, { afterId: a.id });
    await move(m, moved, { afterId: c.id });
    expect(keyOf(m, moved) > 'a5').toBe(true);
  });
});

describe('issue.update position: locks and warnings', () => {
  it('takes the order lock before every other read and lock, and only when position is sent', async () => {
    const { m, a, moved } = await board();
    await move(m, moved, { afterId: a.id });
    expect(m.calls[0]).toBe('lockOrder');
    m.calls.length = 0;
    await move(m, moved, undefined, { priority: 1 });
    expect(m.calls).not.toContain('lockOrder');
  });

  it('writes a key over the limit as it is and logs one warn line with no ids or titles', async () => {
    const { m, a, moved } = await board();
    m.maxKeyLength = 3;
    await move(m, moved, { afterId: a.id });
    expect(m.warnings).toEqual([
      { fields: { keyLength: keyOf(m, moved).length }, message: 'issue order keys over the limit' },
    ]);
    expect(JSON.stringify(m.warnings)).not.toContain(moved.id);
  });
});

describe('issue.update position: the input', () => {
  const parse = (position: unknown) => issueUpdate.input.safeParse({ issue: 'ENG-2', position });
  it('accepts after, before or both, with null for none', () => {
    expect(parse({ after: 'ENG-1' }).success).toBe(true);
    expect(parse({ before: 'ENG-3' }).success).toBe(true);
    expect(parse({ after: 'ENG-1', before: null }).success).toBe(true);
  });
  it('needs at least one non-null neighbour', () => {
    expect(parse({}).success).toBe(false);
    expect(parse({ after: null, before: null }).success).toBe(false);
  });
});
