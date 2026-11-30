// Shared by the PLAN-021 S13 filter tests: replica lookups for two public teams, a label group and
// users, and issue rows to filter. Not a test file.
import type { IssueFilterRow } from '@surface/domain';
import type { FilterLookups } from '../src/features/filters/filter-values.js';

const id = (n: number) => `0192f0c1-7e5a-7b3c-9d4e-${String(n).padStart(12, '0')}`;

export const ENG = id(1);
export const DES = id(2);
export const ME = id(10);
export const BOB = id(11);
export const GONE = id(12);
export const ENG_TODO = id(101);
export const ENG_REVIEW = id(102);
export const ENG_DONE = id(103);
export const DES_TODO = id(201);
export const DES_REVIEW = id(202);
export const BUG = id(301);
export const DES_BUG = id(302);
export const PERF = id(303);
export const TYPE_GROUP = id(310);
export const FEATURE = id(311);
export const DEFECT = id(312);

const scale = { scale: 'linear', extended: false, allowZero: false } as const;

export const LOOKUPS: FilterLookups = {
  me: ME,
  teams: [
    { id: ENG, key: 'ENG', name: 'Engineering', estimate: scale },
    { id: DES, key: 'DES', name: 'Design', estimate: scale },
  ],
  statuses: [
    {
      id: ENG_TODO,
      teamId: ENG,
      name: 'Todo',
      category: 'unstarted',
      position: 'a0',
      color: 'gray',
    },
    {
      id: ENG_REVIEW,
      teamId: ENG,
      name: 'In Review',
      category: 'started',
      position: 'a1',
      color: 'amber',
    },
    {
      id: ENG_DONE,
      teamId: ENG,
      name: 'Done',
      category: 'completed',
      position: 'a2',
      color: 'green',
    },
    {
      id: DES_TODO,
      teamId: DES,
      name: 'Todo',
      category: 'unstarted',
      position: 'a0',
      color: 'gray',
    },
    {
      id: DES_REVIEW,
      teamId: DES,
      name: 'In Review',
      category: 'started',
      position: 'a1',
      color: 'amber',
    },
  ],
  labels: [
    {
      id: BUG,
      teamId: ENG,
      name: 'Bug',
      color: 'red',
      parentId: null,
      isGroup: false,
      archived: false,
    },
    {
      id: DES_BUG,
      teamId: DES,
      name: 'Bug',
      color: 'red',
      parentId: null,
      isGroup: false,
      archived: false,
    },
    {
      id: PERF,
      teamId: null,
      name: 'Perf',
      color: 'blue',
      parentId: null,
      isGroup: false,
      archived: false,
    },
    {
      id: TYPE_GROUP,
      teamId: ENG,
      name: 'Type',
      color: 'gray',
      parentId: null,
      isGroup: true,
      archived: false,
    },
    {
      id: FEATURE,
      teamId: ENG,
      name: 'Feature',
      color: 'green',
      parentId: TYPE_GROUP,
      isGroup: false,
      archived: false,
    },
    {
      id: DEFECT,
      teamId: ENG,
      name: 'Defect',
      color: 'red',
      parentId: TYPE_GROUP,
      isGroup: false,
      archived: false,
    },
  ],
  users: [
    { id: ME, name: 'Ada', active: true },
    { id: BOB, name: 'Bob', active: true },
    { id: GONE, name: 'Gus', active: false },
  ],
};

type Row = { [K in keyof IssueFilterRow]: unknown } & { readonly id: string };

let counter = 0;
export function row(extra: Partial<Row> = {}): Row {
  counter += 1;
  return {
    id: id(1000 + counter),
    teamId: ENG,
    number: counter,
    title: `Issue ${String(counter)}`,
    statusId: ENG_TODO,
    priority: 0,
    assigneeId: null,
    creatorId: BOB,
    labelIds: [],
    estimate: null,
    dueDate: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    startedAt: null,
    canceledAt: null,
    completedAt: null,
    archivedAt: null,
    ...extra,
  };
}

export const CATEGORY_OF = (statusId: string): string | undefined =>
  LOOKUPS.statuses.find((s) => s.id === statusId)?.category;

export const CTX = { now: Date.parse('2026-11-30T12:00:00Z'), timeZone: 'UTC', me: ME } as const;
