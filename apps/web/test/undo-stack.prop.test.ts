// PLAN-022 S22 (SPEC-022 §4.3): the undo stack over any sequence of actions (accepted or
// refused), undos, redos, toast undos and resyncs. It behaves like two lists capped at 100, and
// every undo and redo sends the calls of the entry it took.
import type { AnyOperation, InverseRead } from '@surface/operations';
import type { MutationOutcome } from '@surface/sync-client';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UndoController, type UndoStore } from '../src/features/undo/controller.js';
import { UNDO_LIMIT } from '../src/features/undo/stack.js';

const read = {
  get: () => undefined,
  find: () => [],
  neighbour: () => undefined,
} as unknown as InverseRead;

/** `test.set` of n; its inverse sets -n. */
const set = {
  name: 'test.set',
  input: z.object({ n: z.number() }),
  inverse: ({ n }: { n: number }) => [{ op: 'test.set', input: { n: -n } }],
} as unknown as AnyOperation;

const step = fc.oneof(
  fc.record({ kind: fc.constant('act' as const), accepted: fc.boolean(), at: fc.constant(0) }),
  fc.record({
    kind: fc.constantFrom('undo' as const, 'redo' as const, 'toast' as const),
    accepted: fc.constant(true),
    at: fc.nat(120),
  }),
  fc.constant({ kind: 'reset' as const, accepted: true, at: 0 }),
);

describe('the undo stack', () => {
  it('property: two capped lists, newest first, and each step sends its own calls', async () => {
    await fc.assert(
      fc.asyncProperty(
        // Some runs start over the cap.
        fc.constantFrom(0, UNDO_LIMIT + 3),
        fc.array(step, { maxLength: 40 }),
        async (before, steps) => {
          const sent: number[] = [];
          const store: UndoStore = {
            readView: () => read,
            dispatch: (_, input) => {
              sent.push((input as { n: number }).n);
              return Promise.resolve<MutationOutcome>({ status: 'confirmed' });
            },
          };
          let id = 0;
          const controller = new UndoController({
            operation: () => set,
            page: () => '/',
            say: () => undefined,
            newId: () => String((id += 1)),
          });
          let undo: { n: number; id: string }[] = [];
          let redo: { n: number; id: string }[] = [];
          let n = 0;
          const act = (accepted: boolean) => {
            n += 1;
            const record = controller.beginAction(set, { n }, read);
            undo = [...undo, { n, id: String(id) }].slice(-UNDO_LIMIT);
            redo = [];
            record?.settle(accepted ? { status: 'confirmed' } : undefined);
            if (!accepted) undo = undo.filter((entry) => entry.n !== n);
          };
          for (let i = 0; i < before; i += 1) act(true);
          for (const { kind, accepted, at } of steps) {
            const already = sent.length;
            let expected: number | undefined;
            if (kind === 'act') act(accepted);
            else if (kind === 'reset') {
              controller.recorder.reset?.();
              undo = [];
              redo = [];
            } else if (kind === 'redo') {
              const entry = redo.pop();
              expected = entry?.n;
              if (entry !== undefined) undo.push(entry);
              controller.redo(store);
            } else {
              const index = kind === 'undo' ? undo.length - 1 : at % Math.max(undo.length, 1);
              const entry = undo[index];
              if (entry !== undefined) {
                expected = -entry.n;
                undo.splice(index, 1);
                redo.push(entry);
              }
              if (kind === 'undo') controller.undo(store);
              else controller.undoEntry(entry?.id ?? 'gone', store);
            }
            await Promise.resolve();
            expect(sent.slice(already)).toEqual(expected === undefined ? [] : [expected]);
            expect(controller.stack.size).toEqual({ undo: undo.length, redo: redo.length });
            expect(controller.stack.peekUndo()?.id).toBe(undo.at(-1)?.id);
            expect(controller.stack.peekRedo()?.id).toBe(redo.at(-1)?.id);
          }
        },
      ),
      propertyParameters({ seed: 20261230, numRuns: 200 }),
    );
  });
});
