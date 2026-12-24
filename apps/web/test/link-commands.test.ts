// SPEC-030 §3 and §5.2 (PLAN-030): "Set parent…" lists what can be a parent (not the issue or its
// descendants, not a private team's other issues), the relation pages send `relation.create`, and
// "Move to team…" asks the issue page to review the move. The pool and the store are fakes.
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import type { CommandContext } from '../src/command-menu/model.js';
import { descendantsOf, LINK_PROPERTY_COMMANDS } from '../src/features/planning/link-commands.js';
import { ancestorLinks, liveSubIssueCount } from '../src/features/planning/planning-data.js';
import { planningRequests } from '../src/features/planning/planning-request.js';

type Row = Record<string, unknown> & { id: string };

const issue = (id: string, number: number, teamId: string, parentId: string | null): Row => ({
  id,
  number,
  teamId,
  parentId,
  title: `Issue ${String(number)}`,
  statusId: 's1',
  priority: 0,
  assigneeId: null,
  labelIds: [],
  estimate: null,
  dueDate: null,
  projectId: null,
  cycleId: null,
  archivedAt: null,
  deletedAt: null,
  updatedAt: `2026-12-0${String(number)}T00:00:00.000Z`,
});
const team = (id: string, key: string, isPrivate: boolean): Row => ({
  id,
  key,
  name: `Team ${key}`,
  private: isPrivate,
});

const tables: Record<string, readonly Row[]> = {
  Team: [team('eng', 'ENG', false), team('sec', 'SEC', true), team('ops', 'OPS', false)],
  WorkflowStatus: [{ id: 's1', name: 'Todo', category: 'unstarted' }],
  Issue: [
    issue('i1', 1, 'eng', null),
    issue('i2', 2, 'eng', 'i1'),
    issue('i3', 3, 'eng', 'i2'),
    issue('i4', 4, 'eng', null),
    issue('i5', 5, 'sec', null),
    issue('i6', 6, 'ops', null),
  ],
};
const rows = (model: { name: string }) => tables[model.name] ?? [];
const store = {
  pool: {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
  },
  dispatch: () => undefined,
} as unknown as SyncStore;

const ctxOf = (id: string): CommandContext =>
  ({ target: { kind: 'issue', ids: [id], label: 'Issue' }, store }) as unknown as CommandContext;

const page = (commandId: string, id: string) => {
  const command = LINK_PROPERTY_COMMANDS.find((c) => c.id === commandId);
  if (command === undefined || !('picker' in command)) throw new Error(commandId);
  return command.picker(ctxOf(id));
};

describe('descendantsOf', () => {
  it('is the issue and everything under it, at any depth', () => {
    expect([...descendantsOf(store.pool, 'i1')].sort()).toEqual(['i1', 'i2', 'i3']);
    expect([...descendantsOf(store.pool, 'i4')]).toEqual(['i4']);
  });
});

describe('liveSubIssueCount (the delete dialog)', () => {
  it('counts the sub-issues at any depth, not the issue itself', () => {
    expect(liveSubIssueCount(store.pool, 'i1')).toBe(2);
    expect(liveSubIssueCount(store.pool, 'i2')).toBe(1);
    expect(liveSubIssueCount(store.pool, 'i4')).toBe(0);
  });

  it('does not count a sub-issue that is already deleted', () => {
    const rowsOf = tables['Issue'];
    const i3 = rowsOf?.find((row) => row.id === 'i3');
    if (i3 === undefined) throw new Error('i3');
    i3['deletedAt'] = '2026-12-20T00:00:00.000Z';
    try {
      expect(liveSubIssueCount(store.pool, 'i1')).toBe(1);
    } finally {
      i3['deletedAt'] = null;
    }
  });
});

describe('ancestorLinks (the breadcrumb)', () => {
  it('lists the parents above an issue, outermost first', () => {
    expect(ancestorLinks(store.pool, 'i3').map((link) => link.identifier)).toEqual([
      'ENG-1',
      'ENG-2',
    ]);
    expect(ancestorLinks(store.pool, 'i2').map((link) => link.identifier)).toEqual(['ENG-1']);
  });

  it('is empty for a top-level issue', () => {
    expect(ancestorLinks(store.pool, 'i4')).toEqual([]);
  });
});

describe('Set parent…', () => {
  it('leaves out the issue, its descendants and another private team’s issues', () => {
    const ids = page('prop:issue.parent', 'i1')
      .items()
      .map((item) => item.id);
    expect(ids.sort()).toEqual(['i4', 'i6']);
  });

  it('offers "Remove parent" only on an issue that has one', () => {
    const withParent = page('prop:issue.parent', 'i3').items();
    expect(withParent[0]?.title).toBe('Remove parent');
    const without = page('prop:issue.parent', 'i4').items();
    expect(without.some((item) => item.title === 'Remove parent')).toBe(false);
  });

  it('names each choice by identifier and title, so typing ENG-4 finds it', () => {
    const item = page('prop:issue.parent', 'i1')
      .items()
      .find((candidate) => candidate.id === 'i4');
    expect(item?.title).toBe('ENG-4 · Issue 4');
    expect(item?.keywords).toContain('ENG-4');
  });
});

describe('the relation pages', () => {
  it('list every other live issue', () => {
    const ids = page('prop:issue.blocking', 'i4')
      .items()
      .map((item) => item.id);
    expect(ids.sort()).toEqual(['i1', 'i2', 'i3', 'i5', 'i6']);
  });

  it('and the other page commands are bound to their keys', () => {
    const shortcuts = LINK_PROPERTY_COMMANDS.flatMap((c) => (c.shortcut ? [c.shortcut] : []));
    expect(shortcuts).toEqual([
      'issue:set-parent',
      'issue:mark-blocking',
      'issue:mark-related',
      'issue:mark-duplicate',
      'issue:move-team',
    ]);
  });
});

describe('Move to team…', () => {
  it('lists the other teams and asks the issue page to review the chosen move', () => {
    const items = page('prop:issue.moveTeam', 'i1').items();
    expect(items.map((item) => item.id).sort()).toEqual(['ops', 'sec']);
    void items.find((item) => item.id === 'ops')?.run();
    expect(planningRequests.snapshot()).toEqual({
      kind: 'moveTeam',
      issueId: 'i1',
      teamId: 'ops',
    });
    // Only the issue page it is for takes it.
    expect(planningRequests.take('moveTeam', 'other')).toBeUndefined();
    expect(planningRequests.take('moveTeam', 'i1')).toBeDefined();
    expect(planningRequests.snapshot()).toBeUndefined();
  });
});
