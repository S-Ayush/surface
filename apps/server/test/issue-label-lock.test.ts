// PLAN-010 S5, SPEC-010 §4.4 and AC-19's label race (AC-10 with real issue shapes), and E16's
// status half: `label.delete` and `status.delete` raced with `issue.update`s on a model of
// Postgres row locks (READ COMMITTED: writes show at commit, a lock waits for a conflicting holder
// until it commits). A fast-check scheduler picks which transaction moves at every read and lock.
// The rules are the real ones (`deleteLabel`, `deleteStatus`, `updateIssue`); the accesses below
// give them the lock modes their Postgres accesses take:
// - `label.delete`: team row FOR NO KEY UPDATE → label row FOR UPDATE → the issues carrying the
//   label, FOR UPDATE in ascending id (a row waited for is checked again, so one that lost the
//   label meanwhile is skipped), `array_remove` computed per row.
// - `status.delete`: team row FOR NO KEY UPDATE → status row FOR UPDATE → the issue count (no lock).
// - `issue.update`: FOR KEY SHARE on a new status and newly added labels → the issue FOR UPDATE →
//   the implicit FOR KEY SHARE on the team row, which the `IssueHistory` insert's `team_id`
//   foreign key takes (SPEC-022 §5). Before PLAN-022 S1 the writers took the team row FOR UPDATE,
//   which conflicts with that key share: a cycle the model could not see while the edit took no
//   team lock (the first test below pins the cycle and its fix).
// Label race, whatever the interleaving: nothing deadlocks (a wait-for cycle fails the run), the
// delete commits, an edit adding the label either commits first (and the cascade rewrites its
// issue) or fails with "That label was deleted. Choose another label.", a concurrent edit of
// another label on an issue the cascade rewrites keeps its label, and no issue references the
// deleted label. Status race: the edit into the status commits first and the delete is refused
// for its issue, or the delete commits and the edit is CONFLICT; never both.
import { randomUUID } from 'node:crypto';
import {
  countStatusIssues,
  lifecycleOf,
  lifecycleRefusal,
  lockRefusal,
  type IssueLockMode,
} from '@surface/domain';
import fc from 'fast-check';
import { propertyParameters } from '@surface/config/properties';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  LABEL_GONE,
  STATUS_GONE,
  updateIssue,
  type IssueAccess,
  type IssueRow,
  type LabelRow,
} from '../src/handlers/issues/core.js';
import { deleteLabel, type LabelAccess } from '../src/handlers/labels/core.js';
import {
  deleteStatus,
  type StatusRow,
  type WorkflowAccess,
} from '../src/handlers/statuses/core.js';
import type { Repo } from '../src/sync/repo.js';
import { ADA_ACTOR, memoryIssues, NOW } from './support/memory-issues.js';

type Mode = 'keyShare' | 'share' | 'noKeyUpdate' | 'update';

class Deadlock extends Error {}

/**
 * Postgres' row-level lock conflict table (the explicit locking chapter): FOR KEY SHARE conflicts
 * only with FOR UPDATE; FOR SHARE with FOR NO KEY UPDATE and FOR UPDATE; FOR NO KEY UPDATE with
 * FOR SHARE, itself and FOR UPDATE; FOR UPDATE with all four.
 */
const CONFLICTS: Record<Mode, readonly Mode[]> = {
  keyShare: ['update'],
  share: ['noKeyUpdate', 'update'],
  noKeyUpdate: ['share', 'noKeyUpdate', 'update'],
  update: ['keyShare', 'share', 'noKeyUpdate', 'update'],
};

const conflicts = (a: Mode, b: Mode): boolean => CONFLICTS[a].includes(b);

/** Row locks as Postgres takes them for these modes. */
class Locks {
  /** A transaction keeps every mode it took on a row: FOR SHARE then FOR NO KEY UPDATE is both. */
  readonly #held = new Map<string, Map<number, Set<Mode>>>();
  readonly #waiting = new Map<number, string>();
  readonly #wakers = new Set<() => void>();

  #blockers(tx: number, row: string, mode: Mode): number[] {
    const holders = this.#held.get(row) ?? new Map<number, Set<Mode>>();
    return [...holders].flatMap(([other, held]) =>
      other !== tx && [...held].some((h) => conflicts(mode, h)) ? [other] : [],
    );
  }

  /** Whether `from` waits, directly or through others, on `to`. */
  #reaches(from: number, to: number, seen = new Set<number>()): boolean {
    const row = this.#waiting.get(from);
    if (row === undefined || seen.has(from)) return false;
    seen.add(from);
    const holders = [...(this.#held.get(row)?.keys() ?? [])].filter((h) => h !== from);
    return holders.some((h) => h === to || this.#reaches(h, to, seen));
  }

  async acquire(tx: number, row: string, mode: Mode): Promise<void> {
    for (;;) {
      const blockers = this.#blockers(tx, row, mode);
      if (blockers.length === 0) break;
      this.#waiting.set(tx, row);
      if (blockers.some((b) => b === tx || this.#reaches(b, tx))) {
        this.#waiting.delete(tx);
        throw new Deadlock(`deadlock: tx ${tx} waits for ${row}`);
      }
      await new Promise<void>((resolve) => this.#wakers.add(resolve));
    }
    this.#waiting.delete(tx);
    const holders = this.#held.get(row) ?? new Map<number, Set<Mode>>();
    holders.set(tx, (holders.get(tx) ?? new Set<Mode>()).add(mode));
    this.#held.set(row, holders);
  }

  release(tx: number): void {
    for (const holders of this.#held.values()) holders.delete(tx);
    const wakers = [...this.#wakers];
    this.#wakers.clear();
    for (const wake of wakers) wake();
  }
}

describe('the lock model (PLAN-022 S1, SPEC-022 §5)', () => {
  /** An edit holds issue X, a writer holds the team row, the writer waits for X, the edit inserts history. */
  async function cycle(teamMode: Mode): Promise<'deadlock' | 'finished'> {
    const locks = new Locks();
    await locks.acquire(1, 'issue:X', 'update');
    await locks.acquire(2, 'team:T', teamMode);
    const writer = locks.acquire(2, 'issue:X', 'update').catch((error: unknown) => error);
    await settle();
    try {
      // The history insert's team_id foreign key.
      await Promise.race([locks.acquire(1, 'team:T', 'keyShare'), writer.then(() => undefined)]);
    } catch (error) {
      if (error instanceof Deadlock) return 'deadlock';
      throw error;
    } finally {
      locks.release(1);
    }
    const settled = await writer;
    locks.release(2);
    return settled instanceof Deadlock ? 'deadlock' : 'finished';
  }

  it('finds the cycle when a writer takes the team row FOR UPDATE', async () => {
    expect(await cycle('update')).toBe('deadlock');
  });

  it('finds no cycle when the writer takes the team row FOR NO KEY UPDATE', async () => {
    expect(await cycle('noKeyUpdate')).toBe('finished');
  });

  /**
   * `repo.update('Team', …)` runs `SELECT … FOR UPDATE` after the handler's `FOR NO KEY UPDATE`
   * (`sync/repo.ts` `change()`), so a team writer raises its lock while an edit may hold the team
   * row's `FOR KEY SHARE` (its history insert's foreign key). The writer then waits for that edit.
   * It is safe when the edit never waits for the writer: these are the two shapes that would not be.
   */
  async function raise(waitsFor: (locks: Locks, tx: number) => Promise<void>) {
    const locks = new Locks();
    // The edit (tx 1) holds the team row's key share; the writer (tx 2) holds NO KEY UPDATE.
    await locks.acquire(1, 'team:T', 'keyShare');
    await locks.acquire(2, 'team:T', 'noKeyUpdate');
    // `setDefaultStatus` also holds the status `FOR KEY SHARE` (a re-read, SPEC-010 §4.4).
    await locks.acquire(2, 'status:S', 'keyShare');
    const raised = locks.acquire(2, 'team:T', 'update').catch((error: unknown) => error);
    await settle();
    let edit: 'deadlock' | 'finished' = 'finished';
    try {
      await Promise.race([waitsFor(locks, 1), raised.then(() => undefined)]);
    } catch (error) {
      if (!(error instanceof Deadlock)) throw error;
      edit = 'deadlock';
    }
    locks.release(1);
    const writer = await raised;
    locks.release(2);
    return { edit, writer: writer instanceof Deadlock ? 'deadlock' : 'finished' };
  }

  it('lets a writer raise its team lock to FOR UPDATE when the edit then needs only a key share of a status the writer re-read', async () => {
    const result = await raise((locks, tx) => locks.acquire(tx, 'status:S', 'keyShare'));
    expect(result).toEqual({ edit: 'finished', writer: 'finished' });
  });

  it('deadlocks if a transaction holding the team key share then asked for FOR SHARE on that team (no path does)', async () => {
    // `issue.create` and the auto jobs take the team FOR SHARE before anything else, so the
    // key share a history insert takes always comes after it, never before.
    const result = await raise((locks, tx) => locks.acquire(tx, 'team:T', 'share'));
    expect(result.edit === 'deadlock' || result.writer === 'deadlock').toBe(true);
  });

  it('deadlocks if a transaction holding the team key share then asked for FOR UPDATE on a status the writer holds (no path does)', async () => {
    // Status writers take the team row first; an edit takes only key shares of a status.
    const locks = new Locks();
    await locks.acquire(1, 'team:T', 'keyShare');
    await locks.acquire(2, 'team:T', 'noKeyUpdate');
    await locks.acquire(2, 'status:S', 'update');
    const raised = locks.acquire(2, 'team:T', 'update').catch((error: unknown) => error);
    await settle();
    const edit = locks.acquire(1, 'status:S', 'keyShare').catch((error: unknown) => error);
    await settle();
    const outcomes = await Promise.race([raised, edit]);
    expect(outcomes).toBeInstanceOf(Deadlock);
    locks.release(1);
    locks.release(2);
  });

  it('finishes when SHARE comes first and the key share after, as issue.create takes them', async () => {
    const locks = new Locks();
    await locks.acquire(1, 'team:T', 'share');
    await locks.acquire(1, 'team:T', 'keyShare');
    const writer = locks.acquire(2, 'team:T', 'noKeyUpdate');
    await settle();
    locks.release(1);
    await writer;
    await locks.acquire(2, 'team:T', 'update');
    locks.release(2);
  });

  it('still serialises two writers of the same team row', async () => {
    const locks = new Locks();
    await locks.acquire(1, 'team:T', 'noKeyUpdate');
    let second = false;
    const waiting = locks.acquire(2, 'team:T', 'noKeyUpdate').then(() => (second = true));
    await settle();
    expect(second).toBe(false);
    locks.release(1);
    await waiting;
    expect(second).toBe(true);
  });
});

/** One race: a label L, three issues, and the transactions' shared committed state. */
function world(step: () => Promise<void>) {
  const m = memoryIssues();
  const L = m.addLabel({ name: 'Flaky', teamId: m.eng.id });
  const M = m.addLabel({ name: 'Frontend', teamId: m.eng.id });
  const issue = (labelIds: string[], extra: Partial<IssueRow> = {}): IssueRow => {
    const row: IssueRow = {
      id: randomUUID(),
      teamId: m.eng.id,
      number: m.issues.size + 1,
      title: 'An issue',
      statusId: m.eng.defaultStatusId,
      priority: 0,
      assigneeId: null,
      creatorId: randomUUID(),
      labelIds,
      estimate: null,
      dueDate: null,
      sortOrder: `a${m.issues.size}`,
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
      syncGroups: [`team:${m.eng.id}`],
      createdAt: NOW,
      updatedAt: NOW,
      ...extra,
    };
    m.issues.set(row.id, row);
    return row;
  };
  // Already carries L; edited concurrently to add M (its labels are rewritten by both).
  const tagged = issue([L.id]);
  // Gets L from a concurrent edit.
  const plain = issue([]);
  // Archived, with L: the cascade rewrites it anyway.
  const archived = issue([L.id], { archivedAt: NOW });

  const locks = new Locks();
  let nextTx = 0;

  /** Runs `body` as one transaction: its writes show at commit; its locks go at the end. */
  async function transaction<T>(
    body: (tx: number, pending: (() => void)[]) => Promise<T>,
  ): Promise<T> {
    const tx = ++nextTx;
    const pending: (() => void)[] = [];
    try {
      const result = await body(tx, pending);
      for (const write of pending) write();
      return result;
    } finally {
      locks.release(tx);
    }
  }

  function issueAccess(tx: number): IssueAccess {
    const locked = async (row: string, mode: Mode) => {
      await step();
      await locks.acquire(tx, row, mode);
    };
    return {
      // Content, history names and the latest entry (PLAN-011 S6) are plain reads: no lock.
      ...m.ctx.access,
      shareTeam: async (teamId) => {
        await locked(`team:${teamId}`, 'keyShare');
        return teamId === m.eng.id ? m.eng : undefined;
      },
      readTeam: async (teamId) => {
        await step();
        return teamId === m.eng.id ? m.eng : undefined;
      },
      shareStatus: () => Promise.reject(new Error('no status changes here')),
      async shareLabels(ids) {
        const rows: LabelRow[] = [];
        for (const id of ids) {
          await locked(`label:${id}`, 'keyShare');
          const row = m.labels.get(id);
          if (row) rows.push(row);
        }
        return rows;
      },
      readLabels: async (ids) => {
        await step();
        return ids.flatMap((id) => m.labels.get(id) ?? []);
      },
      statusCategory: () => Promise.resolve(undefined),
      position: () => Promise.reject(new Error('no creates here')),
      async lockIssue(issueId, mode: IssueLockMode) {
        await locked(`issue:${issueId}`, 'update');
        const row = m.issues.get(issueId);
        if (!row) throw new Error('no such issue');
        const state = lifecycleOf(row);
        const refused = lockRefusal(mode, state);
        if (refused) throw new SurfaceError('CONFLICT', lifecycleRefusal('ENG-1', refused));
        return { ...row, state };
      },
    };
  }

  function edit(issueId: string, addLabelIds: string[]) {
    return transaction((tx, pending) => {
      const repo = {
        update(model: string, id: string, patch: Partial<IssueRow>) {
          if (model !== 'Issue') throw new Error(`unexpected update of ${model}`);
          pending.push(() => {
            const row = m.issues.get(id);
            if (row) m.issues.set(id, { ...row, ...patch, updatedAt: NOW });
          });
          return Promise.resolve({ ...m.issues.get(id), ...patch });
        },
        // The `updated` history entry (PLAN-011 S6): its `team_id` foreign key takes FOR KEY SHARE
        // on the team row, after the issue lock (SPEC-022 §5).
        async insert(_model: string, row: object) {
          await step();
          await locks.acquire(tx, `team:${m.eng.id}`, 'keyShare');
          return row;
        },
      } as unknown as Repo;
      return updateIssue(
        {
          access: issueAccess(tx),
          assertOverwrite: () => undefined,
          repo,
          emit: () => undefined,
          now: NOW,
          actor: ADA_ACTOR,
          order: m.ctx.order,
          warn: m.ctx.warn,
        },
        { issueId, teamId: m.eng.id, addLabelIds, removeLabelIds: [] },
      );
    });
  }

  function deleteL() {
    return transaction(async (tx, pending) => {
      const locked = async (row: string, mode: Mode) => {
        await step();
        await locks.acquire(tx, row, mode);
      };
      const access: LabelAccess = {
        lockWorkspace: () => locked('workspace', 'update'),
        async lockTeam(teamId) {
          await locked(`team:${teamId}`, 'noKeyUpdate');
          return teamId === m.eng.id ? { id: teamId, key: 'ENG' } : undefined;
        },
        async scopeLabels(teamId) {
          await step();
          return [...m.labels.values()].filter((l) => l.teamId === teamId);
        },
        async lockLabel(id) {
          await locked(`label:${id}`, 'update');
          return m.labels.get(id);
        },
        shareLabel: () => Promise.reject(new Error('no group here')),
        async removeFromIssues(labelId) {
          // `removeLabelFromIssues`: SELECT … FOR UPDATE in ascending id over the rows that carry
          // the label now; a row it waited for is checked again (Postgres re-evaluates the
          // condition on the newest version), then `array_remove` runs on the locked row.
          await step();
          const found = [...m.issues.values()]
            .filter((row) => row.labelIds.includes(labelId))
            .map((row) => row.id)
            .sort();
          const ids: string[] = [];
          for (const id of found) {
            await locked(`issue:${id}`, 'update');
            if (m.issues.get(id)?.labelIds.includes(labelId) !== true) continue;
            ids.push(id);
            pending.push(() => {
              const row = m.issues.get(id);
              if (row) {
                m.issues.set(id, { ...row, labelIds: row.labelIds.filter((l) => l !== labelId) });
              }
            });
          }
          return ids;
        },
        visibleIssueCount: (ids) => Promise.resolve(ids.length),
      };
      const repo = {
        // SPEC-021 §4.5: favorites and label-page displays of the label. No edit here locks
        // those rows, so this is only another point where the race can switch transactions.
        async deleteWhere(model: string, field: string, ids: readonly string[]) {
          if ((model !== 'Favorite' && model !== 'ViewPreference') || field !== 'labelId') {
            throw new Error(`unexpected deleteWhere(${model}, ${field})`);
          }
          expect(ids).toEqual([L.id]);
          await step();
          return [];
        },
        purge(model: string, id: string) {
          if (model !== 'Label') throw new Error(`unexpected purge of ${model}`);
          pending.push(() => m.labels.delete(id));
          return Promise.resolve();
        },
      } as unknown as Repo;
      return deleteLabel(access, repo, { label: { id: L.id, teamId: L.teamId } });
    });
  }

  return { m, L, M, tagged, plain, archived, edit, deleteL };
}

/** Lets every transaction that can move ask for its next step. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

describe('label.delete raced with issue.update (§4.4, AC-19 label race, AC-10)', () => {
  it('never deadlocks and never leaves an issue with the deleted label', async () => {
    let addedFirst = 0;
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.boolean(), async (s, editsFirst) => {
        const w = world(() => s.schedule(Promise.resolve()).then(() => undefined));
        const outcomes = new Map<string, Outcome>();
        const track = (name: string, run: () => Promise<unknown>) =>
          void run().then(
            (value) => outcomes.set(name, { ok: true, value }),
            (error: unknown) => outcomes.set(name, { ok: false, error }),
          );
        const runs: [string, () => Promise<unknown>][] = [
          ['addL', () => w.edit(w.plain.id, [w.L.id])],
          ['addM', () => w.edit(w.tagged.id, [w.M.id])],
          ['delete', () => w.deleteL()],
        ];
        // Which one is queued first matters only for the scheduler's first pick.
        for (const [name, run] of editsFirst ? runs : [...runs].reverse()) track(name, run);
        for (;;) {
          await settle();
          if (s.count() === 0) break;
          await s.waitNext(1);
        }
        await settle();

        // Every transaction ended: none waits forever, and no wait-for cycle was found.
        expect([...outcomes.keys()].sort(), JSON.stringify(s.report())).toEqual([
          'addL',
          'addM',
          'delete',
        ]);
        for (const outcome of outcomes.values()) {
          if (!outcome.ok) expect(outcome.error).not.toBeInstanceOf(Deadlock);
        }
        const del = outcomes.get('delete');
        expect(del?.ok, JSON.stringify(s.report())).toBe(true);
        expect(w.m.labels.has(w.L.id)).toBe(false);
        // No issue references the deleted label, archived ones included.
        for (const row of w.m.issues.values()) expect(row.labelIds).not.toContain(w.L.id);
        // The other label added meanwhile stays (array_remove on the locked row).
        expect(outcomes.get('addM')?.ok, JSON.stringify(s.report())).toBe(true);
        expect(w.m.issues.get(w.tagged.id)?.labelIds).toEqual([w.M.id]);
        expect(w.m.issues.get(w.archived.id)?.archivedAt).toEqual(NOW);

        const addL = outcomes.get('addL');
        const removed = del?.ok === true ? (del.value as { removedFromIssues: number }) : undefined;
        if (addL?.ok === true) {
          // The edit committed first: the cascade found and rewrote its issue too.
          addedFirst++;
          expect(removed?.removedFromIssues).toBe(3);
        } else {
          refused++;
          expect(addL?.ok === false && addL.error).toBeInstanceOf(SurfaceError);
          expect(addL?.ok === false && addL.error).toMatchObject({
            code: 'CONFLICT',
            message: LABEL_GONE,
          });
          expect(removed?.removedFromIssues).toBe(2);
          expect(w.m.issues.get(w.plain.id)?.labelIds).toEqual([]);
        }
      }),
      propertyParameters({ seed: 20261116, numRuns: 300 }),
    );
    // Both orders happen across the runs.
    expect(addedFirst).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });
});

/** One status race: "In Review" (not the default, not alone in Started) and one issue in Todo. */
function statusWorld(step: () => Promise<void>) {
  const m = memoryIssues();
  const review = m.status(m.eng, 'In Review');
  const todo = m.status(m.eng, 'Todo');
  const issue: IssueRow = {
    id: randomUUID(),
    teamId: m.eng.id,
    number: 1,
    title: 'An issue',
    statusId: todo.id,
    priority: 0,
    assigneeId: null,
    creatorId: randomUUID(),
    labelIds: [],
    estimate: null,
    dueDate: null,
    sortOrder: 'a0',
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
    syncGroups: [`team:${m.eng.id}`],
    createdAt: NOW,
    updatedAt: NOW,
  };
  m.issues.set(issue.id, issue);
  const locks = new Locks();
  let nextTx = 0;

  async function transaction<T>(
    body: (tx: number, pending: (() => void)[]) => Promise<T>,
  ): Promise<T> {
    const tx = ++nextTx;
    const pending: (() => void)[] = [];
    try {
      const result = await body(tx, pending);
      for (const write of pending) write();
      return result;
    } finally {
      locks.release(tx);
    }
  }

  const statusRow = (id: string): StatusRow | undefined => {
    const found = m.statuses.get(id);
    return (
      found && {
        ...found,
        color: 'gray',
        description: null,
        position: 'a0',
        archivedAt: null,
        syncGroups: ['workspace'],
        createdAt: NOW,
        updatedAt: NOW,
      }
    );
  };

  /** `issue.update` moving the issue into In Review. */
  function moveIn() {
    return transaction((tx, pending) => {
      const locked = async (row: string, mode: Mode) => {
        await step();
        await locks.acquire(tx, row, mode);
      };
      const access: IssueAccess = {
        ...m.ctx.access,
        shareTeam: () => Promise.reject(new Error('no creates here')),
        readTeam: async (teamId) => {
          await step();
          return teamId === m.eng.id ? m.eng : undefined;
        },
        async shareStatus(statusId) {
          await locked(`status:${statusId}`, 'keyShare');
          const found = m.statuses.get(statusId);
          return found && { id: found.id, teamId: found.teamId, category: found.category };
        },
        shareLabels: () => Promise.resolve([]),
        readLabels: () => Promise.resolve([]),
        statusCategory: (statusId) => Promise.resolve(m.statuses.get(statusId)?.category),
        position: () => Promise.reject(new Error('no creates here')),
        async lockIssue(issueId, mode: IssueLockMode) {
          await locked(`issue:${issueId}`, 'update');
          const row = m.issues.get(issueId);
          if (!row) throw new Error('no such issue');
          const state = lifecycleOf(row);
          const refused = lockRefusal(mode, state);
          if (refused) throw new SurfaceError('CONFLICT', lifecycleRefusal('ENG-1', refused));
          return { ...row, state };
        },
      };
      const repo = {
        update(model: string, id: string, patch: Partial<IssueRow>) {
          if (model !== 'Issue') throw new Error(`unexpected update of ${model}`);
          pending.push(() => {
            const row = m.issues.get(id);
            if (row) m.issues.set(id, { ...row, ...patch, updatedAt: NOW });
          });
          return Promise.resolve({ ...m.issues.get(id), ...patch });
        },
        // The `updated` history entry (PLAN-011 S6): its `team_id` foreign key takes FOR KEY SHARE
        // on the team row, after the issue lock (SPEC-022 §5).
        async insert(_model: string, row: object) {
          await step();
          await locks.acquire(tx, `team:${m.eng.id}`, 'keyShare');
          return row;
        },
      } as unknown as Repo;
      return updateIssue(
        {
          access,
          assertOverwrite: () => undefined,
          repo,
          emit: () => undefined,
          now: NOW,
          actor: ADA_ACTOR,
          order: m.ctx.order,
          warn: m.ctx.warn,
        },
        {
          issueId: issue.id,
          teamId: m.eng.id,
          statusId: review.id,
          statusRef: 'In Review',
          addLabelIds: [],
          removeLabelIds: [],
        },
      );
    });
  }

  /** `status.delete` of In Review. */
  function deleteReview() {
    return transaction(async (tx, pending) => {
      const locked = async (row: string, mode: Mode) => {
        await step();
        await locks.acquire(tx, row, mode);
      };
      const access: WorkflowAccess = {
        async lockTeam(teamId) {
          await locked(`team:${teamId}`, 'noKeyUpdate');
          return teamId === m.eng.id
            ? {
                id: m.eng.id,
                key: m.eng.key,
                defaultStatusId: m.eng.defaultStatusId,
                autoCloseStatusId: null,
              }
            : undefined;
        },
        async statuses(teamId) {
          await step();
          return [...m.statuses.keys()]
            .flatMap((id) => statusRow(id) ?? [])
            .filter((row) => row.teamId === teamId);
        },
        async lockStatus(statusId) {
          await locked(`status:${statusId}`, 'update');
          return statusRow(statusId);
        },
        shareStatus: () => Promise.reject(new Error('no anchor here')),
        async issueCounts(statusId) {
          // A plain read of committed rows: no lock (§4.4).
          await step();
          return countStatusIssues([...m.issues.values()], statusId);
        },
      };
      const repo = {
        purge(model: string, id: string) {
          if (model !== 'WorkflowStatus') throw new Error(`unexpected purge of ${model}`);
          pending.push(() => m.statuses.delete(id));
          return Promise.resolve();
        },
      } as unknown as Repo;
      return deleteStatus(access, repo, {
        teamRef: 'ENG',
        team: { id: m.eng.id, key: m.eng.key },
        statusId: review.id,
      });
    });
  }

  return { m, review, issue, moveIn, deleteReview };
}

const now = () => Promise.resolve();
const outcome = (run: () => Promise<unknown>): Promise<Outcome> =>
  run().then(
    (value): Outcome => ({ ok: true, value }),
    (error: unknown): Outcome => ({ ok: false, error }),
  );

describe('status.delete raced with issue.update into the same status (E16, §4.4)', () => {
  it('when the edit commits first, the delete is refused for its issue and the status stays', async () => {
    const w = statusWorld(now);
    expect(await outcome(() => w.moveIn())).toMatchObject({ ok: true });
    const deleted = await outcome(() => w.deleteReview());
    expect(deleted).toMatchObject({
      ok: false,
      error: {
        code: 'CONFLICT',
        message:
          'Can\'t delete the "In Review" status. It has 1 issue. Move it to another status first.',
      },
    });
    expect(w.m.statuses.has(w.review.id)).toBe(true);
    expect(w.m.issues.get(w.issue.id)?.statusId).toBe(w.review.id);
  });

  it('when the delete commits first, the edit is CONFLICT and the issue keeps its status', async () => {
    const w = statusWorld(now);
    expect(await outcome(() => w.deleteReview())).toMatchObject({ ok: true });
    const moved = await outcome(() => w.moveIn());
    expect(moved).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: STATUS_GONE } });
    expect(w.m.statuses.has(w.review.id)).toBe(false);
    expect(w.m.issues.get(w.issue.id)?.statusId).not.toBe(w.review.id);
  });

  it('interleaved anyhow, exactly one of them commits and no issue is left on a deleted status', async () => {
    let editFirst = 0;
    let deleteFirst = 0;
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.boolean(), async (s, editQueuedFirst) => {
        const w = statusWorld(() => s.schedule(Promise.resolve()).then(() => undefined));
        const outcomes = new Map<string, Outcome>();
        const runs: [string, () => Promise<unknown>][] = [
          ['edit', () => w.moveIn()],
          ['delete', () => w.deleteReview()],
        ];
        for (const [name, run] of editQueuedFirst ? runs : [...runs].reverse()) {
          void outcome(run).then((result) => outcomes.set(name, result));
        }
        for (;;) {
          await settle();
          if (s.count() === 0) break;
          await s.waitNext(1);
        }
        await settle();
        const report = JSON.stringify(s.report());
        const edit = outcomes.get('edit');
        const del = outcomes.get('delete');
        expect(edit, report).toBeDefined();
        expect(del, report).toBeDefined();
        for (const result of [edit, del]) {
          if (result?.ok === false) {
            expect(result.error, report).not.toBeInstanceOf(Deadlock);
            expect(result.error, report).toMatchObject({ code: 'CONFLICT' });
          }
        }
        expect(edit?.ok !== del?.ok, report).toBe(true);
        if (edit?.ok === true) editFirst++;
        else deleteFirst++;
        const statusId = w.m.issues.get(w.issue.id)?.statusId ?? '';
        expect(w.m.statuses.has(statusId), report).toBe(true);
      }),
      propertyParameters({ seed: 20261116, numRuns: 200 }),
    );
    expect(editFirst).toBeGreaterThan(0);
    expect(deleteFirst).toBeGreaterThan(0);
  });
});
