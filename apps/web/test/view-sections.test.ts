// SPEC-021 §3.5 (PLAN-021 S18): the sections of /views.
import { describe, expect, it } from 'vitest';
import { viewSections, type ViewListRow } from '../src/features/views/views-list.js';

const row = (
  id: string,
  scope: ViewListRow['scope'],
  teamId: string | null = null,
): ViewListRow => ({
  id,
  name: id,
  icon: null,
  color: null,
  scope,
  teamId,
});

const teams = new Map([
  ['des', { name: 'Design', mine: false }],
  ['eng', { name: 'Engineering', mine: true }],
  ['ops', { name: 'Operations', mine: false }],
]);

describe('the sections of the views page', () => {
  it('orders workspace, the own teams before other teams, then personal views', () => {
    const sections = viewSections(
      [
        row('p', 'personal'),
        row('d', 'team', 'des'),
        row('e', 'team', 'eng'),
        row('w', 'workspace'),
      ],
      teams,
    );
    expect(sections.map((section) => section.title)).toEqual([
      'Workspace views',
      'Engineering views',
      'Design views',
      'Your views',
    ]);
  });

  it('keeps the own teams in the order given, which is the sidebar’s', () => {
    const order = new Map([
      ['ops', { name: 'Operations', mine: true }],
      ['eng', { name: 'Engineering', mine: true }],
    ]);
    const sections = viewSections([row('e', 'team', 'eng'), row('o', 'team', 'ops')], order);
    expect(sections.map((section) => section.title)).toEqual([
      'Operations views',
      'Engineering views',
    ]);
  });

  it('sorts a section by name and leaves empty sections out', () => {
    const sections = viewSections([row('b', 'workspace'), row('a', 'workspace')], teams);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.rows.map((view) => view.name)).toEqual(['a', 'b']);
  });

  it('has no section without views', () => {
    expect(viewSections([], teams)).toEqual([]);
  });
});
