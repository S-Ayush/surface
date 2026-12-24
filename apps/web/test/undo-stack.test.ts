// PLAN-022 S22 (SPEC-022 §4.3, AC-22 stack): the undo stack's rules. Written, not run.
import { describe, expect, it } from 'vitest';
import { UNDO_LIMIT, UndoStack, type UndoEntry } from '../src/features/undo/stack.js';

const entry = (id: string): UndoEntry => ({
  id,
  label: `set status of ${id}`,
  page: '/team/ENG/issues',
  forward: { op: { name: 'issue.update' } as never, input: {} },
  inverse: [],
  state: 'confirmed',
});

describe('the undo stack', () => {
  it('takes entries back newest first', () => {
    const stack = new UndoStack();
    stack.push(entry('a'));
    stack.push(entry('b'));
    expect(stack.popUndo()?.id).toBe('b');
    expect(stack.popUndo()?.id).toBe('a');
    expect(stack.popUndo()).toBeUndefined();
  });

  it('empties the redo side when a new action is recorded', () => {
    const stack = new UndoStack();
    stack.push(entry('a'));
    const taken = stack.popUndo();
    if (taken !== undefined) stack.pushRedo(taken);
    expect(stack.size).toEqual({ undo: 0, redo: 1 });
    stack.push(entry('b'));
    expect(stack.size).toEqual({ undo: 1, redo: 0 });
  });

  it(`keeps the newest ${String(UNDO_LIMIT)} entries`, () => {
    const stack = new UndoStack();
    for (let i = 0; i < UNDO_LIMIT + 5; i += 1) stack.push(entry(`e${String(i)}`));
    expect(stack.size.undo).toBe(UNDO_LIMIT);
    expect(stack.popUndo()?.id).toBe(`e${String(UNDO_LIMIT + 4)}`);
  });

  it('removes a refused entry from either side', () => {
    const stack = new UndoStack();
    stack.push(entry('a'));
    stack.push(entry('b'));
    stack.remove('a');
    expect(stack.size.undo).toBe(1);
  });

  it('tells listeners of every change and clears both sides', () => {
    const stack = new UndoStack();
    let heard = 0;
    stack.subscribe(() => {
      heard += 1;
    });
    stack.push(entry('a'));
    stack.clear();
    expect(heard).toBe(2);
    expect(stack.size).toEqual({ undo: 0, redo: 0 });
  });
});
