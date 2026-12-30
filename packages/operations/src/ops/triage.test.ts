// PLAN-042 S2 and S3, SPEC-042 AC-1, AC-3, AC-10: what the client predicts for triage, and the
// inverses. A small replica stands in for the store.
import { describe, expect, it } from 'vitest';
import type { OptimisticStore, StoreRow } from '../optimistic.js';
import { issueCreate, issueUpdate } from './issue.js';
import { triageAccept, triageDecline } from './triage.js';

type Rows = Record<string, Record<string, Record<string, unknown>>>;

const TEAM = '01930000-0000-7000-8000-00000000000a';
function replica({ member = true, enabled = true, status = 's-triage' } = {}) {
  const rows: Rows = {
    Team: {
      [TEAM]: {
        id: TEAM,
        key: 'ENG',
        defaultStatusId: 's-back',
        triageEnabled: enabled,
        estimateScale: 'off',
        groups: ['team:t'],
      },
    },
    User: { me: { id: 'me', role: 'member' } },
    TeamMembership: member ? { m: { id: 'm', teamId: TEAM, userId: 'me' } } : {},
    WorkflowStatus: {
      's-triage': { id: 's-triage', teamId: TEAM, name: 'Triage', category: 'triage' },
      's-back': { id: 's-back', teamId: TEAM, name: 'Backlog', category: 'backlog' },
      's-no': { id: 's-no', teamId: TEAM, name: 'Canceled', category: 'canceled', position: 'a0' },
    },
    Issue: {
      i: {
        id: 'i',
        teamId: TEAM,
        statusId: status,
        labelIds: [],
        startedAt: null,
        completedAt: null,
        canceledAt: null,
        triagedAt: null,
        snoozedUntil: 'later',
        cycleId: null,
        archivedAt: null,
        deletedAt: null,
      },
    },
  };
  const of = (model: string) => (rows[model] ??= {});
  const store: OptimisticStore = {
    now: new Date('2026-12-30T10:00:00.000Z'),
    get: (model: string, id: string) => of(model)[id],
    find: (model: string, where: Record<string, unknown>) =>
      Object.values(of(model)).filter((row) =>
        Object.entries(where).every(([field, value]) => row[field] === value),
      ) as StoreRow[],
    insert: (model: string, row: Record<string, unknown>) => {
      of(model)[String(row['id'])] = row;
    },
    patch: (model: string, id: string, patch: Record<string, unknown>) => {
      Object.assign(of(model)[id] ?? {}, patch);
    },
    remove: (model: string, id: string) => {
      delete of(model)[id];
    },
  } as never;
  return { store, rows };
}

const create = (store: OptimisticStore, extra: Record<string, unknown> = {}) =>
  issueCreate.optimistic?.(
    store,
    issueCreate.input.parse({
      id: '01930000-0000-7000-8000-000000000001',
      team: TEAM,
      title: 'New',
      ...extra,
    }),
  );

const created = (rows: Rows) => rows['Issue']?.['01930000-0000-7000-8000-000000000001'];

describe('issue.create prediction', () => {
  it("shows a non-member's issue in Triage, and refuses the status they may not set", () => {
    const { store, rows } = replica({ member: false });
    create(store);
    expect(created(rows)).toMatchObject({ statusId: 's-triage' });
    expect(() => create(replica({ member: false }).store, { status: 'Backlog' })).toThrow(
      'New issues for ENG go to Triage first. Leave the status out.',
    );
  });

  it("keeps a member's default", () => {
    const { store, rows } = replica();
    create(store);
    expect(created(rows)).toMatchObject({ statusId: 's-back' });
  });
});

describe('leaving Triage', () => {
  it('accepts into the default status, stamped and no longer snoozed, and undoes to Triage', () => {
    const { store, rows } = replica();
    const undo = triageAccept.inverse?.({ issue: 'i' }, store);
    triageAccept.optimistic?.(store, { issue: 'i' });
    expect(rows['Issue']?.['i']).toMatchObject({
      statusId: 's-back',
      triagedAt: '2026-12-30T10:00:00.000Z',
      snoozedUntil: null,
    });
    expect(undo).toEqual([{ op: 'issue.update', input: { issue: 'i', status: 's-triage' } }]);
  });

  it('declines into Canceled', () => {
    const { store, rows } = replica();
    triageDecline.optimistic?.(store, { issue: 'i' });
    expect(rows['Issue']?.['i']).toMatchObject({ statusId: 's-no' });
  });

  it('predicts nothing for a non-member, by the action or by the status', () => {
    const { store, rows } = replica({ member: false });
    triageAccept.optimistic?.(store, { issue: 'i' });
    issueUpdate.optimistic?.(store, { issue: 'i', status: 's-back' });
    expect(rows['Issue']?.['i']).toMatchObject({ statusId: 's-triage' });
  });
});
