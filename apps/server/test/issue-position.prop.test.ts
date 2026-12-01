// PLAN-020 S9, SPEC-020 §4.3 items 2-4 (AC-11, AC-14): over random key sets, a move lands strictly
// between its bounds, and a hidden neighbour answers exactly like an unknown one.
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createIssue, updateIssue, type IssueRow } from '../src/handlers/issues/core.js';
import { ADA_ID, memoryIssues, type MemoryIssues } from './support/memory-issues.js';

const DIGITS = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** A valid jitter: four base-62 characters, the last not 0. */
const JITTER = fc.integer({ min: 0, max: DIGITS.length - 1 }).map((n) => `000${DIGITS.charAt(n)}`);

/** ENG issues with the seed's descending keys, plus one more to move. */
async function world(count: number, jitter: string) {
  const m = memoryIssues();
  const rows: IssueRow[] = [];
  for (let i = 0; i < count + 1; i++) {
    rows.push(
      await createIssue(m.ctx, {
        id: randomUUID(),
        team: m.eng,
        teamRef: 'ENG',
        title: `Issue ${i}`,
        assigneeId: null,
        labelIds: [],
        estimate: null,
        dueDate: null,
        creatorId: ADA_ID,
      }),
    );
  }
  const moved = rows.pop();
  if (moved === undefined) throw new Error('no issue to move');
  m.jitters(jitter);
  m.writes.length = 0;
  return { m, rows, moved };
}

function place(m: MemoryIssues, moved: IssueRow, afterId?: string, beforeId?: string) {
  return updateIssue(m.ctx, {
    issueId: moved.id,
    teamId: moved.teamId,
    addLabelIds: [],
    removeLabelIds: [],
    position: { afterId, beforeId },
  });
}

const byKey = (x: IssueRow, y: IssueRow) => (x.sortOrder < y.sortOrder ? -1 : 1);

describe('issue.update position (properties)', () => {
  it('places the key strictly between its bounds, ending in the injected jitter', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 8 }),
        JITTER,
        fc.nat(),
        fc.constantFrom('after', 'before', 'both'),
        async (count, jitter, pick, mode) => {
          const { m, rows, moved } = await world(count, jitter);
          const sorted = [...rows].sort(byKey);
          const i = pick % (sorted.length - 1);
          const lo = sorted[i];
          const hi = sorted[i + 1];
          if (lo === undefined || hi === undefined) throw new Error('two neighbours expected');
          await place(
            m,
            moved,
            mode === 'before' ? undefined : lo.id,
            mode === 'after' ? undefined : hi.id,
          );
          const key = m.issues.get(moved.id)?.sortOrder ?? '';
          expect(key.endsWith(jitter)).toBe(true);
          // lo and hi are adjacent, so every mode lands strictly between them: a lone `after`
          // goes directly after lo (below the next visible key), a lone `before` directly before hi.
          expect(key > lo.sortOrder).toBe(true);
          expect(key < hi.sortOrder).toBe(true);
        },
      ),
      propertyParameters({ seed: 20261201, numRuns: 200 }),
    );
  });

  it('answers a hidden neighbour exactly like an unknown id, with the same injected jitter', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 8 }),
        JITTER,
        fc.nat(),
        fc.boolean(),
        async (count, jitter, pick, useBefore) => {
          const unknown = await world(count, jitter);
          const hidden = await world(count, jitter);
          const index = pick % hidden.rows.length;
          const target = hidden.rows[index];
          const gone = unknown.rows[index];
          if (target === undefined || gone === undefined) throw new Error('row expected');
          // The invisible issue exists but can't be seen; in the other database it never existed.
          hidden.m.hidden.add(target.id);
          unknown.m.issues.delete(gone.id);
          const next = (index + 1) % hidden.rows.length;
          const keptUnknown = unknown.rows[next]?.id;
          const keptHidden = hidden.rows[next]?.id;
          if (useBefore) {
            await place(unknown.m, unknown.moved, randomUUID(), keptUnknown);
            await place(hidden.m, hidden.moved, target.id, keptHidden);
          } else {
            await place(unknown.m, unknown.moved, keptUnknown, randomUUID());
            await place(hidden.m, hidden.moved, keptHidden, target.id);
          }
          expect(hidden.m.issues.get(hidden.moved.id)?.sortOrder).toBe(
            unknown.m.issues.get(unknown.moved.id)?.sortOrder,
          );
          expect(hidden.m.writes.map((w) => [w.action, ...w.fields])).toEqual(
            unknown.m.writes.map((w) => [w.action, ...w.fields]),
          );
        },
      ),
      propertyParameters({ seed: 20261201, numRuns: 200 }, { full: true }),
    );
  });
});
