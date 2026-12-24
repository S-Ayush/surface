// SPEC-020 §3.10, SPEC-021 §4.4 (M3): `loadScopeLookups` answers project and cycle ids for the
// Project and Cycle columns a view can hide. Same style as view-scope-lookups.test.ts: the
// statements it sends are rendered (no database) and answered with scripted rows.
//
// Mutations to check (not run): drop `arrayOverlaps(…syncGroups, groups)` from either query (a
// private team's project or cycle would resolve); drop `isNull(projects.deletedAt)` (a deleted
// project would resolve); drop the key-team condition (a public team outside a key's limit would).
import { randomUUID } from 'node:crypto';
import { viewScopeProblems, viewScopeReferences, type ViewScopeRef } from '@surface/domain';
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
