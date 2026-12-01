// PLAN-020 S11 (AC-15 property half): for any board with hidden, archived and deleted rows, any key
// limit and any move, a re-space keeps the relative order of every other row, puts the issue
// between its neighbours, keeps every rewritten key within the limit unless the 1,000-row cap
// stopped it, locks at most the call's own issue plus 1,000 rows in ONE ascending statement, and
// gives the same writes and keys for a hidden or unknown neighbour as for an unknown one.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { RespaceNeeded } from '../src/executor/errors.js';
import { memoryIssues } from './support/memory-issues.js';
import { clearLog, issueAt, key5, moveTo, orderOf } from './support/order-board.js';

const state = fc.constantFrom('live', 'live', 'live', 'hidden', 'archived', 'deleted');

it('keeps the order of every other row and fits the keys, for any board and move', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(state, { minLength: 3, maxLength: 40 }),
      fc.integer({ min: 4, max: 7 }),
      fc.nat(),
      fc.constantFrom('after', 'before'),
      async (states, limit, pick, side) => {
        const m = memoryIssues();
        m.maxKeyLength = limit;
        const rows = [];
        for (const [i, s] of states.entries()) {
          rows.push(
            await issueAt(m, key5(i + 1), {
              ...(s === 'hidden' && { hidden: true }),
              ...(s === 'archived' && { archived: true }),
              ...(s === 'deleted' && { deleted: true }),
            }),
          );
        }
        const visible = rows.filter((_, i) => states[i] === 'live' || states[i] === 'archived');
        const anchor = visible[pick % Math.max(1, visible.length)];
        if (anchor === undefined) return;
        const moved = await issueAt(m, 'a0zzJ');
        clearLog(m);
        const before = orderOf(m).filter((id) => id !== moved.id);
        const position = side === 'after' ? { afterId: anchor.id } : { beforeId: anchor.id };
        m.jitters('jjjj', 'jjjj', 'jjjj');
        // Normal mode first, as the executor does; a key that fits needs no re-space.
        const first = await moveTo(m, moved, position).then(
          () => 'done' as const,
          (e: unknown) => {
            if (e instanceof RespaceNeeded) return 'respace' as const;
            throw e;
          },
        );
        if (first === 'respace') {
          expect(m.writes).toEqual([]);
          m.respace = true;
          clearLog(m);
          m.jitters('jjjj', 'jjjj', 'jjjj');
          await moveTo(m, moved, position);
          const batch = m.rowLockBatches[0] ?? [];
          expect(m.rowLockBatches).toHaveLength(1);
          expect(batch).toEqual([...batch].sort());
          expect(batch.length).toBeLessThanOrEqual(1001);
          expect(m.calls.slice(m.calls.indexOf('updateEach'))).not.toContain('lockOrderRows');
        }
        const after = orderOf(m);
        expect(after.filter((id) => id !== moved.id)).toEqual(before);
        const at = after.indexOf(moved.id);
        const index = after.indexOf(anchor.id);
        if (side === 'after') expect(at).toBeGreaterThan(index);
        else expect(at).toBeLessThan(index);
        if (first === 'respace') {
          // Nothing the call rewrote is over the limit (the cap is far away at this size).
          for (const w of m.writes) {
            for (const entry of w.each ?? [])
              expect(entry.sortOrder.length).toBeLessThanOrEqual(limit);
          }
          expect(m.warnings).toEqual([]);
        }
      },
    ),
    propertyParameters({ seed: 20261201, numRuns: 150 }),
  );
});

it('answers a hidden neighbour exactly like an unknown one: same database, same keys and writes (AC-14)', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 4, max: 6 }),
      fc.integer({ min: 5, max: 25 }),
      fc.constantFrom('after', 'before'),
      async (limit, n, side) => {
        /** One world, built the same way each time; only the neighbour the caller names differs. */
        const run = async (named: 'hidden' | 'unknown') => {
          const m = memoryIssues();
          m.maxKeyLength = limit;
          for (let i = 1; i <= n; i++) await issueAt(m, key5(i));
          const hidden = await issueAt(m, `${key5(3)}K`, { hidden: true });
          const moved = await issueAt(m, 'a0zzJ');
          m.respace = true;
          clearLog(m);
          m.jitters('jjjj', 'jjjj');
          m.random = () => 0;
          const id =
            named === 'hidden' ? hidden.id : 'b'.repeat(8) + '-0000-7000-8000-000000000000';
          const outcome = await moveTo(
            m,
            moved,
            side === 'after' ? { afterId: id } : { beforeId: id },
          );
          return {
            key: m.issues.get(moved.id)?.sortOrder,
            row: outcome.row.sortOrder,
            warnings: m.warnings,
            // Writes by shape and key, never by id (ids differ between the two worlds).
            writes: m.writes.map((w) => [w.action, w.fields, w.each?.map((e) => e.sortOrder)]),
            calls: m.calls,
          };
        };
        expect(await run('hidden')).toEqual(await run('unknown'));
      },
    ),
    propertyParameters({ seed: 20261202, numRuns: 60 }, { full: true }),
  );
});
