// PLAN-021 S18 (AC-15): which views a Views page lists, and in what order. NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import { viewListRows, type ViewListRow } from '../src/features/views/views-list.js';

const view = (id: string, name: string, more: Partial<ViewListRow> = {}): ViewListRow => ({
  id,
  name,
  icon: null,
  color: null,
  scope: 'team',
  teamId: 't1',
  ...more,
});

describe('viewListRows', () => {
  it('sorts by name without regard to case or accents, then by id', () => {
    const rows = viewListRows(
      [view('2', 'bugs'), view('3', 'Étude'), view('1', 'bugs'), view('4', 'Zed')],
      null,
    );
    expect(rows.map((row) => row.id)).toEqual(['1', '2', '3', '4']);
  });

  it("lists only that team's views on a team's page", () => {
    const rows = viewListRows(
      [
        view('1', 'a'),
        view('2', 'b', { teamId: 't2' }),
        view('3', 'c', { scope: 'personal', teamId: null }),
      ],
      't1',
    );
    expect(rows.map((row) => row.id)).toEqual(['1']);
  });
});
