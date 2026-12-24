// PLAN-021 S7a (SPEC-021 §4.4, AC-9, AC-11): the client checks a view against its replica and the
// server against `loadScopeLookups`; for the same visible rows both must give the same problems,
// so a save the client lets through is not refused for a reason it never showed (and the reverse).
// The replica side is a scan over arrays; the server side is the loader fed the rows its SQL
// would return for this actor (the statements themselves are covered in
// `view-scope-lookups.test.ts`, and the group conditions in the Postgres leak tests).
//
// NOT RUN (testing pause). Changes this catches: the loader reading a name or a team by a
// different rule than the replica scan (for example matching a label name only in its first team,
// or keeping a status of a team the actor can't see): an actor-by-actor difference shows up here.
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_VIEW_STATE,
  viewScopeProblems,
  type Filter,
  type ViewScope,
  type ViewScopeLookups,
} from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { loadScopeLookups } from '../src/handlers/views/scope-lookups.js';
import { actorFor } from './helpers.js';
import { recordingDb } from './support/scripted-db.js';

const ENG = randomUUID();
const OPS = randomUUID();
const SEC = randomUUID(); // private
const teams = [
  { id: ENG, key: 'ENG', name: 'Engineering', private: false },
  { id: OPS, key: 'OPS', name: 'Operations', private: false },
  { id: SEC, key: 'SEC', name: 'Security', private: true },
] as const;
const statuses = [
  { id: randomUUID(), teamId: ENG, name: 'Review', category: 'started' },
  { id: randomUUID(), teamId: SEC, name: 'Review', category: 'started' },
  { id: randomUUID(), teamId: SEC, name: 'Only SEC', category: 'started' },
] as const;
const labels = [
  { id: randomUUID(), teamId: null, name: 'Bug' },
  { id: randomUUID(), teamId: ENG, name: 'Shared' },
  { id: randomUUID(), teamId: SEC, name: 'Shared' },
  { id: randomUUID(), teamId: SEC, name: 'Only SEC' },
] as const;
const me = randomUUID();
const unknown = randomUUID();

interface Viewer {
  readonly name: string;
  /** Teams the viewer's groups and key allow. */
  readonly teamIds: readonly string[];
  readonly limit: readonly string[] | null;
}
const viewers: Viewer[] = [
  { name: 'member of ENG', teamIds: [ENG, OPS], limit: null },
  { name: 'member of ENG and SEC', teamIds: [ENG, OPS, SEC], limit: null },
  { name: 'key limited to ENG', teamIds: [ENG], limit: [ENG] },
  { name: 'key limited to nothing', teamIds: [], limit: [] },
];

function clientLookups(seen: readonly string[]): ViewScopeLookups {
  const team = (id: string) => teams.find((t) => t.id === id && seen.includes(t.id));
  return {
    team,
    status: (id) => {
      const s = statuses.find((x) => x.id === id && team(x.teamId) !== undefined);
      return s === undefined ? undefined : { teamId: s.teamId };
    },
    label: (id) => {
      const l = labels.find((x) => x.id === id && (x.teamId === null || team(x.teamId)));
      return l === undefined ? undefined : { teamId: l.teamId };
    },
    user: (id) => id === me,
    // These worlds hold no projects or cycles.
    project: () => undefined,
    cycle: () => undefined,
    milestone: () => undefined,
    issue: () => undefined,
    statusNameTeams: (category, name) =>
      statuses
        .filter((s) => s.category === category && s.name === name && team(s.teamId))
        .map((s) => s.teamId),
    labelNameTeams: (name) =>
      labels
        .filter((l) => l.name === name && (l.teamId === null || team(l.teamId)))
        .map((l) => l.teamId),
  };
}

async function serverLookups(viewer: Viewer): Promise<ViewScopeLookups> {
  const seen = viewer.teamIds;
  const { db } = recordingDb((text) => {
    const table = /from "(\w+)"/.exec(text)?.[1] ?? '';
    const team = (id: string) => seen.includes(id);
    if (table === 'teams') {
      return teams.filter((t) => team(t.id)).map((t) => [t.id, t.key, t.name, t.private]);
    }
    if (table === 'workflow_statuses') {
      return statuses
        .filter((s) => team(s.teamId))
        .map((s) => [s.id, s.teamId, s.name, s.category]);
    }
    if (table === 'labels') {
      return labels
        .filter((l) => l.teamId === null || team(l.teamId))
        .map((l) => [l.id, l.teamId, l.name]);
    }
    if (table === 'users') return [[me]];
    return [];
  });
  const actor = actorFor(
    {
      id: me,
      memberships: viewer.teamIds
        .filter((t) => t === SEC)
        .map((teamId) => ({ teamId, private: true })),
      publicTeams: viewer.teamIds.filter((t) => t !== SEC),
    },
    viewer.limit === null
      ? undefined
      : {
          kind: 'api',
          apiKey: { id: 'k', permissions: null, teamIds: viewer.limit, allowDestructive: false },
        },
  );
  // Every id and name the cases below use.
  const refs = [
    ...teams.map((t) => ({ kind: 'team' as const, id: t.id, path: 'p' })),
    { kind: 'team' as const, id: unknown, path: 'p' },
    ...statuses.map((s) => ({ kind: 'status' as const, id: s.id, path: 'p' })),
    ...labels.map((l) => ({ kind: 'label' as const, id: l.id, path: 'p' })),
    { kind: 'user' as const, id: me, path: 'p' },
    { kind: 'statusName' as const, category: 'started' as const, name: 'Review', path: 'p' },
    { kind: 'statusName' as const, category: 'started' as const, name: 'Only SEC', path: 'p' },
    { kind: 'labelName' as const, name: 'Shared', path: 'p' },
    { kind: 'labelName' as const, name: 'Only SEC', path: 'p' },
    { kind: 'labelName' as const, name: 'Bug', path: 'p' },
  ];
  return loadScopeLookups(db, actor, refs);
}

const cond = (field: string, value: string[]): Filter => ({ field, op: 'in', value });
const hidden = (key: string, keys: string[]) => ({
  ...DEFAULT_VIEW_STATE,
  hiddenColumns: { [key]: keys },
});

const cases: { name: string; filters: Filter | null; display: typeof DEFAULT_VIEW_STATE | null }[] =
  [
    { name: 'a visible team', filters: cond('team', [ENG]), display: null },
    { name: 'the private team', filters: cond('team', [SEC]), display: null },
    { name: 'a team nobody has', filters: cond('team', [unknown]), display: null },
    { name: 'a status of ENG', filters: cond('status', [statuses[0].id]), display: null },
    { name: 'a status of SEC', filters: cond('status', [statuses[1].id]), display: null },
    { name: 'a workspace label', filters: cond('labels', [labels[0].id]), display: null },
    { name: 'a label of SEC', filters: cond('labels', [labels[3].id]), display: null },
    { name: 'a made-up label', filters: cond('labels', [unknown]), display: null },
    { name: 'a user', filters: cond('assignee', [me]), display: null },
    {
      name: 'a status name in ENG and SEC',
      filters: null,
      display: hidden('status', ['status:started:Review']),
    },
    {
      name: 'a status name only SEC has',
      filters: null,
      display: hidden('status', ['status:started:Only SEC']),
    },
    {
      name: 'a label name in ENG and SEC',
      filters: null,
      display: hidden('label', ['label:Shared']),
    },
    {
      name: 'a label name only SEC has',
      filters: null,
      display: hidden('label', ['label:Only SEC']),
    },
    { name: 'a workspace label name', filters: null, display: hidden('label', ['label:Bug']) },
  ];
const scopes: [string, ViewScope][] = [
  ['workspace', { kind: 'workspace' }],
  ['team ENG', { kind: 'team', teamId: ENG }],
  ['personal', { kind: 'personal' }],
];

describe('the client and the server agree on what a view may name (AC-9, AC-11)', () => {
  for (const viewer of viewers) {
    for (const [scopeName, scope] of scopes) {
      it(`give the same problems for ${viewer.name}, in a ${scopeName} view`, async () => {
        const client = clientLookups(viewer.teamIds);
        const server = await serverLookups(viewer);
        for (const c of cases) {
          expect(
            viewScopeProblems(c.filters, c.display, scope, server),
            `${c.name} for ${viewer.name} in ${scopeName}`,
          ).toEqual(viewScopeProblems(c.filters, c.display, scope, client));
        }
      });
    }
  }

  it('never names the private team in a problem for a viewer who can’t see it', async () => {
    for (const viewer of viewers.filter((v) => !v.teamIds.includes(SEC))) {
      const server = await serverLookups(viewer);
      for (const c of cases) {
        for (const [, scope] of scopes) {
          const text = JSON.stringify(viewScopeProblems(c.filters, c.display, scope, server));
          expect(text).not.toContain('SEC');
          expect(text).not.toContain('Security');
          expect(text).not.toContain(SEC);
        }
      }
    }
  });
});
