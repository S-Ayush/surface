// SPEC-003 §5 / permissions.md: actors, sync groups and the predicate helper `p`.
import { describe, expect, it } from 'vitest';
import {
  bindPredicates,
  canSeeGroups,
  keyCannotRead,
  keyOperationProblem,
  READ_ONLY_MESSAGE,
  keyTeamLimit,
  permissionsCover,
  syncGroupsFor,
  systemActor,
  userActor,
  visibleGroups,
  type Actor,
  type ApiKeyScope,
  type KeyOperation,
} from './permissions.js';

const ENG = { id: 'team-eng', name: 'Engineering', syncGroups: ['workspace'] };
const SEC = { id: 'team-sec', name: 'Security', syncGroups: ['team:team-sec'] };
const OPS = { id: 'team-ops', name: 'Operations', syncGroups: ['workspace'] };

const member = userActor({
  userId: 'u-1',
  role: 'member',
  memberships: [
    { teamId: ENG.id, private: false },
    { teamId: SEC.id, private: true },
  ],
});
const admin = userActor({ userId: 'u-2', role: 'admin', memberships: [] });

describe('actors', () => {
  it('gives a user the workspace group, their own group, and their private teams', () => {
    expect(
      syncGroupsFor('u-1', [
        { teamId: 't1', private: false },
        { teamId: 't2', private: true },
      ]),
    ).toEqual(['workspace', 'user:u-1', 'team:t2']);
  });

  it('records every membership, public or private, for teamMember checks', () => {
    expect(member).toEqual({
      kind: 'user',
      userId: 'u-1',
      role: 'member',
      groups: ['workspace', 'user:u-1', 'team:team-sec'],
      publicTeams: [],
      memberOf: ['team-eng', 'team-sec'],
    });
  });

  it('builds API and MCP actors that act as their owner, narrowed by the key', () => {
    const apiKey = {
      id: 'key-1',
      permissions: ['read'] as const,
      teamIds: null,
      allowDestructive: false,
    };
    const actor = userActor({
      userId: 'u-1',
      role: 'admin',
      memberships: [],
      via: { kind: 'mcp', apiKey },
    });
    expect(actor).toMatchObject({ kind: 'mcp', userId: 'u-1', role: 'admin', apiKey });
  });

  it('keeps the session a signed-in user acts through, but never for an API key', () => {
    const signedIn = userActor({
      userId: 'u-1',
      role: 'member',
      memberships: [],
      sessionId: 's-1',
    });
    expect(signedIn.sessionId).toBe('s-1');
    const apiKey = {
      id: 'key-1',
      permissions: ['read'] as const,
      teamIds: null,
      allowDestructive: false,
    };
    const viaKey = userActor({
      userId: 'u-1',
      role: 'member',
      memberships: [],
      via: { kind: 'api', apiKey },
      sessionId: 's-1',
    });
    expect(viaKey).not.toHaveProperty('sessionId');
  });

  it('has a frozen system actor with no user and no groups', () => {
    expect(systemActor()).toEqual({ kind: 'system', groups: [], publicTeams: [], memberOf: [] });
    expect(Object.isFrozen(systemActor())).toBe(true);
  });

  it('sees a row when any of its groups is the actor’s; the system actor sees everything', () => {
    expect(canSeeGroups(member, ['team:team-sec'])).toBe(true);
    expect(canSeeGroups(admin, ['team:team-sec'])).toBe(false);
    expect(canSeeGroups(admin, [])).toBe(false);
    expect(canSeeGroups(systemActor(), ['team:anything'])).toBe(true);
  });

  it('sees every public team’s group, though it is no home group (SPEC-011 §5.6)', () => {
    const actor = userActor({
      userId: 'u-1',
      role: 'member',
      memberships: [{ teamId: 't-sec', private: true }],
      publicTeams: ['t-eng', 't-des'],
    });
    expect(actor.groups).toEqual(['workspace', 'user:u-1', 'team:t-sec']);
    expect(visibleGroups(actor)).toEqual([
      'workspace',
      'user:u-1',
      'team:t-sec',
      'team:t-eng',
      'team:t-des',
    ]);
    expect(canSeeGroups(actor, ['team:t-des'])).toBe(true);
    expect(canSeeGroups(actor, ['team:t-other'])).toBe(false);
  });
});

describe('predicates', () => {
  const pFor = (actor: Actor) => bindPredicates(actor);

  it('any() passes for users and fails without a user', () => {
    expect(pFor(member).p.any()).toBe(true);
    const anonymous: Actor = { kind: 'user', groups: [], publicTeams: [], memberOf: [] };
    const bound = pFor(anonymous);
    expect(bound.p.any()).toBe(false);
    expect(bound.allowedWho()).toEqual(['signed-in users']);
  });

  it('admin() checks the role', () => {
    expect(pFor(admin).p.admin()).toBe(true);
    const bound = pFor(member);
    expect(bound.p.admin()).toBe(false);
    expect(bound.allowedWho()).toEqual(['Admins']);
  });

  it('self() matches the actor’s own user row', () => {
    expect(pFor(member).p.self({ id: 'u-1' })).toBe(true);
    expect(pFor(member).p.self({ id: 'u-2' })).toBe(false);
  });

  it('teamMember() checks memberships of public and private teams, naming the team', () => {
    expect(pFor(member).p.teamMember(ENG)).toBe(true);
    expect(pFor(member).p.teamMember(SEC)).toBe(true);
    const bound = pFor(member);
    expect(bound.p.teamMember(OPS)).toBe(false);
    expect(bound.allowedWho()).toEqual(['members of Operations']);
  });

  it('canSee() compares the row’s sync groups with the actor’s', () => {
    expect(pFor(member).p.canSee(SEC)).toBe(true);
    expect(pFor(admin).p.canSee(SEC)).toBe(false);
    expect(pFor(admin).p.canSee({ id: 'x' })).toBe(false);
  });

  it('owner() reads creatorId, or the field named', () => {
    expect(pFor(member).p.owner({ id: 'c', creatorId: 'u-1' })).toBe(true);
    expect(pFor(member).p.owner({ id: 'c', creatorId: 'u-2' })).toBe(false);
    const bound = pFor(member);
    expect(bound.p.owner({ id: 'v', ownerId: 'u-2' }, 'ownerId')).toBe(false);
    expect(bound.allowedWho()).toEqual(['its owner']);
  });

  it('fails every predicate for a missing reference', () => {
    const { p } = pFor(admin);
    expect([
      p.self(undefined),
      p.teamMember(undefined),
      p.canSee(undefined),
      p.owner(undefined),
    ]).toEqual([false, false, false, false]);
  });

  it('requires every row of a list to pass, and fails an empty list', () => {
    expect(pFor(member).p.teamMember([ENG, SEC])).toBe(true);
    expect(pFor(member).p.teamMember([ENG, OPS])).toBe(false);
    expect(pFor(member).p.teamMember([])).toBe(false);
  });

  it('passes every predicate for the system actor', () => {
    const { p } = pFor(systemActor());
    expect([
      p.any(),
      p.admin(),
      p.self(undefined),
      p.teamMember(OPS),
      p.canSee(SEC),
      p.owner({ id: 'x' }),
    ]).toEqual([true, true, true, true, true, true]);
  });

  it('records each failed audience once, in call order', () => {
    const bound = pFor(member);
    const allowed = bound.p.admin() || bound.p.teamMember(OPS) || bound.p.admin();
    expect(allowed).toBe(false);
    expect(bound.allowedWho()).toEqual(['Admins', 'members of Operations']);
  });
});

// SPEC-060 §4.1, §5.6: null is full access, and a list never is.
describe('key permissions', () => {
  const op = (overrides: Partial<KeyOperation> = {}): KeyOperation => ({
    name: 'issue.update',
    kind: 'mutation',
    destructive: false,
    ...overrides,
  });
  const keyActor = (permissions: ApiKeyScope['permissions']) =>
    userActor({
      userId: 'u-1',
      role: 'admin',
      memberships: [],
      via: {
        kind: 'api',
        apiKey: { id: 'k', permissions, teamIds: null, allowDestructive: false },
      },
    });

  it('reads an empty list as no permission at all, never as full access', () => {
    expect(permissionsCover([], op())).toBe(false);
    expect(permissionsCover([], op({ kind: 'query', name: 'issue.get' }))).toBe(false);
    expect(permissionsCover(null, op())).toBe(true);
    expect(keyOperationProblem(op(), keyActor([]))).toMatch(/needs the Write permission/);
  });

  // SPEC-060 §5.6: a key actor with no key details fails closed. Real keys always have a scope.
  it('refuses every operation to an API or MCP actor with no key details', () => {
    const NO_KEY = `This request has no API key permissions, so it can't run issue.get. Use a valid API key.`;
    for (const kind of ['api', 'mcp'] as const) {
      const actor: Actor = { ...member, kind };
      expect(actor.apiKey).toBeUndefined();
      expect(keyOperationProblem(op({ kind: 'query', name: 'issue.get' }), actor)).toBe(NO_KEY);
      expect(keyOperationProblem(op({ name: 'issue.update' }), actor)).toMatch(/no API key/);
      expect(keyOperationProblem(op({ keyPermission: 'admin' }), actor)).toMatch(/no API key/);
      // Session-only operations keep their own message.
      expect(keyOperationProblem(op({ name: 'user.setRole', sessionOnly: true }), actor)).toBe(
        "user.setRole can't be run with an API key. Sign in to Surface to do this.",
      );
    }
    // User and system actors are not subject to it.
    expect(keyOperationProblem(op(), member)).toBeUndefined();
    expect(keyOperationProblem(op(), systemActor())).toBeUndefined();
  });

  // SPEC-061 §4.8: the address, not the stored key, makes an actor read-only.
  it('refuses every mutation to a read-only actor, whatever the key allows, and judges queries as before', () => {
    const readOnly = (permissions: ApiKeyScope['permissions'], allowDestructive = true) =>
      userActor({
        userId: 'u-1',
        role: 'admin',
        memberships: [],
        via: {
          kind: 'mcp',
          apiKey: { id: 'k', permissions, teamIds: null, allowDestructive, readOnly: true },
        },
      });
    const READ_ONLY = 'This is the read-only MCP address. Use /mcp to make changes.';
    expect(READ_ONLY_MESSAGE).toBe(READ_ONLY);
    for (const permissions of [
      null,
      ['read', 'write', 'admin'],
      ['write'],
      ['create_issues'],
    ] as const) {
      expect(keyOperationProblem(op(), readOnly(permissions))).toBe(READ_ONLY);
      expect(keyOperationProblem(op({ destructive: true }), readOnly(permissions))).toBe(READ_ONLY);
      expect(keyOperationProblem(op({ keyPermission: 'admin' }), readOnly(permissions))).toBe(
        READ_ONLY,
      );
    }
    // A query is judged exactly as on /mcp: the mark only takes access away.
    const query = op({ kind: 'query', name: 'issue.get' });
    expect(keyOperationProblem(query, readOnly(null))).toBeUndefined();
    expect(keyOperationProblem(query, readOnly(['read']))).toBeUndefined();
    expect(keyOperationProblem(query, readOnly(['create_issues']))).toMatch(/needs the Read/);
    // Session-only keeps its own message; the mark never applies to a session actor.
    expect(
      keyOperationProblem(op({ name: 'user.setRole', sessionOnly: true }), readOnly(null)),
    ).toBe("user.setRole can't be run with an API key. Sign in to Surface to do this.");
    expect(keyOperationProblem(op(), member)).toBeUndefined();
  });

  it('needs an Admin owner for Admin operations, with full access too (E21)', () => {
    const owned = (role: 'admin' | 'member', permissions: ApiKeyScope['permissions']) =>
      userActor({
        userId: 'u-1',
        role,
        memberships: [],
        via: {
          kind: 'api',
          apiKey: { id: 'k', permissions, teamIds: null, allowDestructive: true },
        },
      });
    const adminOp = op({ name: 'workspace.update', keyPermission: 'admin' });
    const NOT_ADMIN = "workspace.update needs an Admin. This API key's owner isn't one.";
    expect(keyOperationProblem(adminOp, owned('member', null))).toBe(NOT_ADMIN);
    expect(keyOperationProblem(adminOp, owned('member', ['admin']))).toBe(NOT_ADMIN);
    expect(keyOperationProblem(adminOp, owned('admin', null))).toBeUndefined();
    expect(keyOperationProblem(adminOp, owned('admin', ['admin']))).toBeUndefined();
    // A Member-owned full-access key still runs everything that isn't Admin.
    expect(keyOperationProblem(op(), owned('member', null))).toBeUndefined();
  });

  it('detects a key that can only create', () => {
    expect(keyCannotRead({ permissions: ['create_issues', 'create_comments'] })).toBe(true);
    expect(keyCannotRead({ permissions: ['create_issues', 'read'] })).toBe(false);
    expect(keyCannotRead({ permissions: [] })).toBe(false);
    expect(keyCannotRead({ permissions: null })).toBe(false);
  });

  it('treats an empty teamIds list as a limit, and only null as every team', () => {
    const limited = (teamIds: readonly string[] | null) =>
      userActor({
        userId: 'u-1',
        role: 'admin',
        memberships: [],
        via: {
          kind: 'api',
          apiKey: { id: 'k', permissions: null, teamIds, allowDestructive: false },
        },
      });
    expect(keyTeamLimit(limited(null))).toBeNull();
    expect(keyTeamLimit(limited([]))).toEqual([]);
    expect(keyTeamLimit(member)).toBeNull();
    const refuse = (actor: Actor) => bindPredicates(actor).p.allTeamsKey('create teams');
    expect(refuse(limited(null))).toBe(true);
    expect(refuse(limited([]))).toBe(false);
    expect(refuse(limited(['t']))).toBe(false);
    expect(refuse(member)).toBe(true);
    expect(refuse(systemActor())).toBe(true);
  });
});
