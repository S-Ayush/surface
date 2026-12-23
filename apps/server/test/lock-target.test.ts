// PLAN-021 S5: the target guard (`handlers/personal/lock-target.ts`). NOT RUN (M2 test pause).
// Mutation to check: in `lockOwnerAndTarget`, drop the `viewVisibleTo`/`labelVisibleTo` test after
// the lock. "a hidden target answers like an unknown one" fails. Swap the order of `lockOwner` and
// the target lock: "locks the owner first" fails.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  labelVisibleTo,
  lockOwnerAndTarget,
  viewVisibleTo,
  type LockedCycle,
  type LockedLabel,
  type LockedProject,
  type LockedView,
  type TargetLockAccess,
} from '../src/handlers/personal/lock-target.js';
import { actorFor } from './helpers.js';
import { explore, type LockSequence } from './support/row-lock-model.js';

const me = randomUUID();
const other = randomUUID();
const team = randomUUID();
const actor = actorFor({ id: me, memberships: [{ teamId: team, role: 'member' }] as never });
const limited = (teamIds: readonly string[]) =>
  actorFor(
    { id: me },
    { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds, allowDestructive: true } },
  );

const view = (over: Partial<LockedView> = {}): LockedView => ({
  id: randomUUID(),
  scope: 'workspace',
  teamId: null,
  ownerId: other,
  syncGroups: ['workspace'],
  ...over,
});
const label = (over: Partial<LockedLabel> = {}): LockedLabel => ({
  id: randomUUID(),
  teamId: null,
  syncGroups: ['workspace'],
  ...over,
});

function recording(v?: LockedView, l?: LockedLabel, p?: LockedProject, c?: LockedCycle) {
  const calls: string[] = [];
  const access: TargetLockAccess = {
    lockOwner: (id) => (calls.push(`owner:${id}`), Promise.resolve()),
    lockView: (id) => (calls.push(`view:${id}`), Promise.resolve(v)),
    lockIssue: () => Promise.resolve(undefined),
    lockLabel: (id) => (calls.push(`label:${id}`), Promise.resolve(l)),
    lockProject: (id) => (calls.push(`project:${id}`), Promise.resolve(p)),
    lockCycle: (id) => (calls.push(`cycle:${id}`), Promise.resolve(c)),
  };
  return { access, calls };
}
const notFound = () => new Error('NOT_FOUND');

const project = (over: Partial<LockedProject> = {}): LockedProject => ({
  id: randomUUID(),
  deletedAt: null,
  syncGroups: ['workspace'],
  teamIds: [team],
  ...over,
});
const cycle = (over: Partial<LockedCycle> = {}): LockedCycle => ({
  id: randomUUID(),
  teamId: team,
  syncGroups: ['workspace'],
  ...over,
});

describe('the order of the locks', () => {
  it('locks the owner first, then the view', async () => {
    const v = view();
    const { access, calls } = recording(v);
    await lockOwnerAndTarget(access, { actor, userId: me }, { kind: 'view', id: v.id }, notFound);
    expect(calls).toEqual([`owner:${me}`, `view:${v.id}`]);
  });
  it('locks the owner first, then the label', async () => {
    const l = label();
    const { access, calls } = recording(undefined, l);
    await lockOwnerAndTarget(access, { actor, userId: me }, { kind: 'label', id: l.id }, notFound);
    expect(calls).toEqual([`owner:${me}`, `label:${l.id}`]);
  });
  it('locks only the owner for a team and for My issues', async () => {
    for (const target of [{ kind: 'team', id: team }, { kind: 'myIssues' }] as const) {
      const { access, calls } = recording();
      await lockOwnerAndTarget(access, { actor, userId: me }, target, notFound);
      expect(calls).toEqual([`owner:${me}`]);
    }
  });
});

describe('a gone or hidden target answers like an unknown one (permissions.md §5)', () => {
  it('a vanished view and a vanished label', async () => {
    const a = recording();
    await expect(
      lockOwnerAndTarget(a.access, { actor, userId: me }, { kind: 'view', id: 'x' }, notFound),
    ).rejects.toThrow('NOT_FOUND');
    await expect(
      lockOwnerAndTarget(a.access, { actor, userId: me }, { kind: 'label', id: 'x' }, notFound),
    ).rejects.toThrow('NOT_FOUND');
  });
  it('a view that became hidden once locked', async () => {
    const v = view({ scope: 'team', teamId: team, syncGroups: [`team:${randomUUID()}`] });
    const { access } = recording(v);
    await expect(
      lockOwnerAndTarget(access, { actor, userId: me }, { kind: 'view', id: v.id }, notFound),
    ).rejects.toThrow('NOT_FOUND');
  });
});

describe('a project or a cycle as a favorite target (SPEC-034 §4, §5)', () => {
  const lock = (
    access: TargetLockAccess,
    who: typeof actor,
    target: Parameters<typeof lockOwnerAndTarget>[2],
  ) => lockOwnerAndTarget(access, { actor: who, userId: me }, target, notFound);

  it('locks the owner first, then the project or the cycle', async () => {
    const p = project();
    const c = cycle();
    const a = recording(undefined, undefined, p, c);
    await lock(a.access, actor, { kind: 'project', id: p.id });
    await lock(a.access, actor, { kind: 'cycle', id: c.id });
    expect(a.calls).toEqual([`owner:${me}`, `project:${p.id}`, `owner:${me}`, `cycle:${c.id}`]);
  });

  it('a vanished project or cycle answers like one that never existed', async () => {
    const a = recording();
    await expect(lock(a.access, actor, { kind: 'project', id: 'x' })).rejects.toThrow('NOT_FOUND');
    await expect(lock(a.access, actor, { kind: 'cycle', id: 'x' })).rejects.toThrow('NOT_FOUND');
  });

  it('a project in the trash is gone, and one of a private team the actor is not in is hidden', async () => {
    const trashed = project({ deletedAt: new Date() });
    const hidden = project({ syncGroups: [`team:${randomUUID()}`] });
    for (const p of [trashed, hidden]) {
      await expect(
        lock(recording(undefined, undefined, p).access, actor, { kind: 'project', id: p.id }),
      ).rejects.toThrow('NOT_FOUND');
    }
  });

  it('a cycle of a private team the actor is not in is hidden', async () => {
    const c = cycle({ syncGroups: [`team:${randomUUID()}`] });
    await expect(
      lock(recording(undefined, undefined, undefined, c).access, actor, {
        kind: 'cycle',
        id: c.id,
      }),
    ).rejects.toThrow('NOT_FOUND');
  });

  it('a key limited to some teams reaches a project through one of them, and a cycle of its teams', async () => {
    const p = project({ teamIds: [team] });
    const c = cycle({ teamId: team });
    const a = recording(undefined, undefined, p, c);
    await lock(a.access, limited([team]), { kind: 'project', id: p.id });
    await lock(a.access, limited([team]), { kind: 'cycle', id: c.id });
    await expect(
      lock(a.access, limited([randomUUID()]), { kind: 'project', id: p.id }),
    ).rejects.toThrow('NOT_FOUND');
    await expect(lock(a.access, limited([]), { kind: 'cycle', id: c.id })).rejects.toThrow(
      'NOT_FOUND',
    );
  });
});

describe('who sees a locked view (SPEC-021 §5.2)', () => {
  it('workspace views: everyone', () => expect(viewVisibleTo(view(), actor)).toBe(true));
  it('another user’s personal view: nobody', () => {
    const v = view({ scope: 'personal', ownerId: other, syncGroups: [`user:${other}`] });
    expect(viewVisibleTo(v, actor)).toBe(false);
  });
  it('the owner’s personal view: its owner, never a limited key', () => {
    const v = view({ scope: 'personal', ownerId: me, syncGroups: [`user:${me}`] });
    expect(viewVisibleTo(v, actor)).toBe(true);
    expect(viewVisibleTo(v, limited([team]))).toBe(false);
  });
  it('a limited key: its teams’ views and workspace views only; [] is no team', () => {
    const t = view({ scope: 'team', teamId: team, syncGroups: ['workspace'] });
    expect(viewVisibleTo(t, limited([team]))).toBe(true);
    expect(viewVisibleTo(t, limited([randomUUID()]))).toBe(false);
    expect(viewVisibleTo(t, limited([]))).toBe(false);
    expect(viewVisibleTo(view(), limited([]))).toBe(true);
  });
  it('an unknown scope is invisible', () => {
    expect(viewVisibleTo(view({ scope: 'mystery' }), actor)).toBe(false);
  });
  it('labels: groups, and a limited key sees workspace labels and its teams’', () => {
    expect(labelVisibleTo(label(), limited([]))).toBe(true);
    expect(labelVisibleTo(label({ teamId: team }), limited([]))).toBe(false);
    expect(labelVisibleTo(label({ teamId: team }), limited([team]))).toBe(true);
    expect(labelVisibleTo(label({ syncGroups: [`team:${team}`] }), limited([team]))).toBe(false);
  });
});

// Lock sequences, built from what the code does. Rows: u = users row, v = view row, l = label row,
// t = team row, p = the owner's preference rows, i = issue rows.
const PREF_VIEW: LockSequence = [
  { resource: 'u', mode: 'NO KEY UPDATE' },
  { resource: 'v', mode: 'KEY SHARE' },
  { resource: 'p', mode: 'UPDATE' },
];
const PREF_LABEL: LockSequence = [
  { resource: 'u', mode: 'NO KEY UPDATE' },
  { resource: 'l', mode: 'KEY SHARE' },
  { resource: 'p', mode: 'UPDATE' },
];
// deleteLabel: team FOR NO KEY UPDATE (022 S1), label FOR UPDATE, issues FOR UPDATE, then purge.
const DELETE_LABEL: LockSequence = [
  { resource: 't', mode: 'NO KEY UPDATE' },
  { resource: 'l', mode: 'UPDATE' },
  { resource: 'i', mode: 'UPDATE' },
];
// S7b's view.delete, declared (not built): team FOR NO KEY UPDATE, view FOR UPDATE, then the
// cascade of preferences (S5) and favorites (S6) of every user: those rows, never a users row.
const DELETE_VIEW_DECLARED: LockSequence = [
  { resource: 't', mode: 'NO KEY UPDATE' },
  { resource: 'v', mode: 'UPDATE' },
  { resource: 'p', mode: 'UPDATE' },
];
// view.update: repo.update takes the view row FOR UPDATE (and groupsOfCustomView the team FOR SHARE).
const UPDATE_VIEW: LockSequence = [
  { resource: 't', mode: 'SHARE' },
  { resource: 'v', mode: 'UPDATE' },
];
// user.setRole / updateProfile: users row FOR NO KEY UPDATE, then repo.update FOR UPDATE.
const USER_UPDATE: LockSequence = [
  { resource: 'u', mode: 'NO KEY UPDATE' },
  { resource: 'u', mode: 'UPDATE' },
];

describe('no lock pair of the guard can deadlock (row-lock model)', () => {
  const others: Record<string, LockSequence> = {
    'label.delete': DELETE_LABEL,
    'view.delete (declared, S7b)': DELETE_VIEW_DECLARED,
    'view.update': UPDATE_VIEW,
    'user.setRole': USER_UPDATE,
    'the same save on another device': PREF_VIEW,
  };
  it.each(Object.entries(others))('a view save against %s', (_name, seq) => {
    expect(explore([PREF_VIEW, seq]).deadlocks).toEqual([]);
  });
  it.each(Object.entries(others))('a label save against %s', (_name, seq) => {
    expect(explore([PREF_LABEL, seq]).deadlocks).toEqual([]);
  });
  it('the save waits for the deleter, and never the other way round for a plain read', () => {
    const waits = explore([PREF_LABEL, DELETE_LABEL]).waits;
    expect(waits.some((w) => w.waiter === 0 && w.resource === 'l')).toBe(true);
  });
  it('would deadlock if the target were locked before the owner (the order that is not used)', () => {
    const wrong: LockSequence = [PREF_VIEW[1]!, PREF_VIEW[0]!, PREF_VIEW[2]!];
    // A writer that holds the users row and then needs the view row for update.
    const deleterThenUser: LockSequence = [
      { resource: 'u', mode: 'NO KEY UPDATE' },
      { resource: 'v', mode: 'UPDATE' },
    ];
    expect(explore([wrong, deleterThenUser]).deadlocks.length).toBeGreaterThan(0);
  });
});
