// permissions.md §3.5: API-key scope, destructive flag and team narrowing (wired to keys in M6).
import {
  KEY_PERMISSIONS,
  REF_TYPES,
  LabelRef,
  StatusRef,
  TeamRef,
  UserRef,
  type Actor,
  type ApiKeyScope,
  type KeyPermission,
  type RefEntity,
  type RefType,
} from '@surface/domain';
import { propertyParameters } from '@surface/config/properties';
import { ALL_OPERATIONS, defineOperation, isPublicOperation } from '@surface/operations';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  keyScopeProblem,
  narrowToKeyTeams,
  refOutsideKeyTeams,
  rowOutsideKeyTeams,
} from '../src/executor/key-scope.js';
import type { RefLocation } from '../src/executor/refs/plan.js';
import { visibleTo } from '../src/executor/list.js';
import { refPlan } from '../src/executor/refs/resolve.js';
import { lookup, type LookupContext } from '../src/executor/refs/sources.js';
import { issues } from '../src/db/schema/index.js';
import { PgDialect } from 'drizzle-orm/pg-core';
import { fileReaderOf } from '../src/files/store.js';
import { actorFor, systemActor } from './helpers.js';

function op(kind: 'query' | 'mutation', destructive: boolean) {
  return defineOperation({
    name: kind === 'query' ? 'debug.read' : destructive ? 'debug.purge' : 'debug.write',
    kind,
    domain: 'debug',
    summary: 'Test operation',
    description: 'Fixture for key-scope tests.',
    keywords: ['test', 'fixture'],
    input: z.object({
      team: TeamRef,
      status: StatusRef.optional(),
      labels: z.array(LabelRef).optional(),
      user: UserRef.optional(),
    }),
    output: z.object({}),
    permission: () => true,
    destructive,
    examples: [],
    internal: true,
  });
}

const query = op('query', false);
const mutation = op('mutation', false);
const destructive = op('mutation', true);

const key = (overrides: Partial<ApiKeyScope> = {}): ApiKeyScope => ({
  id: 'key-1',
  permissions: null,
  teamIds: null,
  allowDestructive: false,
  ...overrides,
});
const user = {
  id: 'u-1',
  role: 'admin' as const,
  memberships: [
    { teamId: 'eng', private: false },
    { teamId: 'sec', private: true },
    { teamId: 'red', private: true },
  ],
};

describe('keyScopeProblem', () => {
  it('lets session and system actors through', () => {
    expect(keyScopeProblem(destructive, actorFor(user))).toBeUndefined();
    expect(keyScopeProblem(destructive, systemActor())).toBeUndefined();
  });

  it('lets a Read key run queries only, naming the missing permission', () => {
    const actor = actorFor(user, { kind: 'api', apiKey: key({ permissions: ['read'] }) });
    expect(keyScopeProblem(query, actor)).toBeUndefined();
    expect(keyScopeProblem(mutation, actor)).toBe(
      'This API key needs the Write permission to run debug.write.',
    );
  });

  it('lets Write and Admin each include Read, and Admin not include Write (§5.6)', () => {
    const run = (permissions: KeyPermission[], def: typeof query) =>
      keyScopeProblem(def, actorFor(user, { kind: 'api', apiKey: key({ permissions }) }));
    expect(run(['write'], query)).toBeUndefined();
    expect(run(['admin'], query)).toBeUndefined();
    expect(run(['admin'], mutation)).toBe(
      'This API key needs the Write permission to run debug.write.',
    );
    expect(run(['write'], mutation)).toBeUndefined();
  });

  it('never reads an empty permission list as full access', () => {
    const actor = actorFor(user, { kind: 'api', apiKey: key({ permissions: [] }) });
    expect(keyScopeProblem(query, actor)).toBe(
      'This API key needs the Read permission to run debug.read.',
    );
    expect(keyScopeProblem(mutation, actor)).toMatch(/needs the Write permission/);
  });

  it('lets a Create permission run only its one operation', () => {
    const createIssue = ALL_OPERATIONS.find((op) => op.name === 'issue.create');
    const createComment = ALL_OPERATIONS.find((op) => op.name === 'comment.create');
    const updateIssue = ALL_OPERATIONS.find((op) => op.name === 'issue.update');
    if (!createIssue || !createComment || !updateIssue) throw new Error('operations are missing');
    const actor = actorFor(user, {
      kind: 'api',
      apiKey: key({ permissions: ['create_issues'] }),
    });
    expect(keyScopeProblem(createIssue, actor)).toBeUndefined();
    expect(keyScopeProblem(createComment, actor)).toBe(
      'This API key needs the Write or Create comments permission to run comment.create.',
    );
    expect(keyScopeProblem(updateIssue, actor)).toMatch(/needs the Write permission/);
    expect(keyScopeProblem(query, actor)).toMatch(/needs the Read permission/);
  });

  it('needs allow-destructive for destructive operations, whatever the permissions', () => {
    const plain = actorFor(user, { kind: 'mcp', apiKey: key() });
    expect(keyScopeProblem(mutation, plain)).toBeUndefined();
    expect(keyScopeProblem(destructive, plain)).toBe(
      'This API key can\'t run destructive operations like debug.purge. Use a key with "allow destructive" turned on.',
    );
    const allowed = actorFor(user, { kind: 'mcp', apiKey: key({ allowDestructive: true }) });
    expect(keyScopeProblem(destructive, allowed)).toBeUndefined();
  });

  it('needs an Admin owner for the Admin permission, and checks it on every request (E21)', () => {
    const invites = ALL_OPERATIONS.find((op) => op.name === 'invite.list');
    if (!invites) throw new Error('invite.list is missing');
    const as = (role: 'admin' | 'member', permissions: KeyPermission[] | null) =>
      keyScopeProblem(
        invites,
        actorFor({ ...user, role }, { kind: 'api', apiKey: key({ permissions }) }),
      );
    expect(as('admin', ['admin'])).toBeUndefined();
    expect(as('member', ['admin'])).toBe(
      "invite.list needs an Admin. This API key's owner isn't one.",
    );
    expect(as('admin', ['write'])).toMatch(/needs the Admin permission/);
    expect(as('admin', null)).toBeUndefined();
  });

  // SPEC-060 §5.2, AC-6: before the input is read, whatever the key's scope.
  it('refuses every session-only operation to API and MCP actors, even with full access', () => {
    const sessionOnly = ALL_OPERATIONS.filter((op) => op.sessionOnly === true);
    expect(sessionOnly.length).toBeGreaterThan(0);
    for (const kind of ['api', 'mcp'] as const) {
      const actor = actorFor(user, {
        kind,
        apiKey: key({ permissions: null, allowDestructive: true }),
      });
      for (const op of sessionOnly) {
        expect(keyScopeProblem(op, actor), op.name).toBe(
          `${op.name} can't be run with an API key. Sign in to Surface to do this.`,
        );
        // Not even a key actor without a scope gets through.
        expect(keyScopeProblem(op, { ...actor, apiKey: undefined }), op.name).toMatch(
          /can't be run with an API key/,
        );
      }
    }
    for (const op of sessionOnly) {
      expect(keyScopeProblem(op, actorFor(user)), op.name).toBeUndefined();
      expect(keyScopeProblem(op, systemActor()), op.name).toBeUndefined();
    }
  });
});

// AC-24: the expected answer comes from a hand-written table of what each operation needs, not
// from `keyOperationProblem`. The table repeats the registry's pinned facts on purpose: if the
// two drift, `key-permissions.test.ts` fails first.
describe('what a key may run (AC-24, property)', () => {
  const READ_ONLY = new Set([
    'document.get',
    'document.list',
    'issue.lookup',
    'notification.list',
    'favorite.list',
    'template.get',
    'template.list',
    'triage.list',
    'cycle.get',
    'cycle.list',
    'cycle.progress',
    'issue.moveTeamPreview',
    'project.get',
    'project.list',
    'project.progress',
    'relation.list',
    'apiSettings.get',
    'comment.list',
    'issue.count',
    'issue.get',
    'issue.groupBy',
    'issue.list',
    'issue.listDeleted',
    'issue.search',
    'label.list',
    'label.usage',
    'status.list',
    'team.suggestKey',
    'user.get',
    'user.list',
    'user.me',
    'view.get',
    'view.list',
    'workspace.get',
  ]);
  const ADMIN_ONLY = new Set([
    'audit.list',
    'invite.list',
    'invite.revoke',
    'issue.purge',
    'workspace.update',
  ]);
  const CREATE_OF: Readonly<Record<string, KeyPermission>> = {
    'issue.create': 'create_issues',
    'comment.create': 'create_comments',
  };
  const SESSION_ONLY = new Set([
    'apiKey.create',
    'apiKey.list',
    'apiKey.listWorkspace',
    'apiKey.revoke',
    'apiSettings.update',
    'invite.create',
    'session.list',
    'session.revoke',
    'session.revokeOthers',
    'system.get',
    'system.sendTestEmail',
    'team.addMember',
    'user.changePassword',
    'user.createResetLink',
    'user.setRole',
  ]);
  const DESTRUCTIVE = new Set([
    'document.delete',
    'resourceLink.delete',
    'view.delete',
    'template.delete',
    'favorite.remove',
    'recent.remove',
    'milestone.delete',
    'project.delete',
    'project.removeMember',
    'project.removeTeam',
    'relation.delete',
    'attachment.delete',
    'comment.delete',
    'issue.bulkDelete',
    'issue.delete',
    'notification.delete',
    'notification.deleteRead',
    'issue.purge',
    'label.delete',
    'session.revokeOthers',
    'status.delete',
    'team.leave',
    'team.removeMember',
    'user.changePassword',
    'user.setRole',
  ]);
  const operations = ALL_OPERATIONS.filter(isPublicOperation);

  const expected = (
    name: string,
    permissions: readonly KeyPermission[] | null,
    role: 'admin' | 'member',
    allowDestructive: boolean,
  ): boolean => {
    if (SESSION_ONLY.has(name)) return false;
    if (DESTRUCTIVE.has(name) && !allowDestructive) return false;
    const has = (p: KeyPermission) => permissions !== null && permissions.includes(p);
    const full = permissions === null;
    if (READ_ONLY.has(name)) return full || has('read') || has('write') || has('admin');
    // Full access is everything the owner can do, so Admin operations need an Admin owner too.
    if (ADMIN_ONLY.has(name)) return role === 'admin' && (full || has('admin'));
    const create = CREATE_OF[name];
    return full || has('write') || (create !== undefined && has(create));
  };

  const permissionsArb = fc.option(
    fc.subarray([...KEY_PERMISSIONS]).map((list): KeyPermission[] => list),
    { nil: null },
  );
  const roleArb = fc.constantFrom('admin' as const, 'member' as const);
  const actorOf = (
    permissions: readonly KeyPermission[] | null,
    role: 'admin' | 'member',
    allowDestructive: boolean,
  ) => actorFor({ ...user, role }, { kind: 'api', apiKey: key({ permissions, allowDestructive }) });

  it('allows exactly what §5.6 allows, for any permissions, owner role and allowDestructive', () => {
    expect(operations.length).toBeGreaterThan(40);
    fc.assert(
      fc.property(permissionsArb, roleArb, fc.boolean(), (permissions, role, destructiveOk) => {
        const actor = actorOf(permissions, role, destructiveOk);
        for (const op of operations) {
          const allowed = keyScopeProblem(op, actor) === undefined;
          expect(allowed, `${op.name} with ${JSON.stringify(permissions)} as ${role}`).toBe(
            expected(op.name, permissions, role, destructiveOk),
          );
        }
      }),
      propertyParameters({ seed: 60_024, numRuns: 400 }, { full: true }),
    );
  });

  it('never removes an operation when a permission is added, and full access is never narrower', () => {
    fc.assert(
      fc.property(
        fc.subarray([...KEY_PERMISSIONS]),
        fc.constantFrom(...KEY_PERMISSIONS),
        roleArb,
        fc.boolean(),
        (base, extra, role, destructiveOk) => {
          const more = [...new Set([...base, extra])];
          for (const op of operations) {
            const before = keyScopeProblem(op, actorOf(base, role, destructiveOk)) === undefined;
            const after = keyScopeProblem(op, actorOf(more, role, destructiveOk)) === undefined;
            const full = keyScopeProblem(op, actorOf(null, role, destructiveOk)) === undefined;
            if (before) expect(after, op.name).toBe(true);
            if (after) expect(full, op.name).toBe(true);
          }
        },
      ),
      propertyParameters({ seed: 60_025, numRuns: 300 }, { full: true }),
    );
  });

  it('never lets a Member-owned key run an Admin operation, with full access or any permissions', () => {
    fc.assert(
      fc.property(permissionsArb, fc.boolean(), (permissions, destructiveOk) => {
        const actor = actorOf(permissions, 'member', destructiveOk);
        for (const name of ADMIN_ONLY) {
          const op = operations.find((o) => o.name === name);
          if (!op) throw new Error(`${name} is missing`);
          expect(keyScopeProblem(op, actor), name).toBeDefined();
        }
      }),
      propertyParameters({ seed: 60_026, numRuns: 64 }, { full: true }),
    );
  });
});

describe('a full-access key and an Admin operation (SPEC-060 §5.6, E21)', () => {
  const adminOps = [
    'audit.list',
    'invite.list',
    'invite.revoke',
    'issue.purge',
    'workspace.update',
  ].map((name) => {
    const found = ALL_OPERATIONS.find((o) => o.name === name);
    if (!found) throw new Error(`${name} is missing`);
    return found;
  });
  const owned = (role: 'admin' | 'member', permissions: KeyPermission[] | null) =>
    actorFor(
      { ...user, role },
      { kind: 'api', apiKey: key({ permissions, allowDestructive: true }) },
    );

  it('refuses a Member owner at step 3, with the Admin message', () => {
    for (const def of adminOps) {
      expect(keyScopeProblem(def, owned('member', null)), def.name).toBe(
        `${def.name} needs an Admin. This API key's owner isn't one.`,
      );
    }
  });

  it('lets an Admin owner through', () => {
    for (const def of adminOps)
      expect(keyScopeProblem(def, owned('admin', null)), def.name).toBeUndefined();
  });

  it('leaves what a Member-owned full-access key can run unchanged for non-Admin operations', () => {
    const all = ALL_OPERATIONS.filter(isPublicOperation).filter((o) => o.sessionOnly !== true);
    const runnable = all.filter((o) => keyScopeProblem(o, owned('member', null)) === undefined);
    expect(runnable.map((o) => o.name)).toEqual(
      all.filter((o) => !adminOps.includes(o)).map((o) => o.name),
    );
  });
});

describe('a key actor with no key details fails closed (SPEC-060 §5.6)', () => {
  const noKey = (kind: 'api' | 'mcp'): Actor => ({ ...actorFor(user), kind });

  it.each(['api', 'mcp'] as const)(
    'refuses every public operation to an %s actor without a key, and the session-only ones with their own message',
    (kind) => {
      const actor = noKey(kind);
      for (const def of ALL_OPERATIONS.filter(isPublicOperation)) {
        expect(keyScopeProblem(def, actor), def.name).toBe(
          def.sessionOnly === true
            ? `${def.name} can't be run with an API key. Sign in to Surface to do this.`
            : `This request has no API key permissions, so it can't run ${def.name}. Use a valid API key.`,
        );
      }
    },
  );

  it('does not change what user and system actors may run', () => {
    for (const def of ALL_OPERATIONS.filter(isPublicOperation)) {
      expect(keyScopeProblem(def, actorFor(user)), def.name).toBeUndefined();
      expect(keyScopeProblem(def, systemActor()), def.name).toBeUndefined();
    }
  });
});

describe('team narrowing', () => {
  const narrowed = narrowToKeyTeams(
    actorFor(user, { kind: 'api', apiKey: key({ teamIds: ['eng', 'sec'] }) }),
  );

  it('drops private-team groups and memberships outside the key’s teams', () => {
    expect(narrowed.groups).toEqual(['workspace', 'user:u-1', 'team:sec']);
    expect(narrowed.memberOf).toEqual(['eng', 'sec']);
  });

  it('leaves an actor without team limits unchanged', () => {
    const actor = actorFor(user, { kind: 'api', apiKey: key() });
    expect(narrowToKeyTeams(actor)).toBe(actor);
  });

  it('finds a resolved reference in a team outside the key, through its team id', () => {
    const plan = refPlan(mutation);
    const eng = { id: 'eng' };
    const ops = { id: 'ops' };
    expect(refOutsideKeyTeams(narrowed, plan, { team: eng, user: { id: 'u-9' } })).toBeUndefined();
    expect(refOutsideKeyTeams(narrowed, plan, { team: ops })?.location.key).toBe('team');
    expect(
      refOutsideKeyTeams(narrowed, plan, {
        team: eng,
        status: { id: 's', teamId: 'eng' },
        labels: [
          { id: 'l1', teamId: null },
          { id: 'l2', teamId: 'ops' },
        ],
      }),
    ).toMatchObject({ location: { key: 'labels' }, index: 1 });
  });
});

// SPEC-060 §4.1, AC-9: only null means every team. The expected sets are written as plain
// filters here, not taken from `narrowToKeyTeams`.
describe('narrowing never widens (AC-9, property)', () => {
  const ids = ['t1', 't2', 't3', 't4', 't5'];
  const teamArb = fc.constantFrom(...ids);
  const membershipsArb = fc.uniqueArray(fc.record({ teamId: teamArb, private: fc.boolean() }), {
    selector: (m) => m.teamId,
    maxLength: 5,
  });
  const limitArb = fc.option(fc.uniqueArray(teamArb, { maxLength: 5 }), { nil: null });
  const publicArb = fc.uniqueArray(teamArb, { maxLength: 5 });

  it('keeps no team group, membership or public team outside the key, and an empty list keeps none', () => {
    fc.assert(
      fc.property(membershipsArb, publicArb, limitArb, (memberships, publicTeams, limit) => {
        const actor = actorFor(
          { id: 'u-1', memberships, publicTeams },
          { kind: 'api', apiKey: key({ teamIds: limit }) },
        );
        const narrowed = narrowToKeyTeams(actor);
        const inLimit = (id: string) => limit === null || limit.includes(id);
        expect(narrowed.memberOf).toEqual(actor.memberOf.filter(inLimit));
        expect(narrowed.publicTeams).toEqual(actor.publicTeams.filter(inLimit));
        expect(narrowed.groups).toEqual(
          actor.groups.filter((g) => !g.startsWith('team:') || inLimit(g.slice('team:'.length))),
        );
        // Never more than its owner has.
        for (const g of narrowed.groups) expect(actor.groups).toContain(g);
        if (limit !== null && limit.length === 0) {
          expect(narrowed.groups.some((g) => g.startsWith('team:'))).toBe(false);
          expect(narrowed.memberOf).toEqual([]);
          expect(narrowed.publicTeams).toEqual([]);
        }
        if (limit === null) expect(narrowed).toBe(actor);
      }),
      propertyParameters({ seed: 60_009, numRuns: 300 }, { full: true }),
    );
  });

  it('reports a resolved reference outside the key, and none for a key for all teams', () => {
    fc.assert(
      fc.property(limitArb, fc.array(teamArb, { minLength: 1, maxLength: 4 }), (limit, teams) => {
        const actor = actorFor(
          { id: 'u-1', memberships: [] },
          { kind: 'api', apiKey: key({ teamIds: limit }) },
        );
        const labels = teams.map((teamId, i) => ({ id: `l${i}`, teamId }));
        const found = refOutsideKeyTeams(actor, refPlan(mutation), {
          team: { id: 't1' },
          labels,
        });
        const outsideAt = labels.findIndex((l) => limit !== null && !limit.includes(l.teamId));
        const teamOutside = limit !== null && !limit.includes('t1');
        if (teamOutside) expect(found?.location.key).toBe('team');
        else if (outsideAt >= 0)
          expect(found).toMatchObject({ location: { key: 'labels' }, index: outsideAt });
        else expect(found).toBeUndefined();
      }),
      propertyParameters({ seed: 60_010, numRuns: 300 }, { full: true }),
    );
  });

  it('gives a file reader no team limit only for a key for all teams', () => {
    fc.assert(
      fc.property(limitArb, (limit) => {
        const actor = actorFor(
          { id: 'u-1', memberships: [] },
          { kind: 'api', apiKey: key({ teamIds: limit }) },
        );
        expect(fileReaderOf(actor)?.keyTeamIds ?? null).toEqual(limit);
      }),
      propertyParameters({ seed: 60_011, numRuns: 100 }, { full: true }),
    );
  });
});

// SPEC-060 §4.1, AC-9: an empty list is a key for no team and only null is every team. These pin
// that at the SQL and the parameters without a database (AC-10's real-Postgres half is left for a
// later slice): each path must send `[]` through, never `null`.
describe('an empty team list reaches no team (SPEC-060 §4.1, unit side of AC-9 and AC-10)', () => {
  const emptyKey = actorFor(user, { kind: 'api', apiKey: key({ teamIds: [] }) });

  it('narrows an empty list to no team group, membership or public team', () => {
    const owner = actorFor(
      { ...user, publicTeams: ['eng', 'ops'] },
      { kind: 'api', apiKey: key({ teamIds: [] }) },
    );
    const narrowed = narrowToKeyTeams(owner);
    expect(narrowed).not.toBe(owner);
    expect(narrowed.groups).toEqual(['workspace', 'user:u-1']);
    expect(narrowed.memberOf).toEqual([]);
    expect(narrowed.publicTeams).toEqual([]);
  });

  it('reports every resolved team-bound reference as outside an empty list', () => {
    const plan = refPlan(mutation);
    expect(refOutsideKeyTeams(emptyKey, plan, { team: { id: 'eng' } })?.location.key).toBe('team');
    expect(
      refOutsideKeyTeams(emptyKey, plan, {
        team: { id: 'eng' },
        labels: [{ id: 'l', teamId: null }],
      })?.location.key,
    ).toBe('team');
    // Workspace-wide rows have no team, so no list can put them outside.
    expect(refOutsideKeyTeams(emptyKey, plan, { user: { id: 'u-9' } })).toBeUndefined();
  });

  describe('visibleTo', () => {
    const dialect = new PgDialect({ casing: 'snake_case' });
    const render = (actor: Parameters<typeof visibleTo>[0], team: boolean) => {
      const fragment = visibleTo(actor, issues.syncGroups, team ? issues.teamId : null);
      if (fragment === undefined) throw new Error('expected a condition');
      return dialect.sqlToQuery(fragment);
    };
    const forKey = (teamIds: readonly string[] | null) =>
      actorFor(user, { kind: 'api', apiKey: key({ teamIds }) });

    it('matches no team for [] (Drizzle renders inArray(col, []) as false)', () => {
      const { sql, params } = render(forKey([]), true);
      expect(sql).toBe('("issues"."sync_groups" && $1 and false)');
      expect(params).toHaveLength(1);
    });

    it('restricts to the teams of a list, and adds no team filter for null', () => {
      const list = render(forKey(['eng', 'sec']), true);
      expect(list.sql).toBe('("issues"."sync_groups" && $1 and "issues"."team_id" in ($2, $3))');
      expect(list.params.slice(1)).toEqual(['eng', 'sec']);
      expect(render(forKey(null), true).sql).toBe('"issues"."sync_groups" && $1');
    });

    it('adds no team filter without a team column, even for [] (the caller narrows another way)', () => {
      expect(render(forKey([]), false).sql).toBe('"issues"."sync_groups" && $1');
      expect(render(forKey([]), true).sql).not.toBe(render(forKey([]), false).sql);
    });

    it('leaves the system actor unfiltered', () => {
      expect(visibleTo(systemActor(), issues.syncGroups, issues.teamId)).toBeUndefined();
    });
  });

  describe('the reference lookups', () => {
    const ENG = '0190f0c0-0000-7000-8000-00000000e000';
    const ID = '0190f0c0-0000-7000-8000-0000000000a1';

    /** Answers every query with no rows and keeps its parameters. `lookup` then throws NOT_FOUND. */
    async function paramsOf(
      type: Parameters<typeof lookup>[0],
      value: string,
      teamIds: readonly string[] | null,
    ): Promise<unknown[]> {
      const calls: unknown[][] = [];
      const db = {
        query: (_text: string, params: unknown[] = []) => {
          calls.push(params);
          return Promise.resolve({ rows: [] });
        },
      };
      const actor = actorFor(user, { kind: 'api', apiKey: key({ teamIds }) });
      const ctx: LookupContext = { db: db as never, actor, path: ['x'], allowInactive: false };
      await expect(lookup(type, value, ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(calls).toHaveLength(1);
      return calls[0] ?? [];
    }

    /** [reference type, a value, the index of the key's teams among the parameters]. */
    const LOOKUPS = [
      ['TeamRef', ID, 2],
      ['TeamRef', 'ENG', 2],
      ['IssueRef', ID, 2],
      ['IssueRef', 'ENG-1', 2],
      ['CommentRef', ID, 2],
      ['AttachmentRef', ID, 2],
      ['LabelRef', ID, 2],
      ['LabelRef', 'Bug', 4],
    ] as const;

    it.each(LOOKUPS)(
      'sends [] as an empty array for %s %s, never as null',
      async (type, value, at) => {
        const params = await paramsOf(type, value, []);
        expect(params[at]).toEqual([]);
        expect(params[at]).not.toBeNull();
      },
    );

    it.each(LOOKUPS)(
      'sends the list for %s %s, and null only for a key for all teams',
      async (type, value, at) => {
        expect((await paramsOf(type, value, [ENG]))[at]).toEqual([ENG]);
        expect((await paramsOf(type, value, null))[at]).toBeNull();
      },
    );
  });
});

describe('one row and a plan of rows give the same answer (PLAN-022 S4, M6 review)', () => {
  const IN = 'team-in';
  const OUT = 'team-out';
  const rowsOf = (type: RefType): RefEntity[] =>
    type === 'TeamRef'
      ? [{ id: IN }, { id: OUT }]
      : [
          { id: 'row-1', teamId: IN },
          { id: 'row-1', teamId: OUT },
          { id: 'row-1', teamId: null },
          { id: 'row-1' },
        ];

  it.each(REF_TYPES.map((t) => [t] as const))(
    '%s agrees for a key with teamIds null, [] and a list',
    (type) => {
      for (const teamIds of [null, [], [IN]] as const) {
        const actor = actorFor(user, {
          kind: 'api',
          apiKey: key({ teamIds: teamIds === null ? null : [...teamIds] }),
        });
        for (const row of rowsOf(type)) {
          const location: RefLocation = {
            path: ['r'],
            key: 'r',
            type,
            many: false,
            allowInactive: false,
            allowDetached: false,
          };
          const single = refOutsideKeyTeams(actor, [location], { r: row }) !== undefined;
          const list =
            refOutsideKeyTeams(actor, [{ ...location, many: true }], { r: [row] as never }) !==
            undefined;
          expect(single, JSON.stringify([type, teamIds, row])).toBe(
            rowOutsideKeyTeams(actor, type, row),
          );
          expect(list).toBe(single);
        }
      }
    },
  );
});
