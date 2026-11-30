// A small workspace for the pre-filled URL tests (SPEC-023 §3.9): a public team ENG, a private
// team SEC, and the people, statuses and labels of both.
import type { PrefillStore } from './prefill.js';

const SCALE = { scale: 'linear', extended: false, allowZero: false } as const;

export const ME = 'u-me';

/** What a user who is not in SEC sees: SEC's rows never reach the replica. */
export const WORKSPACE: PrefillStore = {
  me: ME,
  defaultTeamId: 't-eng',
  teams: [{ id: 't-eng', key: 'ENG', private: false, estimate: SCALE }],
  members: {},
  statuses: [
    { id: 's-todo', teamId: 't-eng', name: 'Todo', category: 'unstarted' },
    { id: 's-prog', teamId: 't-eng', name: 'In Progress', category: 'started' },
    { id: 's-triage', teamId: 't-eng', name: 'Triage', category: 'triage' },
  ],
  labels: [
    { id: 'l-bug', teamId: 't-eng', name: 'Bug', archived: false, isGroup: false },
    { id: 'l-ws', teamId: null, name: 'Customer', archived: false, isGroup: false },
    { id: 'l-old', teamId: 't-eng', name: 'Old', archived: true, isGroup: false },
    { id: 'l-grp', teamId: 't-eng', name: 'Area', archived: false, isGroup: true },
  ],
  users: [
    { id: ME, name: 'Ada Lovelace', displayName: 'ada', active: true },
    { id: 'u-bob', name: 'Bob Stone', displayName: 'bob', active: true },
    { id: 'u-gone', name: 'Gone Person', displayName: 'gone', active: false },
  ],
};

/** The same workspace seen by a member of the private team SEC (with its own rows). */
export const WITH_PRIVATE: PrefillStore = {
  ...WORKSPACE,
  teams: [...WORKSPACE.teams, { id: 't-sec', key: 'SEC', private: true, estimate: SCALE }],
  members: { 't-sec': [ME, 'u-bob'] },
  statuses: [
    ...WORKSPACE.statuses,
    { id: 's-sec-x', teamId: 't-sec', name: 'Investigating', category: 'started' },
  ],
  labels: [
    ...WORKSPACE.labels,
    { id: 'l-sec', teamId: 't-sec', name: 'Embargo', archived: false, isGroup: false },
  ],
};
