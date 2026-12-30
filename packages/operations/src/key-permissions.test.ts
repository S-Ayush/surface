// SPEC-060 §5.2, §5.3 and §5.6, AC-6, AC-7, AC-8, AC-24, AC-26: the lists a registry test pins, so
// every new operation, M2's included, stays a reviewed choice until someone adds it here.
//
// These are the *expected* answers, written out by hand. Never fill one in from what the registry
// says: a failing line is a question for a person (does a key need Write or Admin for it? may a key
// limited to some teams call it?), not a number to update.
import {
  bindPredicates,
  IssueRef,
  orAbsent,
  SURFACE_REF_KEY,
  SURFACE_REF_MODE_KEY,
  TeamRef,
  userActor,
  type ApiKeyScope,
} from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { isPublicOperation, toOpenApi } from './catalog.js';
import type { AnyOperation } from './define.js';
import { evaluatePermission } from './permission.js';
import { ALL_OPERATIONS } from './ops/index.js';
import { toJsonSchema, type JsonSchema } from './schema.js';
import { z } from 'zod';

const publicOps = ALL_OPERATIONS.filter(isPublicOperation);
const byName = (name: string): AnyOperation => {
  const found = ALL_OPERATIONS.find((op) => op.name === name);
  if (!found) throw new Error(`No operation named ${name}`);
  return found;
};
const names = (ops: readonly AnyOperation[]): string[] => ops.map((op) => op.name).sort();

describe('session-only operations (SPEC-060 §5.2, AC-6)', () => {
  const SESSION_ONLY = [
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
  ];

  it('are exactly the pinned list', () => {
    expect(names(ALL_OPERATIONS.filter((op) => op.sessionOnly === true))).toEqual(SESSION_ONLY);
  });

  it('include every operation that gives another person access', () => {
    // Adding someone to a team, making an invite or a reset link, and changing a role all hand
    // access to someone else, which revoking the key doesn't take back (Q5, Q10).
    const GIVES_ANOTHER_PERSON_ACCESS = [
      'invite.create',
      'team.addMember',
      'user.createResetLink',
      'user.setRole',
    ];
    for (const name of GIVES_ANOTHER_PERSON_ACCESS) {
      expect(byName(name).sessionOnly, name).toBe(true);
    }
  });

  it('include every operation with a secret output', () => {
    const secret = ALL_OPERATIONS.filter((op) => op.secretOutput !== undefined);
    expect(names(secret)).toEqual(['apiKey.create', 'invite.create', 'user.createResetLink']);
    for (const op of secret) expect(op.sessionOnly, op.name).toBe(true);
  });

  it('are marked in OpenAPI with x-surface-session-only, and nothing else is (AC-26)', () => {
    const paths = toOpenApi(publicOps, { version: '0.0.0' })['paths'] as Record<
      string,
      { post: Record<string, unknown> }
    >;
    const marked = Object.entries(paths)
      .filter(([, path]) => path.post['x-surface-session-only'] === true)
      .map(([path]) => path.replace('/api/ops/', ''))
      .sort();
    expect(marked).toEqual(SESSION_ONLY);
    for (const [, path] of Object.entries(paths)) {
      const flag = path.post['x-surface-session-only'];
      expect(flag === undefined || flag === true).toBe(true);
    }
  });
});

describe('destructive operations (SPEC-060 §5.2, AC-7)', () => {
  it('count role changes and leaving a team as destructive', () => {
    expect(byName('user.setRole').destructive).toBe(true);
    expect(byName('team.leave').destructive).toBe(true);
  });
});

describe('the permission of every public operation that is not session-only (SPEC-060 §5.6, AC-24)', () => {
  // `write+create_issues` means Write, or the one Create permission that names this operation.
  const PINNED: Readonly<Record<string, string>> = {
    // Queries: Read
    // SPEC-060 §6.1: a key that can read may read the API settings (not session-only).
    'apiSettings.get': 'read',
    'comment.list': 'read',
    'issue.count': 'read',
    'issue.get': 'read',
    'issue.groupBy': 'read',
    'issue.list': 'read',
    'issue.listDeleted': 'read',
    // SPEC-040 §6 (PLAN-040 S4): a query; visibility and the key's teams are in its SQL.
    'issue.lookup': 'read',
    'issue.search': 'read',
    'label.list': 'read',
    'template.get': 'read',
    'template.list': 'read',
    // SPEC-042 §6: who may act is the handler's rule; the key needs Write to change anything.
    'triage.list': 'read',
    'label.usage': 'read',
    'status.list': 'read',
    'team.suggestKey': 'read',
    'user.get': 'read',
    'user.list': 'read',
    'user.me': 'read',
    // SPEC-021 §5.2: views are read with Read; a limited key never reaches a personal view.
    'view.get': 'read',
    'view.list': 'read',
    'workspace.get': 'read',
    // Operations nobody but an Admin may run: Admin (which doesn't include Write)
    'audit.list': 'admin',
    'invite.list': 'admin',
    'invite.revoke': 'admin',
    'issue.purge': 'admin',
    'workspace.update': 'admin',
    // Mutations: Write, and for the two creates also their Create permission
    'attachment.createFile': 'write',
    'attachment.createLink': 'write',
    'attachment.delete': 'write',
    'attachment.update': 'write',
    'comment.create': 'write+create_comments',
    'comment.delete': 'write',
    'comment.reopen': 'write',
    'comment.resolve': 'write',
    'comment.update': 'write',
    'draft.discard': 'write',
    'draft.save': 'write',
    'issue.bulkCreate': 'write',
    'issue.bulkUpdate': 'write',
    'issue.bulkDelete': 'write',
    'issue.bulkRestore': 'write',
    'issue.create': 'write+create_issues',
    'issue.delete': 'write',
    'issue.moveTeam': 'write',
    'issue.moveTeamPreview': 'read',
    'issue.restore': 'write',
    'issue.update': 'write',
    'issue.updateDescription': 'write',
    'triage.accept': 'write',
    'triage.decline': 'write',
    'triage.snooze': 'write',
    'label.archive': 'write',
    'label.create': 'write',
    'template.create': 'write',
    'template.delete': 'write',
    'template.update': 'write',
    'label.delete': 'write',
    'label.moveToWorkspace': 'write',
    'label.unarchive': 'write',
    'label.update': 'write',
    'reaction.set': 'write',
    'status.create': 'write',
    'status.delete': 'write',
    'status.reorder': 'write',
    'status.update': 'write',
    'team.create': 'write',
    'team.join': 'write',
    'team.leave': 'write',
    'team.removeMember': 'write',
    'team.setDefaultStatus': 'write',
    'team.setEstimates': 'write',
    'team.update': 'write',
    'team.updateAutomations': 'write',
    'team.updateCycleSettings': 'write',
    'team.updateTriage': 'write',
    'cycle.list': 'read',
    'cycle.get': 'read',
    'cycle.progress': 'read',
    'cycle.update': 'write',
    'relation.list': 'read',
    'relation.create': 'write',
    'relation.delete': 'write',
    'project.list': 'read',
    'project.get': 'read',
    'project.progress': 'read',
    'project.create': 'write',
    'project.update': 'write',
    'project.updateOverview': 'write',
    'project.addTeam': 'write',
    'project.removeTeam': 'write',
    'project.addMember': 'write',
    'project.removeMember': 'write',
    'project.delete': 'write',
    'project.restore': 'write',
    'milestone.create': 'write',
    'milestone.update': 'write',
    'milestone.delete': 'write',
    'user.updatePreferences': 'write',
    'user.updateProfile': 'write',
    // SPEC-021 §6 (PLAN-021 S7a): Write; a limited key still can't touch workspace or personal views.
    'view.create': 'write',
    'view.update': 'write',
    'view.delete': 'write',
    'view.setDefaultDisplay': 'write',
    // SPEC-021 §5.2: a key writes only the user's own display rows; PLAN-021 S5.
    'viewPreference.reset': 'write',
    'viewPreference.set': 'write',
    // SPEC-021 §6 (PLAN-021 S6): the user's own favorites.
    'favorite.add': 'write',
    'favorite.list': 'read',
    'favorite.remove': 'write',
    'favorite.reorder': 'write',
    // SPEC-023 §5.2: Write, and the user's own recents only (PLAN-023 S10; checked in PLAN-060 S7).
    'recent.record': 'write',
    'recent.remove': 'write',
    // SPEC-043 §5.3: a limited key reads workspace documents and never writes them.
    'document.create': 'write',
    'document.delete': 'write',
    'document.get': 'read',
    'document.list': 'read',
    'document.restore': 'write',
    'document.update': 'write',
    'document.updateBody': 'write',
    'resourceLink.create': 'write',
    'resourceLink.delete': 'write',
    'resourceLink.update': 'write',
    // SPEC-040 §6 (PLAN-040 S4): the owner's own inbox.
    'notification.list': 'read',
    'notification.markRead': 'write',
    'notification.markAllRead': 'write',
    'notification.snooze': 'write',
    'notification.delete': 'write',
    'notification.deleteRead': 'write',
    'notification.updateSettings': 'write',
    'subscription.set': 'write',
  };

  const actual = (op: AnyOperation): string => {
    const level = op.keyPermission ?? (op.kind === 'query' ? 'read' : 'write');
    return op.createKeyPermission === undefined ? level : `${level}+${op.createKeyPermission}`;
  };

  it('has an entry for every such operation and for nothing else, so a new one must be chosen', () => {
    const covered = names(publicOps.filter((op) => op.sessionOnly !== true));
    expect(Object.keys(PINNED).sort()).toEqual(covered);
  });

  it.each(Object.entries(PINNED))('pins %s as %s', (name, expected) => {
    expect(actual(byName(name))).toBe(expected);
  });

  it('gives no session-only operation a key permission to choose', () => {
    for (const op of ALL_OPERATIONS.filter((o) => o.sessionOnly === true)) {
      expect(op.keyPermission, op.name).toBeUndefined();
      expect(op.createKeyPermission, op.name).toBeUndefined();
    }
  });

  it('asks for Admin only where nobody but an Admin may run the operation', () => {
    const owner = (role: 'admin' | 'member') => userActor({ userId: 'u1', role, memberships: [] });
    // Without any refs: these five need none.
    for (const name of [
      'audit.list',
      'invite.list',
      'invite.revoke',
      'issue.purge',
      'workspace.update',
    ]) {
      const op = byName(name);
      expect(evaluatePermission(op, owner('member'), {}, {}).allowed, name).toBe(false);
      expect(evaluatePermission(op, owner('admin'), {}, {}).allowed, name).toBe(true);
    }
    // And no Admin-level operation can be run by a member, so Admin never needs a second rule.
    const admins = names(publicOps.filter((op) => op.keyPermission === 'admin'));
    expect(admins).toEqual([
      'audit.list',
      'invite.list',
      'invite.revoke',
      'issue.purge',
      'workspace.update',
    ]);
  });
});

describe('keys limited to some teams (SPEC-060 §5.3, AC-8)', () => {
  const TEAM_REF_TYPES = new Set([
    'TeamRef',
    'StatusRef',
    'LabelRef',
    'CycleRef',
    'IssueRef',
    'CommentRef',
    'AttachmentRef',
  ]);

  /**
   * Whether the input names a team, or a row that belongs to one (`teamIdOf` in the server). A
   * lenient reference (`x-surface-ref-mode`) doesn't count: when it is absent it names no team, so
   * an operation whose only team references are lenient still needs its answer below. This is the
   * coordinator's reading of SPEC-060 §5.3, not a decision by the user; PLAN-022 S4's forms and
   * every later operation follow it.
   */
  const hasTeamBoundRefIn = (input: z.ZodType): boolean => {
    const visit = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(visit);
      if (typeof node !== 'object' || node === null) return false;
      const schema = node as JsonSchema;
      const type = schema[SURFACE_REF_KEY];
      if (
        typeof type === 'string' &&
        TEAM_REF_TYPES.has(type) &&
        schema[SURFACE_REF_MODE_KEY] === undefined
      ) {
        return true;
      }
      return Object.values(schema).some(visit);
    };
    return visit(toJsonSchema(input, 'input'));
  };
  const hasTeamBoundRef = (op: AnyOperation): boolean => hasTeamBoundRefIn(op.input);

  it('ignores a lenient team reference, and counts a required one beside it', () => {
    const lenient = orAbsent(IssueRef).optional();
    expect(hasTeamBoundRefIn(z.object({ after: lenient }))).toBe(false);
    expect(hasTeamBoundRefIn(z.object({ after: orAbsent(TeamRef) }))).toBe(false);
    expect(hasTeamBoundRefIn(z.object({ issue: IssueRef }))).toBe(true);
    expect(hasTeamBoundRefIn(z.object({ issue: IssueRef, after: lenient }))).toBe(true);
    expect(hasTeamBoundRefIn(z.object({ after: lenient, issue: IssueRef }))).toBe(true);
  });

  // Every public mutation that isn't session-only and names no team-bound reference. A limited
  // key may call it, or not: the answer is SPEC-060 §5.3's, written out here.
  const NO_TEAM_REFERENCE: Readonly<Record<string, 'allowed' | 'refused'>> = {
    // `team.create` makes a team outside the key's limit.
    'team.create': 'refused',
    // The whole workspace's settings and invites.
    'workspace.update': 'refused',
    'invite.revoke': 'refused',
    // Changes the owner's account, not a team's data.
    'user.updateProfile': 'refused',
    // `user.updatePreferences` names a team (`homeTeam`), so it isn't here: SPEC-021 and SPEC-023
    // own its rules for a limited key (`teamOrder`, `homeTeamId`; SPEC-060 §5.4, M2).
    // The owner's own drafts, kept without resolving their ids (ADR-0025; SPEC-060 §5.3).
    'draft.discard': 'allowed',
    'draft.save': 'allowed',
    // All of its team references are lenient (PLAN-022 S9b), so by this test's reading it has none.
    // A limited key may call it, because every element is checked on its own: an issue outside the
    // key's teams is skipped as `NOT_FOUND` like an unknown one, before and after the locks, and a
    // call whose elements are all skipped changes nothing. M6 should confirm this answer
    // (SPEC-060 §5.3); it is the M2 batch's reading, not a decision by the user.
    'issue.bulkUpdate': 'allowed',
    // The same reading for the bulk lifecycle operations (PLAN-022 S11): `issues[]` is lenient.
    'issue.bulkDelete': 'allowed',
    'issue.bulkRestore': 'allowed',
    // SPEC-040 §5.3: the handler leaves a limited key only the rows whose record it sees; the
    // whole-inbox actions and the settings are refused.
    'notification.markRead': 'allowed',
    'notification.snooze': 'allowed',
    'notification.delete': 'allowed',
    'notification.markAllRead': 'refused',
    'notification.deleteRead': 'refused',
    'notification.updateSettings': 'refused',
  };

  // PLAN-060 S7: operations whose references aren't team-bound by the list above, so their answer
  // for a limited key isn't a predicate's. Each is limited another way, named here:
  // - ProjectRef, MilestoneRef: the executor's lookup finds a project only through a ProjectTeam
  //   row of an allowed team (SPEC-033 §5.4; `lookupProject` and `lookupMilestone`).
  // - ViewRef: `view.delete`'s own permission refuses personal and workspace views for a limited
  //   key (SPEC-021 §5.2).
  // - FavoriteRef: the handler hides a favorite whose target a limited key can't see (SPEC-021 §5.2).
  // - RecentRef: not limited by team at all. It resolves only the actor's own rows (SPEC-023 §5.2).
  // This is the coordinator's reading of the specs, not a decision by the user. The proof for
  // projects and milestones is `api-key-planning-leak.int.test.ts` (written 2026-12-25, see
  // PLAN-060 S7 for whether it has run); the other leak files test private teams for sessions.
  const LEFT_TO_REFERENCE: Readonly<Record<string, string>> = {
    'milestone.create': 'ProjectRef',
    'milestone.delete': 'MilestoneRef',
    'milestone.update': 'MilestoneRef',
    'project.addMember': 'ProjectRef',
    'project.delete': 'ProjectRef',
    'project.removeMember': 'ProjectRef',
    'project.restore': 'ProjectRef',
    'project.update': 'ProjectRef',
    'project.updateOverview': 'ProjectRef',
    'view.delete': 'ViewRef',
    'favorite.reorder': 'FavoriteRef',
    'recent.remove': 'RecentRef',
    // SPEC-043 §5.3: the lookup narrows team and project rows, and the permission refuses a
    // write to a workspace document (`document.test.ts`).
    'document.delete': 'DocumentRef',
    'document.restore': 'DocumentRef',
    'document.update': 'DocumentRef',
    'document.updateBody': 'DocumentRef',
    'resourceLink.delete': 'ResourceLinkRef',
    'resourceLink.update': 'ResourceLinkRef',
  };

  const refTypesOf = (input: z.ZodType): Set<string> => {
    const found = new Set<string>();
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node !== 'object' || node === null) return;
      const schema = node as JsonSchema;
      const type = schema[SURFACE_REF_KEY];
      if (typeof type === 'string') found.add(type);
      Object.values(schema).forEach(visit);
    };
    visit(toJsonSchema(input, 'input'));
    return found;
  };

  it('lists every public, non-session-only mutation with no team reference, and nothing else', () => {
    const found = publicOps.filter(
      (op) =>
        op.kind === 'mutation' &&
        op.sessionOnly !== true &&
        !hasTeamBoundRef(op) &&
        LEFT_TO_REFERENCE[op.name] === undefined,
    );
    expect(names(found)).toEqual(Object.keys(NO_TEAM_REFERENCE).sort());
  });

  // A new reference type must be argued for here, not copied: only these have a known limit.
  const NARROWED_REFERENCE_TYPES = new Set([
    'ProjectRef',
    'MilestoneRef',
    'ViewRef',
    'FavoriteRef',
    'RecentRef',
    'DocumentRef',
    'ResourceLinkRef',
  ]);

  it('leaves an operation to its reference only when it has that reference, and no team-bound one', () => {
    expect([...new Set(Object.values(LEFT_TO_REFERENCE))].sort()).toEqual(
      [...NARROWED_REFERENCE_TYPES].sort(),
    );
    for (const [name, type] of Object.entries(LEFT_TO_REFERENCE)) {
      const op = byName(name);
      expect(op.kind, name).toBe('mutation');
      expect(op.sessionOnly, name).not.toBe(true);
      expect(hasTeamBoundRef(op), name).toBe(false);
      expect(refTypesOf(op.input), name).toContain(type);
      expect(Object.keys(NO_TEAM_REFERENCE), name).not.toContain(name);
    }
  });

  const limited: ApiKeyScope = {
    id: 'k',
    permissions: null,
    teamIds: ['eng'],
    allowDestructive: true,
  };
  const actorWith = (apiKey: ApiKeyScope) =>
    userActor({
      userId: 'u1',
      role: 'admin',
      memberships: [{ teamId: 'eng', private: false }],
      via: { kind: 'api', apiKey },
    });

  it.each(Object.entries(NO_TEAM_REFERENCE))(
    'treats %s as %s for a limited key',
    (name, answer) => {
      const op = byName(name);
      const refs = {};
      const mutationInput = {};
      expect(evaluatePermission(op, actorWith(limited), refs, mutationInput).allowed).toBe(
        answer === 'allowed',
      );
      expect(
        evaluatePermission(op, actorWith({ ...limited, teamIds: null }), refs, mutationInput)
          .allowed,
      ).toBe(true);
    },
  );

  // The operations of §5.3's table, each with its own reason (`invite.list` is a query).
  const REASONS: Readonly<Record<string, string>> = {
    'team.create': 'create teams',
    'workspace.update': 'change workspace settings',
    'invite.list': 'list invites',
    'invite.revoke': 'revoke invites',
    'user.updateProfile': 'change your profile',
  };

  it.each(Object.entries(REASONS))(
    'refuses a limited key with its own reason on %s',
    (name, action) => {
      const result = evaluatePermission(byName(name), actorWith(limited), {}, {});
      expect(result).toEqual({
        allowed: false,
        reason: `This API key is limited to some teams, so it can't ${action}. Use a key for all teams.`,
      });
      // An empty list is a key for no team, never for all of them (SPEC-060 §4.1).
      expect(
        evaluatePermission(byName(name), actorWith({ ...limited, teamIds: [] }), {}, {}),
      ).toEqual(result);
      expect(
        evaluatePermission(byName(name), actorWith({ ...limited, teamIds: null }), {}, {}).allowed,
      ).toBe(true);
    },
  );

  // PLAN-021 S5 (SPEC-021 §5.2): the two preference operations name team, view and label
  // references, so a limited key's rule for them is the executor's (TeamRef and LabelRef by
  // `teamIdOf`, ViewRef by its lookup). A My issues target names no team: SPEC-021 §5.2 lists only
  // personal views and other teams' targets as `NOT_FOUND`, so a limited key may set or reset it
  // (its display is still checked against the key's own visibility, item 1).
  it.each(['viewPreference.set', 'viewPreference.reset'])(
    'leaves %s to the references for a limited key, and allows a My issues target',
    (name) => {
      const op = byName(name);
      expect(hasTeamBoundRef(op), name).toBe(true);
      const input = { target: { myIssues: 'assigned' } };
      expect(evaluatePermission(op, actorWith(limited), {}, input).allowed).toBe(true);
      expect(
        evaluatePermission(op, actorWith({ ...limited, teamIds: [] }), {}, input).allowed,
      ).toBe(true);
      expect(op.sessionOnly).toBeUndefined();
    },
  );

  it('keeps the workspace-label rule, with the message of SPEC-010 E15 as SPEC-060 §5.3 changed it', () => {
    const bound = bindPredicates(actorWith(limited));
    expect(bound.p.allTeamsKey('change workspace labels')).toBe(false);
    expect(bound.reason()).toBe(
      "This API key is limited to some teams, so it can't change workspace labels. Use a key for all teams.",
    );
  });
});

// SPEC-060 §5.6: the answer a key that can't read gets. Written out by hand, like the lists above.
describe('createOnlyFields (SPEC-060 §5.6, AC-25)', () => {
  const EXPECTED: Record<string, readonly string[]> = {
    'issue.create': ['id', 'identifier', 'url'],
    'comment.create': ['id'],
  };

  it('is set on exactly the operations a Create permission allows, to the fields SPEC-060 names', () => {
    const withCreate = ALL_OPERATIONS.filter((op) => op.createKeyPermission !== undefined);
    expect(names(withCreate)).toEqual(Object.keys(EXPECTED).sort());
    for (const [name, fields] of Object.entries(EXPECTED)) {
      expect(byName(name).createOnlyFields, name).toEqual(fields);
    }
    expect(names(ALL_OPERATIONS.filter((op) => op.createOnlyFields !== undefined))).toEqual(
      Object.keys(EXPECTED).sort(),
    );
  });

  it('lists only top-level fields the output has', () => {
    for (const [name, fields] of Object.entries(EXPECTED)) {
      const output = toJsonSchema(byName(name).output, 'output');
      const properties = Object.keys(output.properties ?? {});
      for (const field of fields) expect(properties, `${name}.${field}`).toContain(field);
    }
  });
});
