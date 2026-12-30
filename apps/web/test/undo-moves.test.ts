// SPEC-022 §3.6 item 4, SPEC-020 §4.3 item 11: undoing a move leaves an issue someone else has
// moved since where they put it, for a single move and for a selection's (one entry), also after
// a redo, and no other issue is placed next to it.
import { issueBulkUpdate, issueUpdate, registry, type InverseRead } from '@surface/operations';
import type { MutationOutcome } from '@surface/sync-client';
import { beforeEach, describe, expect, it } from 'vitest';
import { UndoController, type UndoStore } from '../src/features/undo/controller.js';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C, D, E] = [id(1), id(2), id(3), id(4), id(5)] as const;

/** Issue id → sort key; the manual order is by key. */
let keys = new Map<string, string>();
const order = (...ids: string[]) => {
  keys = new Map(ids.map((issue, at) => [issue, `a${String(at)}`]));
};
const row = (issue: string) => {
  const sortOrder = keys.get(issue);
  return sortOrder === undefined
    ? undefined
    : {
        id: issue,
        teamId: 't',
        number: 1,
        labelIds: [],
        sortOrder,
        archivedAt: null,
        deletedAt: null,
      };
};
const read: InverseRead = {
  get: (model, ref) => {
    if (model === 'Team') return { id: 't', key: 'ENG', estimateScale: 'off' };
    return model === 'Issue' ? row(ref) : undefined;
  },
  find: () => [],
  neighbour: (_, ref, direction, skip = new Set()) => {
    const sorted = [...keys.keys()].sort((a, b) =>
      (keys.get(a) ?? '').localeCompare(keys.get(b) ?? ''),
    );
    const from = sorted.indexOf(ref);
    const rest = direction === 'prev' ? sorted.slice(0, from).reverse() : sorted.slice(from + 1);
    const found = rest.find((issue) => !skip.has(issue));
    return found === undefined ? undefined : row(found);
  },
};

let sent: { op: string; input: unknown }[] = [];
let controller: UndoController;
let store: UndoStore;
beforeEach(() => {
  sent = [];
  controller = new UndoController({
    operation: (name) => registry.get(name),
    page: () => '/',
    say: () => undefined,
  });
  controller.setReader(() => read);
  store = {
    readView: () => read,
    dispatch: (op, input) => {
      sent.push({ op: op.name, input });
      return Promise.resolve<MutationOutcome>({ status: 'confirmed' });
    },
  };
});

const confirm = { status: 'confirmed' } as const;

describe('undoing a move', () => {
  it('leaves an issue someone moved since where they put it', () => {
    order(A, B, C, D);
    const move = controller.beginAction(issueUpdate, { issue: A, position: { after: C } }, read);
    order(B, C, A, D);
    move?.settle(confirm);
    order(A, B, C, D, E);
    expect(controller.undo(store)).toBe('changed');
    expect(sent).toEqual([]);
  });

  it('still takes it back after a redo only if nobody moved it since', async () => {
    order(A, B, C, D);
    const move = controller.beginAction(issueUpdate, { issue: A, position: { after: C } }, read);
    order(B, C, A, D);
    move?.settle(confirm);
    controller.undo(store);
    order(A, B, C, D);
    store = {
      ...store,
      dispatch: (op, input) => {
        sent.push({ op: op.name, input });
        order(B, C, A, D);
        return Promise.resolve<MutationOutcome>(confirm);
      },
    };
    controller.redo(store);
    await Promise.resolve();
    await Promise.resolve();
    order(B, C, D, A);
    sent = [];
    expect(controller.undo(store)).toBe('changed');
    expect(sent).toEqual([]);
  });

  it('takes back the rest of a selection move, not placed next to the one moved since', () => {
    order(A, B, C, D, E);
    const move = controller.beginAction(
      issueBulkUpdate,
      {
        updates: [
          { issue: A, position: { after: D, before: E } },
          { issue: B, position: { after: A, before: E } },
        ],
      },
      read,
    );
    order(C, D, A, B, E);
    move?.settle(confirm);
    expect(controller.stack.size.undo).toBe(1);
    // Someone moves A to the end.
    order(C, D, B, E, A);
    expect(controller.undo(store)).toBe('done');
    expect(sent).toEqual([
      { op: 'issue.bulkUpdate', input: { updates: [{ issue: B, position: { before: C } }] } },
    ]);
  });
});
