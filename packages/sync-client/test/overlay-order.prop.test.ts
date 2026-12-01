/**
 * PLAN-020 S10, AC-13: for any base (with tied keys, archived rows and base deltas) and any list of
 * pending moves, archives, removals and inserts, `store.neighbour` equals a sort of the rows the
 * reference model holds, with random skips, in both directions, and on a rebuild.
 */
import fc from 'fast-check';
import { beforeEach, expect, it } from 'vitest';
import type { OverlayMutation } from '../src/overlay.js';
import { propertyParameters } from './support/fc.js';
import {
  answers,
  archiveIssue,
  insertIssue,
  issueId,
  issueRow,
  moveIssue,
  orderScene,
  readNeighbour,
  removeIssue,
} from './support/order-fixtures.js';

beforeEach(() => {
  answers.length = 0;
});

// Few keys and few ids, so ties and repeated writes are common.
const KEYS = ['a1', 'a2', 'a3', 'a4', 'a5'] as const;
const N = [1, 2, 3, 4, 5, 6] as const;
const n = fc.constantFrom(...N);
const key = fc.constantFrom(...KEYS);

type Change =
  { kind: 'upsert'; n: number; key: string } | { kind: 'archive' | 'delete'; n: number };
type Pending =
  { kind: 'move' | 'insert'; n: number; key: string } | { kind: 'archive' | 'remove'; n: number };

const change: fc.Arbitrary<Change> = fc.oneof(
  fc.record({ kind: fc.constant('upsert' as const), n, key }),
  fc.record({ kind: fc.constantFrom('archive' as const, 'delete' as const), n }),
);
const pending: fc.Arbitrary<Pending> = fc.oneof(
  fc.record({ kind: fc.constantFrom('move' as const, 'insert' as const), n, key }),
  fc.record({ kind: fc.constantFrom('archive' as const, 'remove' as const), n }),
);

interface Ref {
  key: string;
  archived: boolean;
}

const sorted = (rows: Map<number, Ref>) =>
  [...rows.entries()]
    .filter(([, r]) => !r.archived)
    .sort(([a, ra], [b, rb]) =>
      ra.key === rb.key ? issueId(a).localeCompare(issueId(b)) : ra.key < rb.key ? -1 : 1,
    )
    .map(([k]) => k);

it('answers neighbours as a sort of the live rows does, after any base changes and pending writes', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.record({ n, key }), { selector: (r) => r.n, maxLength: 6 }),
      fc.array(change, { maxLength: 8 }),
      fc.array(pending, { maxLength: 8 }),
      fc.uniqueArray(n, { maxLength: 3 }),
      (initial, changes, writes, skipList) => {
        const { pool, engine, mutation } = orderScene(initial.map((r) => issueRow(r.n, r.key)));
        const ref = new Map<number, Ref>(
          initial.map((r) => [r.n, { key: r.key, archived: false }]),
        );
        for (const c of changes) {
          if (c.kind === 'upsert') {
            // `archivedAt` decides (SPEC-011 §5.5): this row has none, so an upsert un-archives.
            pool.applyBase([{ kind: 'upsert', model: 'Issue', row: issueRow(c.n, c.key) }]);
            ref.set(c.n, { key: c.key, archived: false });
          } else if (c.kind === 'archive') {
            const was = ref.get(c.n);
            if (was === undefined) continue;
            const archivedAt = '2026-11-16T09:00:00.000Z';
            pool.applyBase([
              { kind: 'archive', model: 'Issue', row: issueRow(c.n, was.key, { archivedAt }) },
            ]);
            was.archived = true;
          } else {
            pool.applyBase([{ kind: 'delete', model: 'Issue', id: issueId(c.n) }]);
            ref.delete(c.n);
          }
        }
        // The overlay's own copy of the reference: pending writes act on what base left.
        const view = new Map([...ref].map(([k, r]) => [k, { ...r }]));
        const list: OverlayMutation[] = [];
        for (const w of writes) {
          const there = view.get(w.n);
          if (w.kind === 'move') {
            list.push(mutation(moveIssue, { id: issueId(w.n), sortOrder: w.key }));
            if (there !== undefined) there.key = w.key;
          } else if (w.kind === 'insert') {
            // An insert of an id the view holds replaces the row (and un-archives it).
            list.push(mutation(insertIssue, { n: w.n, sortOrder: w.key }));
            view.set(w.n, { key: w.key, archived: false });
          } else if (w.kind === 'archive') {
            list.push(mutation(archiveIssue, { id: issueId(w.n) }));
            if (there !== undefined) there.archived = true;
          } else {
            list.push(mutation(removeIssue, { id: issueId(w.n) }));
            view.delete(w.n);
          }
        }
        // Probes: every held row, both directions, with and without the skips.
        const skip = skipList.map(issueId);
        const probes: { anchor: number; direction: 'prev' | 'next'; skipped: boolean }[] = [];
        for (const anchor of view.keys()) {
          for (const direction of ['prev', 'next'] as const) {
            for (const skipped of [false, true]) {
              probes.push({ anchor, direction, skipped });
              list.push(
                mutation(readNeighbour, {
                  id: issueId(anchor),
                  direction,
                  skip: skipped ? skip : [],
                }),
              );
            }
          }
        }
        const expected = probes.map(({ anchor, direction, skipped }) => {
          // The order the probe sees: live rows, minus the skipped ones (the anchor stays).
          const order = sorted(view).filter(
            (k) => k === anchor || !skipped || !(skipList as readonly number[]).includes(k),
          );
          const at = order.indexOf(anchor);
          // An archived anchor is not in the order: nothing to compare for it.
          if (at < 0) return undefined;
          const other = direction === 'prev' ? order[at - 1] : order[at + 1];
          return other === undefined ? null : issueId(other);
        });
        for (const m of list) engine.push(m);
        const got = [...answers];
        const probed = got.slice(got.length - probes.length);
        const check = (given: (string | null)[]) => {
          probes.forEach((p, i) => {
            const want = expected[i];
            // Archived anchors are outside the order: compare only anchors in it.
            if (want === undefined) return;
            expect(given[i], `${p.direction} of ${p.anchor}, skipped ${String(p.skipped)}`).toBe(
              want,
            );
          });
        };
        check(probed);
        // A rebuild gives the same answers.
        answers.length = 0;
        engine.rebuild(list);
        check(answers.slice(answers.length - probes.length));
      },
    ),
    propertyParameters({ seed: 20261201, numRuns: 300 }),
  );
});
