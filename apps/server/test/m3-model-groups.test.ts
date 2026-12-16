// M3 sync groups, as SYNCED_MODELS computes them: every case of SPEC-030 §5.1 (relations),
// SPEC-032 §5 (cycles) and SPEC-033 §5.1 (projects and their rows).
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it } from 'vitest';
import { SYNCED_MODELS } from '../src/sync/models.js';

const PUB_A = '0190f0c0-0000-7000-8000-0000000000a1';
const PUB_B = '0190f0c0-0000-7000-8000-0000000000b1';
const PRIV_P = '0190f0c0-0000-7000-8000-0000000000c1';
const PRIV_Q = '0190f0c0-0000-7000-8000-0000000000d1';
const MISSING = '0190f0c0-0000-7000-8000-0000000000e1';
const teamPrivacy: Readonly<Record<string, boolean>> = {
  [PUB_A]: false,
  [PUB_B]: false,
  [PRIV_P]: true,
  [PRIV_Q]: true,
};

const PROJECT_OF: Readonly<Record<string, string>> = {
  '0190f0c0-0000-7000-8000-0000000000f1': PUB_A,
  '0190f0c0-0000-7000-8000-0000000000f2': PRIV_P,
};
const PUBLIC_PROJECT = '0190f0c0-0000-7000-8000-0000000000f1';
const PRIVATE_PROJECT = '0190f0c0-0000-7000-8000-0000000000f2';

/** A database that answers the group builders' two reads, and records their SQL. */
function fakeDb() {
  const statements: string[] = [];
  const client = {
    query(query: { text: string }, values: unknown[]) {
      statements.push(query.text);
      const ids = values.filter((v): v is string => typeof v === 'string');
      if (query.text.includes('from "projects"')) {
        const rows = ids.flatMap((id) => {
          const lead = PROJECT_OF[id];
          return lead === undefined ? [] : [[lead]];
        });
        return Promise.resolve({ rows });
      }
      const rows = ids
        .filter((id) => id in teamPrivacy)
        .sort()
        .map((id) => [id, teamPrivacy[id]]);
      return Promise.resolve({ rows });
    },
  };
  const db: NodePgDatabase = drizzle(client as never, { casing: 'snake_case' });
  return { db, statements };
}

const workspace = ['workspace'];
const team = (id: string) => [`team:${id}`];

describe('IssueRelation groups (SPEC-030 §5.1)', () => {
  it.each([
    ['same public team', PUB_A, PUB_A, team(PUB_A)],
    ['same private team', PRIV_P, PRIV_P, team(PRIV_P)],
    ['two public teams', PUB_A, PUB_B, [...team(PUB_A), ...team(PUB_B)]],
    ['private source, public target', PRIV_P, PUB_B, team(PRIV_P)],
    ['public source, private target', PUB_B, PRIV_P, team(PRIV_P)],
    ['two private teams', PRIV_P, PRIV_Q, []],
    ['a missing source team', MISSING, PUB_A, []],
    ['a missing target team', PUB_A, MISSING, []],
  ])('%s', async (_case, sourceTeamId, targetTeamId, expected) => {
    const { db } = fakeDb();
    expect(await SYNCED_MODELS.IssueRelation.groupsOf({ sourceTeamId, targetTeamId }, db)).toEqual(
      expected,
    );
  });

  it('locks both team rows for share, in ascending id', async () => {
    const { db, statements } = fakeDb();
    await SYNCED_MODELS.IssueRelation.groupsOf({ sourceTeamId: PUB_B, targetTeamId: PUB_A }, db);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/order by "teams"."id" asc for share$/);
  });

  it('gives a row without team ids no groups', async () => {
    expect(await SYNCED_MODELS.IssueRelation.groupsOf({}, fakeDb().db)).toEqual([]);
  });
});

describe('Cycle groups (SPEC-032 §5)', () => {
  it.each([
    ['a public team', PUB_A, workspace],
    ['a private team', PRIV_P, team(PRIV_P)],
    ['a missing team', MISSING, []],
  ])('of %s', async (_case, teamId, expected) => {
    expect(await SYNCED_MODELS.Cycle.groupsOf({ teamId }, fakeDb().db)).toEqual(expected);
  });
});

describe('Project groups (SPEC-033 §5.1)', () => {
  it.each([
    ['a public lead team', PUB_A, workspace],
    ['a private lead team', PRIV_P, team(PRIV_P)],
    ['a missing lead team', MISSING, []],
  ])('with %s', async (_case, leadTeamId, expected) => {
    expect(await SYNCED_MODELS.Project.groupsOf({ leadTeamId }, fakeDb().db)).toEqual(expected);
  });
});

describe('ProjectTeam groups (SPEC-033 §5.1)', () => {
  it.each([
    ['a public team', PUB_A, workspace],
    ['a private team, in a public project too', PRIV_P, team(PRIV_P)],
    ['a missing team', MISSING, []],
  ])('of %s', async (_case, teamId, expected) => {
    expect(
      await SYNCED_MODELS.ProjectTeam.groupsOf({ projectId: PUBLIC_PROJECT, teamId }, fakeDb().db),
    ).toEqual(expected);
  });
});

describe.each(['ProjectMember', 'ProjectMilestone', 'ProjectContent'] as const)(
  '%s groups (SPEC-033 §5.1)',
  (model) => {
    it.each([
      ['a public project', PUBLIC_PROJECT, workspace],
      ['a private project', PRIVATE_PROJECT, team(PRIV_P)],
      ['a missing project', MISSING, []],
    ])('of %s', async (_case, projectId, expected) => {
      expect(await SYNCED_MODELS[model].groupsOf({ projectId }, fakeDb().db)).toEqual(expected);
    });

    it('reads the project row for share', async () => {
      const { db, statements } = fakeDb();
      await SYNCED_MODELS[model].groupsOf({ projectId: PUBLIC_PROJECT }, db);
      expect(statements[0]).toMatch(/from "projects" where .* for share$/);
    });
  },
);
