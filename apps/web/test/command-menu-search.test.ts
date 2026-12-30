// PLAN-023 S13 to S15 and S20: entity rows, prefix modes, the Backspace chain, Recent and
// "Search for …". The pool is a fake.
import type { SyncStore } from '@surface/sync-client';
import { describe, expect, it } from 'vitest';
import { entityOf } from '../src/command-menu/entity.js';
import type { Command } from '../src/command-menu/model.js';
import { readPrefix } from '../src/command-menu/modes.js';
import { menuRows, type MenuRowsInput } from '../src/command-menu/search-rows.js';
import { initialState, keyToAction, reduce, type Row } from '../src/command-menu/state.js';
import { EMPTY_RESULT, type SearchResult } from '../src/search/types.js';

type Data = Record<string, unknown> & { id: string };

function poolOf(tables: Record<string, readonly Data[]>) {
  const rows = (model: { name: string }) => tables[model.name] ?? [];
  return {
    all: (model: { name: string }) => [...rows(model)],
    get: (model: { name: string }, id: string) => rows(model).find((row) => row.id === id),
    findBy: (model: { name: string }, field: string, value: unknown) =>
      rows(model).filter((row) => row[field] === value),
  } as unknown as SyncStore['pool'];
}

const issue = {
  id: 'i1',
  teamId: 'eng',
  statusId: 's',
  number: 1,
  title: 'Login',
  deletedAt: null,
};
const pool = poolOf({
  Team: [{ id: 'eng', key: 'ENG', name: 'Engineering', color: 'teal', $archived: false }],
  Issue: [{ ...issue, priority: 0, assigneeId: null, updatedAt: '2026-12-01T00:00:00.000Z' }],
  WorkflowStatus: [{ id: 's', category: 'started', color: 'blue' }],
  User: [{ id: 'u2', name: 'Grace', displayName: 'grace', email: 'g@x.test', avatarFileId: null }],
  Label: [
    { id: 'l1', name: 'Bug', teamId: null, isGroup: false, color: 'red', $archived: false },
    { id: 'l2', name: 'UI', teamId: 'eng', isGroup: false, color: 'blue', $archived: false },
  ],
  Recent: [
    { id: 'r1', userId: 'me', target: 'issue', issueId: 'i1', openedAt: '2026-12-02T00:00:00Z' },
    { id: 'r2', userId: 'me', target: 'command', commandId: 'c', openedAt: '2026-12-03T00:00:00Z' },
    { id: 'r3', userId: 'me', target: 'issue', issueId: 'gone', openedAt: '2026-12-04T00:00:00Z' },
    { id: 'r4', userId: 'other', target: 'user', targetUserId: 'u2', openedAt: '2026-12-05' },
  ],
});
const entities = { pool, labelTeamKey: 'ENG' };
const command: Command = { id: 'c', title: 'Create issue', section: 'create' };
const search: Command = { id: 'action:search', title: 'Search for', section: 'search' };

const result = (matches: Partial<SearchResult['matches']>): SearchResult => ({
  matches: { ...EMPTY_RESULT.matches, ...matches },
  issueTotal: 0,
});
const hit = (id: string) => ({ id, ranges: [] });

const rows = (input: Partial<MenuRowsInput>) =>
  menuRows({
    commands: [],
    offered: (id) => (id === 'c' ? command : undefined),
    query: '',
    mode: null,
    entities,
    userId: 'me',
    result: EMPTY_RESULT,
    building: false,
    search,
    ...input,
  });
const ids = (list: Row[]) => list.filter((r) => r.kind !== 'header').map((r) => r.id);

describe('search rows in the command menu', () => {
  it('puts results after the commands and "Search for" last', () => {
    const list = rows({
      query: 'lo',
      commands: [
        { section: 'create', items: [{ command, section: 'create', score: 1, indices: [] }] },
      ],
      result: result({ issue: [hit('i1')], user: [hit('u2')], team: [hit('eng')] }),
    });
    expect(ids(list)).toEqual(['c', 'quick:i1', 'people:u2', 'teams:eng', 'action:search']);
  });

  it('never shows a row the replica no longer holds', () => {
    expect(ids(rows({ query: 'x', result: result({ issue: [hit('gone')] }) }))).toEqual([]);
  });

  it('offers no search under two characters and says while it is indexing', () => {
    const list = rows({ query: 'l', building: true });
    expect(list.map((r) => r.id)).toEqual(['section:quick', 'indexing']);
  });

  it('lists what was opened and run, newest first, only for an empty query', () => {
    expect(ids(rows({}))).toEqual(['recent:i1', 'recent:c']);
    expect(ids(rows({ mode: 'issues' }))).toEqual(['recent:i1']);
    expect(ids(rows({ mode: 'people' }))).toEqual([]);
  });

  it('limits a mode to its kind', () => {
    const list = rows({
      query: 'gr',
      mode: 'people',
      result: result({ issue: [hit('i1')], user: [hit('u2')] }),
    });
    expect(ids(list)).toEqual(['people:u2']);
  });

  it('opens a label’s issues on its own team, a workspace label on the current one', () => {
    expect(entityOf(entities, 'label', 'l2')?.path).toMatch(/^\/team\/ENG\/all\?filter=/);
    expect(entityOf(entities, 'label', 'l1')?.path).toMatch(/^\/team\/ENG\/all\?filter=/);
    expect(entityOf({ pool, labelTeamKey: undefined }, 'label', 'l1')?.path).toMatch(
      /^\/my-issues\?filter=/,
    );
  });
});

describe('prefix modes', () => {
  const key = (k: string) => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
  });

  it('reads a letter and a space', () => {
    expect(readPrefix('i want')).toEqual({ mode: 'issues', rest: 'want' });
    expect(readPrefix('U ada')).toEqual({ mode: 'people', rest: 'ada' });
    expect(readPrefix('in')).toBeUndefined();
    expect(readPrefix('p x')).toBeUndefined();
  });

  it('turns the prefix into a mode, and Backspace drops the mode before the context chip', () => {
    let state = reduce(initialState({ chip: true }), { type: 'query', query: 't ' });
    expect(state).toMatchObject({ mode: 'teams', query: '' });
    const first = keyToAction(key('Backspace'), state, [], 'meta');
    expect(first).toEqual({ kind: 'action', action: { type: 'remove-mode' } });
    state = reduce(state, { type: 'remove-mode' });
    expect(keyToAction(key('Backspace'), state, [], 'meta')).toEqual({
      kind: 'action',
      action: { type: 'remove-chip' },
    });
  });
});
