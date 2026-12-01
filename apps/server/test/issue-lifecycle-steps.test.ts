// PLAN-022 S11, first commit: the CHARACTERIZATION of `deleteIssue` and `restoreIssue` before they
// are split into plan and apply steps. It pins, in ONE ordered log, what a single `issue.delete`
// and `issue.restore` do today: the lock and its mode first, nothing written for a no-op, the text
// of the conflict, and the write order (the issue's `U` or `V`, the `deleted`/`restored` history,
// restore's attachment relog, then the event). It runs on the in-memory workspace. It was written
// and run against the code as it was before the split, and run again after it with no expectation
// changed.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import { createIssue, type IssueRow } from '../src/handlers/issues/core.js';
import {
  deleteIssue,
  restoreIssue,
  type LifecycleContext,
} from '../src/handlers/issues/lifecycle-core.js';
import { ADA_ID, memoryIssues, NOW, type MemoryIssues } from './support/memory-issues.js';

const EARLIER = new Date('2026-10-01T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
type State = 'live' | 'archived' | 'deleted' | 'archivedAndDeleted';

async function issueIn(
  state: State,
  deletedAt = new Date(NOW.getTime() - 24 * HOUR),
): Promise<{ m: MemoryIssues; issue: IssueRow }> {
  const m = memoryIssues();
  const created = await createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
  });
  const archived = state === 'archived' || state === 'archivedAndDeleted';
  const deleted = state === 'deleted' || state === 'archivedAndDeleted';
  const issue: IssueRow = {
    ...created,
    archivedAt: archived ? EARLIER : null,
    deletedAt: deleted ? deletedAt : null,
    deletedById: deleted ? ADA_ID : null,
    updatedAt: EARLIER,
  };
  m.issues.set(issue.id, issue);
  for (const list of [m.writes, m.events, m.calls, m.lockModes, m.history]) list.length = 0;
  return { m, issue };
}

/** The context with every step appended to one log, in the order it happens. */
function logged(m: MemoryIssues, log: string[], now = NOW): LifecycleContext {
  const base = m.lifecycle({ now });
  const repo = m.repo as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrapped = Object.create(repo) as Record<string, unknown>;
  for (const name of ['update', 'unarchive', 'updateWhere']) {
    const original = repo[name];
    if (typeof original !== 'function') throw new Error(`repo.${name} is missing`);
    wrapped[name] = (...args: unknown[]) => {
      log.push(`repo.${name}`);
      return original.apply(m.repo, args);
    };
  }
  return {
    ...base,
    repo: wrapped as unknown as LifecycleContext['repo'],
    access: {
      ...base.access,
      lockIssue: (id, mode) => {
        log.push(`lock:${mode}`);
        return base.access.lockIssue(id, mode);
      },
      identifier: (issue) => {
        log.push('identifier');
        return base.access.identifier(issue);
      },
      relogRows: (id) => {
        log.push('relogRows');
        return base.access.relogRows(id);
      },
    },
    history: (kind, issue) => {
      log.push(`history:${kind}`);
      return base.history(kind, issue);
    },
    emit: (event) => {
      log.push(`event:${event.type}`);
      base.emit(event);
    },
  };
}

async function refusal(run: Promise<unknown>): Promise<SurfaceError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof SurfaceError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('single issue.delete: the order of its steps', () => {
  it('locks in lifecycle mode, then writes the U, then the history, then the event', async () => {
    const { m, issue } = await issueIn('live');
    const log: string[] = [];
    await deleteIssue(logged(m, log), issue.id);
    expect(log).toEqual([
      'lock:lifecycle',
      'repo.update',
      'history:deleted',
      'event:issue.deleted',
    ]);
  });

  it('only locks for an issue that is already deleted: no write, history or event', async () => {
    for (const state of ['deleted', 'archivedAndDeleted'] as const) {
      const { m, issue } = await issueIn(state);
      const log: string[] = [];
      const result = await deleteIssue(logged(m, log), issue.id);
      expect(log).toEqual(['lock:lifecycle']);
      expect(result.changed).toBe(false);
      expect(result.row).toEqual(issue);
    }
  });

  it('stamps deletedAt with the clock and deletedById with the actor, keeping archivedAt', async () => {
    const { m, issue } = await issueIn('archived');
    const { row } = await deleteIssue(logged(m, []), issue.id);
    expect(row).toMatchObject({ deletedAt: NOW, deletedById: ADA_ID, archivedAt: EARLIER });
  });
});

describe('single issue.restore: the order of its steps', () => {
  it('for an archived issue: lock, V, history, event', async () => {
    const { m, issue } = await issueIn('archived');
    m.attachments.set(issue.id, []);
    const log: string[] = [];
    await restoreIssue(logged(m, log), issue.id);
    expect(log).toEqual([
      'lock:lifecycle',
      'repo.unarchive',
      'relogRows',
      'history:restored',
      'event:issue.restored',
    ]);
  });

  it('for a deleted issue: lock, U, relog read, history, event', async () => {
    const { m, issue } = await issueIn('deleted');
    const log: string[] = [];
    await restoreIssue(logged(m, log), issue.id);
    expect(log).toEqual([
      'lock:lifecycle',
      'repo.update',
      'relogRows',
      'history:restored',
      'event:issue.restored',
    ]);
  });

  it('for both: V then U, then the attachment relog, then one history entry and one event', async () => {
    const { m, issue } = await issueIn('archivedAndDeleted');
    m.attachments.set(issue.id, ['0190f0c0-0000-7000-8000-000000000001']);
    const log: string[] = [];
    await restoreIssue(logged(m, log), issue.id);
    expect(log).toEqual([
      'lock:lifecycle',
      'repo.unarchive',
      'repo.update',
      'relogRows',
      'repo.updateWhere',
      'history:restored',
      'event:issue.restored',
    ]);
  });

  it('only locks for a live issue: no write, no relog read, no history, no event', async () => {
    const { m, issue } = await issueIn('live');
    const log: string[] = [];
    const result = await restoreIssue(logged(m, log), issue.id);
    expect(log).toEqual(['lock:lifecycle']);
    expect(result.changed).toBe(false);
  });

  it('refuses a deleted issue at purgeAfter with the identifier read after the lock and nothing written', async () => {
    const deletedAt = new Date('2026-10-14T09:30:00.000Z');
    const { m, issue } = await issueIn('deleted', deletedAt);
    const log: string[] = [];
    const at = new Date(deletedAt.getTime() + 720 * HOUR);
    const error = await refusal(restoreIssue(logged(m, log, at), issue.id));
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe("ENG-1 was deleted more than 30 days ago and can't be restored.");
    expect(log).toEqual(['lock:lifecycle', 'identifier']);
  });
});
