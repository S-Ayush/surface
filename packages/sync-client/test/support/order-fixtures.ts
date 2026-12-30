/**
 * Fixtures for the ordered neighbour read (PLAN-020 S10): full Issue rows, and fixture operations
 * whose `optimistic()` moves, archives, removes, inserts and reads neighbours, so a test can drive
 * the overlay engine and look at what `store.neighbour` answered inside a mutation.
 */
import { Issue, PRODUCTION_MODELS } from '@surface/domain/model';
import type { ModelRow } from '@surface/domain/model';
import { defineOperation } from '@surface/operations';
import { z } from 'zod';
import type { OverlayMutation } from '../../src/overlay.js';
import { OverlayEngine } from '../../src/overlay.js';
import { ObjectPool } from '../../src/pool.js';

const TEAM = '0192f0c1-7e5a-7b3c-9d4e-0000000000e1';
const STATUS = '0192f0c1-7e5a-7b3c-9d4e-0000000000e2';
const USER = '0192f0c1-7e5a-7b3c-9d4e-0000000000e3';
const AT = '2026-11-16T10:00:00.000Z';

export const issueId = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

/** A complete Issue row with the given order key. */
export function issueRow(n: number, sortOrder: string, extra: Partial<ModelRow> = {}): ModelRow {
  return {
    id: issueId(n),
    teamId: TEAM,
    number: n,
    title: `Issue ${n}`,
    statusId: STATUS,
    priority: 0,
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    sortOrder,
    creatorId: USER,
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    triagedAt: null,
    snoozedUntil: null,
    archivedAt: null,
    deletedAt: null,
    deletedById: null,
    parentId: null,
    subIssueSortOrder: null,
    deletedWithId: null,
    cycleId: null,
    projectId: null,
    projectMilestoneId: null,
    groups: ['workspace'],
    createdAt: AT,
    updatedAt: AT,
    ...extra,
  };
}

export const NOW = new Date('2026-11-16T10:00:00.000Z');

/** What each `read` fixture saw, in order: the neighbour's id, or null. */
export const answers: (string | null)[] = [];

const fixture = {
  domain: 'issue' as const,
  permission: () => true,
  destructive: false,
  internal: true,
  output: z.object({}),
  kind: 'mutation' as const,
};

const Direction = z.enum(['prev', 'next']);

const idOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Reads the neighbour of `id`, skipping `skip`, and records its id. */
export const readNeighbour = defineOperation({
  ...fixture,
  name: 'issue.readNeighbourFixture',
  summary: 'Read a neighbour (fixture)',
  description: 'Records the neighbour store.neighbour finds. For overlay tests.',
  keywords: ['neighbour fixture', 'order read'],
  input: z.object({ id: z.uuid(), direction: Direction, skip: z.array(z.uuid()).default([]) }),
  examples: [{ id: issueId(1), direction: 'next' as const, skip: [] }],
  optimistic(store, input) {
    answers.push(
      idOf(store.neighbour('Issue', input.id, input.direction, new Set(input.skip))?.['id']),
    );
  },
});

/** Sets `sortOrder`, then (optionally) reads a neighbour in the same layer. */
export const moveIssue = defineOperation({
  ...fixture,
  name: 'issue.moveFixture',
  summary: 'Set an order key (fixture)',
  description: 'Patches sortOrder, then optionally reads a neighbour. For overlay tests.',
  keywords: ['move fixture', 'order write'],
  input: z.object({
    id: z.uuid(),
    sortOrder: z.string(),
    read: z.object({ id: z.uuid(), direction: Direction, skip: z.array(z.uuid()) }).optional(),
  }),
  examples: [{ id: issueId(1), sortOrder: 'a1' }],
  optimistic(store, input) {
    store.patch('Issue', input.id, { sortOrder: input.sortOrder });
    if (input.read !== undefined) {
      const { id, direction, skip } = input.read;
      answers.push(idOf(store.neighbour('Issue', id, direction, new Set(skip))?.['id']));
    }
  },
});

export const archiveIssue = defineOperation({
  ...fixture,
  name: 'issue.archiveFixture',
  summary: 'Archive an issue (fixture)',
  description: 'Archives an issue in the store. For overlay tests.',
  keywords: ['archive fixture', 'order write'],
  input: z.object({ id: z.uuid() }),
  examples: [{ id: issueId(1) }],
  optimistic(store, input) {
    store.archive('Issue', input.id);
  },
});

export const removeIssue = defineOperation({
  ...fixture,
  name: 'issue.removeFixture',
  summary: 'Remove an issue (fixture)',
  description: 'Removes an issue from the store. For overlay tests.',
  keywords: ['remove fixture', 'order write'],
  input: z.object({ id: z.uuid() }),
  examples: [{ id: issueId(1) }],
  optimistic(store, input) {
    store.remove('Issue', input.id);
  },
});

export const insertIssue = defineOperation({
  ...fixture,
  name: 'issue.insertFixture',
  summary: 'Insert an issue (fixture)',
  description: 'Inserts an issue row with this key. For overlay tests.',
  keywords: ['insert fixture', 'order write'],
  input: z.object({ n: z.int(), sortOrder: z.string() }),
  examples: [{ n: 1, sortOrder: 'a1' }],
  optimistic(store, input) {
    store.insert('Issue', issueRow(input.n, input.sortOrder));
  },
});

/**
 * A pool of the production models holding these base issues, and an engine over it. A fixture row
 * the model refuses, or an `optimistic()` that throws, fails the test: the engine would otherwise
 * drop the layer quietly, and a test could pass with nothing applied.
 */
export function orderScene(base: readonly ModelRow[]) {
  const pool = new ObjectPool(PRODUCTION_MODELS);
  for (const row of base) Issue.rowSchema.parse(row);
  pool.loadBase(
    'Issue',
    base.map((row) => ({ row, archived: row['archivedAt'] !== null })),
  );
  const engine = new OverlayEngine(
    pool,
    () => undefined,
    (_mutation, error) => {
      throw error;
    },
  );
  let seq = 0;
  const mutation = (op: OverlayMutation['op'], input: unknown): OverlayMutation => ({
    key: `c:${++seq}`,
    op,
    input,
    now: NOW,
  });
  return { pool, engine, mutation };
}
