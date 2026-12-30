// SPEC-033 §5.2, AC-5: making a private project public needs confirmation.
import { describe, expect, it } from 'vitest';
import { makePublicChanges, teamChanges } from './team-change.js';

const teams = [
  { id: 'sec', name: 'Security', isPrivate: true },
  { id: 'eng', name: 'Engineering', isPrivate: false },
  { id: 'des', name: 'Design', isPrivate: false },
];
const sent = (changes: ReturnType<typeof teamChanges>['now']) =>
  changes.map((c) => [c.op.name, c.input]);

describe('changing a project’s teams', () => {
  const secret = { id: 'p', teamIds: ['sec'], isPrivate: true, teams };

  it('sends nothing for a public team until it is confirmed, then with confirmPublic', () => {
    const change = teamChanges(secret, ['sec', 'eng']);
    expect(change.now).toEqual([]);
    expect(change.confirm.map((t) => t.id)).toEqual(['eng']);
    expect(sent(makePublicChanges('p', change.confirm))).toEqual([
      ['project.addTeam', { project: 'p', team: 'eng', confirmPublic: true }],
    ]);
  });

  it('adds and removes at once in a project that is already public', () => {
    const open = { id: 'p', teamIds: ['eng'], isPrivate: false, teams };
    const change = teamChanges(open, ['des']);
    expect(change.confirm).toEqual([]);
    expect(sent(change.now)).toEqual([
      ['project.addTeam', { project: 'p', team: 'des' }],
      ['project.removeTeam', { project: 'p', team: 'eng' }],
    ]);
  });
});
