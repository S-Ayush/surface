// SPEC-020 §3.10, SPEC-021 §4.4 (M3): `loadScopeLookups` answers project and cycle ids for the
// Project and Cycle columns a view can hide. Same style as view-scope-lookups.test.ts: the
// statements it sends are rendered (no database) and answered with scripted rows.
//
// Mutations to check (not run): drop `arrayOverlaps(…syncGroups, groups)` from either query (a
// private team's project or cycle would resolve); drop `isNull(projects.deletedAt)` (a deleted
// project would resolve); drop the key-team condition (a public team outside a key's limit would).
import { randomUUID } from 'node:crypto';
import {
  viewScopeProblems,
  viewScopeReferences,
  type Filter,
  type ViewScopeRef,
} from '@surface/domain';
import { DEFAULT_VIEW_STATE } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { loadScopeLookups } from '../src/handlers/views/scope-lookups.js';
import { actorFor } from './helpers.js';
import { recordingDb, type Statement } from './support/scripted-db.js';

const ENG = randomUUID();
const HR = randomUUID();
const me = randomUUID();
const engProject = randomUUID();
const hrProject = randomUUID();
const engCycle = randomUUID();
const hrCycle = randomUUID();

const table = (statement: Statement): string =>
  /from "(\w+)"/.exec(statement.text)?.[1] ?? statement.text;

function world(rows: Record<string, unknown[][]>) {
  return recordingDb((text) => rows[/from "(\w+)"/.exec(text)?.[1] ?? ''] ?? []);
}

const engTeam = [ENG, 'ENG', 'Engineering', false];

describe('loadScopeLookups: projects and cycles', () => {
  it('answers a project by its lead team and a cycle by its team, lower-casing ids', async () => {
    const refs: ViewScopeRef[] = [
      { kind: 'project', id: engProject, path: 'a' },
      { kind: 'cycle', id: engCycle, path: 'b' },
    ];
    const { db } = world({
      projects: [[engProject, ENG]],
      cycles: [[engCycle, ENG]],
      teams: [engTeam],
    });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    expect(lookups.project(engProject.toUpperCase())).toEqual({ teamId: ENG });
    expect(lookups.cycle(engCycle.toUpperCase())).toEqual({ teamId: ENG });
    expect(lookups.project(randomUUID())).toBeUndefined();
    expect(lookups.cycle(randomUUID())).toBeUndefined();
  });

  it("asks only for what the actor's groups see, skips deleted projects and limits a key", async () => {
    const refs: ViewScopeRef[] = [
      { kind: 'project', id: engProject, path: 'a' },
      { kind: 'cycle', id: engCycle, path: 'b' },
    ];
    const plain = world({});
    await loadScopeLookups(plain.db, actorFor({ id: me }), refs);
    const sql = (statements: Statement[], name: string): string =>
      statements.find((s) => table(s) === name)?.text ?? '';
    expect(sql(plain.statements, 'projects')).toContain('"sync_groups" &&');
    expect(sql(plain.statements, 'projects')).toContain('"deleted_at" is null');
    expect(sql(plain.statements, 'cycles')).toContain('"sync_groups" &&');

    const limited = world({});
    const key = actorFor(
      { id: me },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [ENG], allowDestructive: true },
      },
    );
    await loadScopeLookups(limited.db, key, refs);
    expect(sql(limited.statements, 'projects')).toMatch(/"lead_team_id" = ANY\(\$\d+::uuid\[\]\)/);
    expect(sql(limited.statements, 'cycles')).toMatch(/"team_id" = ANY\(\$\d+::uuid\[\]\)/);
  });

  it("answers a private team's project and cycle exactly like ones that don't exist", async () => {
    const display = {
      ...DEFAULT_VIEW_STATE,
      grouping: 'project' as const,
      hiddenColumns: { project: [`id:${hrProject}`], cycle: [`id:${hrCycle}`] },
    };
    const refs = viewScopeReferences(null, display);
    // The rows come back (a scripted database ignores the groups), but their team doesn't: the
    // actor can't see HR, so the team lookup is empty and the reference can't resolve.
    const { db } = world({
      projects: [[hrProject, HR]],
      cycles: [[hrCycle, HR]],
      teams: [],
    });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    const seen = viewScopeProblems(null, display, { kind: 'personal' }, lookups);

    const missing = {
      ...display,
      hiddenColumns: { project: [`id:${randomUUID()}`], cycle: [`id:${randomUUID()}`] },
    };
    const empty = await loadScopeLookups(
      world({}).db,
      actorFor({ id: me }),
      viewScopeReferences(null, missing),
    );
    const unseen = viewScopeProblems(null, missing, { kind: 'personal' }, empty);

    expect(seen.map((p) => p.code)).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    expect(seen.map(({ code, message }) => ({ code, message }))).toEqual(
      unseen.map(({ code, message }) => ({ code, message })),
    );
  });
});

describe('loadScopeLookups: issues (a parent filter value)', () => {
  const parent = randomUUID();

  it('answers an issue by its team, lower-casing the id', async () => {
    const refs: ViewScopeRef[] = [{ kind: 'issue', id: parent, path: 'a' }];
    const { db } = world({ issues: [[parent, ENG]], teams: [engTeam] });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    expect(lookups.issue(parent.toUpperCase())).toEqual({ teamId: ENG });
    expect(lookups.issue(randomUUID())).toBeUndefined();
  });

  it("asks only for what the groups see and limits a key's teams", async () => {
    const refs: ViewScopeRef[] = [{ kind: 'issue', id: parent, path: 'a' }];
    const plain = world({});
    await loadScopeLookups(plain.db, actorFor({ id: me }), refs);
    const text = plain.statements.find((s) => table(s) === 'issues')?.text ?? '';
    expect(text).toContain('"issues"."sync_groups" &&');

    const limited = world({});
    const key = actorFor(
      { id: me },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [ENG], allowDestructive: true },
      },
    );
    await loadScopeLookups(limited.db, key, refs);
    const keyed = limited.statements.find((s) => table(s) === 'issues')?.text ?? '';
    expect(keyed).toMatch(/"team_id" = ANY\(\$\d+::uuid\[\]\)/);
  });

  it("answers a private team's issue as a parent like a missing one", async () => {
    const filters: Filter = { field: 'parent', op: 'in', value: [parent] };
    const refs = viewScopeReferences(filters, null);
    const { db } = world({ issues: [[parent, HR]], teams: [] });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    const seen = viewScopeProblems(filters, null, { kind: 'personal' }, lookups);
    expect(seen.map((p) => p.code)).toEqual(['NOT_FOUND']);
  });
});

describe('loadScopeLookups: milestones', () => {
  const milestone = randomUUID();

  it('answers a milestone by the lead team of its project', async () => {
    const refs: ViewScopeRef[] = [{ kind: 'milestone', id: milestone, path: 'a' }];
    const { db } = world({ project_milestones: [[milestone, ENG]], teams: [engTeam] });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    expect(lookups.milestone(milestone.toUpperCase())).toEqual({ teamId: ENG });
    expect(lookups.milestone(randomUUID())).toBeUndefined();
  });

  it("asks only for what the groups see, skips deleted projects and limits a key's teams", async () => {
    const refs: ViewScopeRef[] = [{ kind: 'milestone', id: milestone, path: 'a' }];
    const plain = world({});
    await loadScopeLookups(plain.db, actorFor({ id: me }), refs);
    const text = plain.statements.find((s) => table(s) === 'project_milestones')?.text ?? '';
    expect(text).toContain('"project_milestones"."sync_groups" &&');
    expect(text).toContain('"projects"."sync_groups" &&');
    expect(text).toContain('"projects"."deleted_at" is null');

    const limited = world({});
    const key = actorFor(
      { id: me },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [ENG], allowDestructive: true },
      },
    );
    await loadScopeLookups(limited.db, key, refs);
    const keyed = limited.statements.find((s) => table(s) === 'project_milestones')?.text ?? '';
    expect(keyed).toMatch(/"lead_team_id" = ANY\(\$\d+::uuid\[\]\)/);
  });

  it("answers a private team's project, cycle and milestone filter values like missing ones", async () => {
    const filters: Filter = {
      and: [
        { field: 'project', op: 'in', value: [hrProject] },
        { field: 'cycle', op: 'in', value: [hrCycle] },
        { field: 'milestone', op: 'in', value: [milestone] },
      ],
    };
    const refs = viewScopeReferences(filters, null);
    const { db } = world({
      projects: [[hrProject, HR]],
      cycles: [[hrCycle, HR]],
      project_milestones: [[milestone, HR]],
      teams: [],
    });
    const lookups = await loadScopeLookups(db, actorFor({ id: me }), refs);
    const seen = viewScopeProblems(filters, null, { kind: 'personal' }, lookups);
    expect(seen.map((p) => p.code)).toEqual(['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND']);
    expect(seen.map((p) => p.path)).toEqual([
      'filters.and[0].value[0]',
      'filters.and[1].value[0]',
      'filters.and[2].value[0]',
    ]);
  });
});
