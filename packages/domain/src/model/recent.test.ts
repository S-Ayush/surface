import { describe, expect, it } from 'vitest';
import { RECENT_COMMAND_LIMIT, RECENT_ITEM_LIMIT, recentOverflow } from './recent.js';

const rows = (count: number, target: string) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${target}-${String(i).padStart(3, '0')}`,
    target,
    openedAt: new Date(1_000 + i),
  }));

describe('recentOverflow', () => {
  it('deletes nothing at the cap', () => {
    expect(recentOverflow(rows(RECENT_ITEM_LIMIT, 'issue'), 'issue', 'x')).toEqual([]);
  });

  it('deletes the oldest item past the cap, counting issues and people together', () => {
    const all = [
      ...rows(RECENT_ITEM_LIMIT, 'issue'),
      { id: 'p', target: 'user', openedAt: new Date(9_999) },
    ];
    expect(recentOverflow(all, 'user', 'p')).toEqual(['issue-000']);
  });

  it('counts commands apart from items', () => {
    const all = [...rows(RECENT_ITEM_LIMIT, 'issue'), ...rows(RECENT_COMMAND_LIMIT + 1, 'command')];
    expect(recentOverflow(all, 'command', 'x')).toEqual(['command-000']);
  });

  it('never deletes the row just recorded', () => {
    const all = rows(RECENT_ITEM_LIMIT + 1, 'issue');
    expect(recentOverflow(all, 'issue', 'issue-000')).toEqual(['issue-001']);
  });
});
