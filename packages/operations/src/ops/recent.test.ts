// PLAN-023 S10 (SPEC-023 §4.5, AC-29 unit part): the `recent.*` inputs and their optimistic
// updates. NOT RUN (M2 test pause).
import { Recent, RECENT_COMMAND_LIMIT } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { recentRecord, recentRemove } from './recent.js';

const ME = '0192f0c1-7e5a-7b3c-9d4e-000000000001';
const OTHER = '0192f0c1-7e5a-7b3c-9d4e-000000000002';
const NEW_ID = '0192f0c1-7e5a-7b3c-9d4e-0000000000d1';
const NOW = new Date('2026-12-16T10:00:00.000Z');

function fakeStore(initial: readonly StoreRow[] = []) {
  const rows = new Map<string, StoreRow>();
  for (const row of initial) rows.set(String(row['id']), Recent.rowSchema.parse(row));
  const store: OptimisticStore = {
    now: NOW,
    neighbour: () => undefined,
    get: (model, ref) => {
      if (model === 'User') return ref === 'me' ? { id: ME } : undefined;
      return model === 'Recent' ? rows.get(ref) : undefined;
    },
    find: (model, fields) =>
      model !== 'Recent'
        ? []
        : [...rows.values()].filter((row) =>
            Object.entries(fields).every(([k, v]) => row[k] === v),
          ),
    patch: (model, ref, changes) => {
      const row = rows.get(ref);
      if (model === 'Recent' && row !== undefined) {
        rows.set(ref, Recent.rowSchema.parse({ ...row, ...changes }));
      }
    },
    insert: (model, row) => {
      if (model === 'Recent') rows.set(row.id, Recent.rowSchema.parse(row));
    },
    remove: (model, ref) => {
      if (model === 'Recent') rows.delete(ref);
    },
    archive: () => undefined,
    unarchive: () => undefined,
  };
  return { store, rows };
}

const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;
const command = (n: number, userId = ME): StoreRow => ({
  id: id(100 + n),
  userId,
  target: 'command',
  issueId: null,
  targetUserId: null,
  commandId: `test:c${String(n)}`,
  openedAt: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const record = (store: OptimisticStore, commandId: string) =>
  recentRecord.optimistic?.(
    store,
    recentRecord.input.parse({ id: NEW_ID, target: { command: commandId } }),
  );

describe('the recent.record input', () => {
  it('takes exactly one target', () => {
    expect(recentRecord.input.safeParse({ target: {} }).success).toBe(false);
    expect(
      recentRecord.input.safeParse({ target: { command: 'a:b', issue: 'ENG-1' } }).success,
    ).toBe(false);
  });

  it('refuses text that is not a command id', () => {
    expect(recentRecord.input.safeParse({ target: { command: 'what is salary' } }).success).toBe(
      false,
    );
  });

  it('draws from the recent rate bucket, as does remove', () => {
    expect(recentRecord.rateBucket).toBe('recent');
    expect(recentRemove.rateBucket).toBe('recent');
  });
});

describe('the optimistic update', () => {
  it('adds a new entry, opened now', () => {
    const { store, rows } = fakeStore();
    record(store, 'issue:create');
    expect(rows.get(NEW_ID)).toMatchObject({ userId: ME, openedAt: NOW.toISOString() });
  });

  it('moves an entry it already has to the front instead of adding one', () => {
    const { store, rows } = fakeStore([command(1), command(2)]);
    record(store, 'test:c1');
    expect(rows.size).toBe(2);
    expect(rows.get(id(101))).toMatchObject({ openedAt: NOW.toISOString() });
  });

  it('drops the oldest command past the cap', () => {
    const { store, rows } = fakeStore(
      Array.from({ length: RECENT_COMMAND_LIMIT }, (_, n) => command(n)),
    );
    record(store, 'issue:create');
    expect(rows.size).toBe(RECENT_COMMAND_LIMIT);
    expect(rows.has(id(100))).toBe(false);
  });

  it('removes only the actor’s own entry', () => {
    const { store, rows } = fakeStore([command(1), command(2, OTHER)]);
    recentRemove.optimistic?.(store, recentRemove.input.parse({ recent: id(101) }));
    recentRemove.optimistic?.(store, recentRemove.input.parse({ recent: id(102) }));
    expect([...rows.keys()]).toEqual([id(102)]);
  });
});
