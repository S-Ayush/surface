// PLAN-022 S22 (SPEC-022 §3.6, §4.3; AC-22 to AC-27): recording, undo and redo through the
// controller with a fake store. Written, not run.
import type { AnyOperation, InverseRead, OperationCall } from '@surface/operations';
import type { DispatchOptions, MutationOutcome } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UndoController, type UndoStore } from '../src/features/undo/controller.js';

const read = {
  get: () => undefined,
  find: () => [],
  neighbour: () => undefined,
} as unknown as InverseRead;

function operation(
  name: string,
  inverse: (input: { n: number }) => readonly OperationCall[] | null,
): AnyOperation {
  return { name, input: z.object({ n: z.number() }), inverse } as unknown as AnyOperation;
}

const confirmed: MutationOutcome = { status: 'confirmed' };

function setup(page = '/team/ENG/issues') {
  const said: string[] = [];
  const sent: { op: string; input: unknown; options: DispatchOptions | undefined }[] = [];
  const update = operation('issue.update', ({ n }) => [
    { op: 'issue.update', input: { n: n - 1 } },
  ]);
  const barrier = operation('issue.restore', () => null);
  const noop = operation('issue.bulkUpdate', () => []);
  const ops = new Map([update, barrier, noop].map((op) => [op.name, op]));
  const controller = new UndoController({
    operation: (name) => ops.get(name),
    page: () => page,
    say: (message) => said.push(message),
    newId: (() => {
      let i = 0;
      return () => `id${String((i += 1))}`;
    })(),
  });
  const store: UndoStore = {
    readView: () => read,
    dispatch: (op, input, options) => {
      sent.push({ op: op.name, input, options });
      return Promise.resolve(confirmed);
    },
  };
  return { controller, store, said, sent, update, barrier, noop };
}

describe('the undo controller', () => {
  it('records an action once, with its inverse, and undoes it without recording the undo', () => {
    const { controller, store, sent, update } = setup();
    controller.beginAction(update, { n: 2 }, read);
    expect(controller.stack.size.undo).toBe(1);
    expect(controller.undo(store)).toBe('done');
    expect(sent).toEqual([
      {
        op: 'issue.update',
        input: { n: 1 },
        options: { unrecorded: true, reportRejection: expect.any(Function) as unknown },
      },
    ]);
    expect(controller.stack.size).toEqual({ undo: 0, redo: 1 });
  });

  it('redo sends the forward again and puts the entry back on the undo side', () => {
    const { controller, store, sent, update } = setup();
    controller.beginAction(update, { n: 2 }, read);
    controller.undo(store);
    expect(controller.redo(store)).toBe('done');
    expect(sent.at(-1)).toMatchObject({ op: 'issue.update', input: { n: 2 } });
    expect(controller.stack.size).toEqual({ undo: 1, redo: 0 });
  });

  it('records nothing for an action that changes nothing', () => {
    const { controller, noop } = setup();
    expect(controller.beginAction(noop, { n: 1 }, read)).toBeUndefined();
    expect(controller.stack.size.undo).toBe(0);
  });

  it('says why a barrier can not be undone, and drops it', () => {
    const { controller, store, said, barrier, sent } = setup();
    controller.beginAction(barrier, { n: 1 }, read);
    expect(controller.undo(store)).toBe('barrier');
    expect(sent).toEqual([]);
    expect(said[0]).toMatch(/^Can't undo: /u);
    expect(controller.stack.size.undo).toBe(0);
  });

  it('removes the entry when the server refuses the forward', () => {
    const { controller, update } = setup();
    const recorded = controller.beginAction(update, { n: 2 }, read);
    recorded?.settle({ status: 'rejected' } as MutationOutcome);
    expect(controller.stack.size.undo).toBe(0);
  });

  it('does nothing when there is nothing to undo or redo', () => {
    const { controller, store } = setup();
    expect(controller.undo(store)).toBe('empty');
    expect(controller.redo(store)).toBe('empty');
  });

  it('remembers the page the action was done on', () => {
    const { controller, update } = setup('/issue/ENG-1');
    controller.beginAction(update, { n: 2 }, read);
    expect(controller.nextUndo()?.page).toBe('/issue/ENG-1');
  });
});

describe('an input that no longer fits (SPEC-044 AC-10)', () => {
  it('is fitted when undo sends it, and the toast names what was left out', () => {
    const { store, said, sent } = setup();
    const create = {
      ...operation('issue.update', () => [{ op: 'issue.update', input: { n: 1 } }]),
      refit: () => ({ input: { n: 0 }, dropped: ['a mention'] }),
    } as unknown as AnyOperation;
    const fitting = new UndoController({
      operation: () => create,
      page: () => '',
      say: (message) => said.push(message),
    });
    fitting.beginAction(create, { n: 2 }, read);
    fitting.undo(store);
    expect(sent.at(-1)?.input).toEqual({ n: 0 });
    expect(said.at(-1)).toMatch(/^Undo .*\. Dropped: a mention\.$/);
  });
});
