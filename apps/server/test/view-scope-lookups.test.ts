// PLAN-021 S7a (SPEC-021 §4.4, PLAN-021 S7a "scope-check loader"): `loadScopeLookups` answers S2's
// `ViewScopeLookups` from SQL. These tests render the statements it sends (no database) and answer
// them with scripted rows, so they check the questions it asks and how it reads the answers.
//
// Mutations to check (nobody has run these tests or shown they fail with them): (1) drop the
// `arrayOverlaps(…syncGroups, groups)` condition in `loadScopeLookups` (a private team's row
// would resolve: "asks only for what the actor's groups see" fails); (2) drop the key-team
// condition (a public team outside a key's limit would resolve: "limits a key to its teams"
// fails); (3) bind each id separately (the 132 x 500 case would bind 66,000 parameters).
import { randomUUID } from 'node:crypto';
import {
  systemActor,
  viewScopeProblems,
  viewScopeReferences,
  type ViewScopeRef,
} from '@surface/domain';
import type { Filter } from '@surface/domain';
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { loadScopeLookups } from '../src/handlers/views/scope-lookups.js';
import { actorFor } from './helpers.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const ENG = randomUUID();
const HR = randomUUID();
const me = randomUUID();
const label = randomUUID();
const status = randomUUID();
const user = randomUUID();

const table = (statement: Statement): string =>
  /from "(\w+)"/.exec(statement.text)?.[1] ?? statement.text;

/** Answers each table's statement with rows in the selected column order. */
function world(rows: {
  labels?: unknown[][];
  workflow_statuses?: unknown[][];
  users?: unknown[][];
  teams?: unknown[][];
}) {
  return recordingDb((text) => {
    const name = /from "(\w+)"/.exec(text)?.[1] ?? '';
    return (rows as Record<string, unknown[][] | undefined>)[name] ?? [];
  });
}

const engTeam = [ENG, 'ENG', 'Engineering', false];

describe('loadScopeLookups', () => {
  it('answers ids and names from the rows it was given, lower-casing ids', async () => {
    const refs: ViewScopeRef[] = [
      { kind: 'team', id: ENG, path: 'filters.value' },
      { kind: 'status', id: status, path: 'filters.value' },
      { kind: 'label', id: label, path: 'filters.value' },
      { kind: 'user', id: user, path: 'filters.value' },
      { kind: 'statusName', category: 'started', name: 'Review', path: 'p' },
      { kind: 'labelName', name: 'Bug', path: 'p' },
    ];
    const { db } = world({
      labels: [
        [label, null, 'Bug'],
        [randomUUID(), ENG, 'Bug'],
      ],
      workflow_statuses: [
        [status, ENG, 'Todo', 'unstarted'],
        [randomUUID(), ENG, 'Review', 'started'],
        [randomUUID(), HR, 'Review', 'completed'],
      ],
      users: [[user]],
      teams: [engTeam],
    });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    expect(lookups.team(ENG.toUpperCase())).toEqual({
      id: ENG,
      key: 'ENG',
      name: 'Engineering',
      private: false,
    });
    expect(lookups.team(HR)).toBeUndefined();
    expect(lookups.status(status)).toEqual({ teamId: ENG });
    expect(lookups.label(label)).toEqual({ teamId: null });
    expect(lookups.user(user)).toBe(true);
    expect(lookups.user(randomUUID())).toBe(false);
    // The category matters: the HR "Review" is `completed`, not `started`.
    expect(lookups.statusNameTeams('started', 'Review')).toEqual([ENG]);
    expect(lookups.statusNameTeams('completed', 'Review')).toEqual([]);
    expect([...lookups.labelNameTeams('Bug')].sort()).toEqual([ENG, null].sort());
    expect(lookups.labelNameTeams('bug')).toEqual([]);
  });

  it('feeds S2’s check: a name held by a missing team is dropped, never accepted', async () => {
    const refs = viewScopeReferences(
      { field: 'team', op: 'eq', value: HR } satisfies Filter,
      DEFAULT_VIEW_STATE,
    );
    const { db } = world({ teams: [] });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    const problems = viewScopeProblems(
      { field: 'team', op: 'eq', value: HR },
      null,
      { kind: 'workspace' },
      lookups,
    );
    expect(problems.map((p) => p.code)).toEqual(['NOT_FOUND']);
  });

  it('asks only for what the actor’s groups see, and a key only for its teams', async () => {
    const refs: ViewScopeRef[] = [
      { kind: 'team', id: ENG, path: 'a' },
      { kind: 'label', id: label, path: 'b' },
      { kind: 'status', id: status, path: 'c' },
      { kind: 'user', id: user, path: 'd' },
    ];
    const plain = world({});
    await loadScopeLookups(plain.db, actorFor({ id: me }), refs);
    const byTable = (statements: Statement[], name: string) =>
      statements.find((s) => table(s) === name);
    for (const name of ['labels', 'workflow_statuses', 'teams']) {
      expect(byTable(plain.statements, name)?.text, name).toContain('"sync_groups" &&');
    }
    // Users are in the workspace group for everyone, a deactivated one included.
    expect(byTable(plain.statements, 'users')?.text).not.toContain('"sync_groups"');

    const limited = world({});
    const key = actorFor(
      { id: me },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [ENG], allowDestructive: true },
      },
    );
    await loadScopeLookups(limited.db, key, refs);
    expect(JSON.stringify(byTable(limited.statements, 'teams')?.params)).toContain(ENG);
    expect(byTable(limited.statements, 'teams')?.text).toMatch(/"id" = ANY\(\$\d+::uuid\[\]\)/);
    // A workspace label stays readable for a limited key; a team label needs its team.
    expect(byTable(limited.statements, 'labels')?.text).toContain('"team_id" IS NULL');
    expect(byTable(limited.statements, 'workflow_statuses')?.text).toMatch(
      /"team_id" = ANY\(\$\d+::uuid\[\]\)/,
    );
  });

  it('gives a key with teamIds [] no team and no team status, never everything', async () => {
    const key = actorFor(
      { id: me },
      { kind: 'api', apiKey: { id: 'k', permissions: null, teamIds: [], allowDestructive: true } },
    );
    const { db, statements } = world({});
    await loadScopeLookups(db, key, [
      { kind: 'status', id: status, path: 'a' },
      { kind: 'team', id: ENG, path: 'b' },
    ]);
    const statusSql = statements.find((s) => table(s) === 'workflow_statuses');
    const teamsSql = statements.find((s) => table(s) === 'teams');
    // The empty list is still a condition (`= ANY('{}')` matches nothing), not an omitted one.
    expect(statusSql?.params).toContainEqual([]);
    expect(teamsSql?.params).toContainEqual([]);
  });

  it('sends no statement for what no reference asks about', async () => {
    const { db, statements } = world({});
    await loadScopeLookups(db, actorFor({ id: me }), [{ kind: 'unknown', path: 'x' }]);
    expect(statements).toEqual([]);
  });

  it('binds each list once: 132 conditions of 500 values stay under four parameters a statement', async () => {
    const ids = Array.from({ length: 132 * 500 }, () => randomUUID());
    const refs: ViewScopeRef[] = ids.map((id, i) => ({
      kind: (['team', 'status', 'label', 'user'] as const)[i % 4] ?? 'team',
      id,
      path: `filters.and[${i % 132}].value[${i % 500}]`,
    }));
    const key = actorFor(
      { id: me },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [ENG], allowDestructive: true },
      },
    );
    const { db, statements } = world({});
    await loadScopeLookups(db, key, refs);
    // Teams, statuses, labels and users: one statement each at most, plus one for the teams of the
    // rows found.
    expect(statements.length).toBeLessThanOrEqual(5);
    for (const statement of statements) {
      expect(statement.params.length).toBeLessThanOrEqual(4);
    }
    expect(statements.length).toBeGreaterThan(0);
  });

  it('puts no group condition on the system actor', async () => {
    const { db, statements } = world({});
    await loadScopeLookups(db, systemActor(), [{ kind: 'team', id: ENG, path: 'a' }]);
    expect(statements[0]?.text).not.toContain('"sync_groups"');
  });
});
