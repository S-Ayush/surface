/**
 * Actors and permission predicates (SPEC-003 §5, permissions.md). Shared by the server
 * executor and the client's command-menu pre-check, so both apply the same rules.
 */
import type { RefEntity } from './refs.js';

export type ActorKind = 'user' | 'api' | 'mcp' | 'system';
export type Role = 'admin' | 'member';

/**
 * The permissions a key can hold (SPEC-060 §5.6). Linear's names; what each allows is Surface's
 * and is decided by `keyOperationProblem` below.
 */
export const KEY_PERMISSIONS = [
  'read',
  'write',
  'admin',
  'create_issues',
  'create_comments',
] as const;
export type KeyPermission = (typeof KEY_PERMISSIONS)[number];

/** What an API key may do (permissions.md §3.5, SPEC-060 §4.1). Wired to real keys in M6. */
export interface ApiKeyScope {
  /** The key's id, recorded as `actor.apiKeyId` in events and audit (events.md envelope). */
  readonly id: string;
  /**
   * `null` means full access. A list never does: an empty one allows nothing (SPEC-060 §4.1,
   * "null and empty must never be confused").
   */
  readonly permissions: readonly KeyPermission[] | null;
  /**
   * Teams the key is limited to. **`null` means every team.** A list, even an empty one, reaches
   * only the teams it names, so clearing it can never widen a key (SPEC-060 §4.1).
   */
  readonly teamIds: readonly string[] | null;
  readonly allowDestructive: boolean;
  /**
   * Set for a request that came in on `/mcp/readonly` (SPEC-061 §4.3): every mutation is refused,
   * whatever the key's permissions say. A property of the address, never of the stored key.
   */
  readonly readOnly?: boolean;
}

/** The teams a key is limited to, or `null` when the actor has no key or the key covers every team. */
export function keyTeamLimit(actor: Pick<Actor, 'apiKey'>): readonly string[] | null {
  return actor.apiKey?.teamIds ?? null;
}

/**
 * Who runs an operation. `api` and `mcp` actors act as their key's owner (`userId`, `role`),
 * narrowed by `apiKey`. The system actor (automations, jobs) is not subject to checks.
 */
export interface Actor {
  readonly kind: ActorKind;
  readonly userId?: string;
  readonly role?: Role;
  /**
   * The actor's **home** sync groups (permissions.md §2): `workspace`, `user:<id>` and each
   * private team they are a member of. A sync connection always has these. Visibility filters use
   * `visibleGroups(actor)`, which adds every public team's group (SPEC-011 §5.6).
   */
  readonly groups: readonly string[];
  /**
   * Ids of every public team in the workspace, when the actor was built (SPEC-011 §5.6, §5.7).
   * Their issues are in `team:<id>`, which any active user may see but which is not a home group:
   * a sync connection receives it only while its client subscribes to the team.
   */
  readonly publicTeams: readonly string[];
  /**
   * Ids of every team the user is a member of, public or private. `p.teamMember` needs this
   * because public-team membership is not a sync group.
   */
  readonly memberOf: readonly string[];
  readonly apiKey?: ApiKeyScope;
  /**
   * The session a `user` actor signed in with, so "Revoke all others" and a password change
   * can keep it (PLAN-001 S3 follow-up). Absent for API keys, MCP and the system.
   */
  readonly sessionId?: string;
}

export const WORKSPACE_GROUP = 'workspace';
export const teamGroup = (teamId: string): string => `team:${teamId}`;
export const userGroup = (userId: string): string => `user:${userId}`;

export interface Membership {
  readonly teamId: string;
  readonly private: boolean;
}

/** Sync groups of an active user: workspace, their own, and each private team they belong to. */
export function syncGroupsFor(userId: string, memberships: readonly Membership[]): string[] {
  return [
    WORKSPACE_GROUP,
    userGroup(userId),
    ...memberships.filter((m) => m.private).map((m) => teamGroup(m.teamId)),
  ];
}

export interface UserActorInput {
  readonly userId: string;
  readonly role: Role;
  readonly memberships: readonly Membership[];
  /**
   * Every public team's id (SPEC-011 §5.6). The server reads them with the session; the web
   * client's pre-check actor needs none, since nothing there filters issues by them.
   */
  readonly publicTeams?: readonly string[];
  /** Set for API and MCP calls (M6). */
  readonly via?: { readonly kind: 'api' | 'mcp'; readonly apiKey: ApiKeyScope };
  /** The session behind a signed-in request; ignored for API and MCP calls. */
  readonly sessionId?: string;
}

/** The actor for an active user, from a session (PLAN-001 S3) or an API key (M6). */
export function userActor({
  userId,
  role,
  memberships,
  publicTeams = [],
  via,
  sessionId,
}: UserActorInput): Actor {
  return {
    kind: via?.kind ?? 'user',
    userId,
    role,
    groups: syncGroupsFor(userId, memberships),
    publicTeams: [...publicTeams],
    memberOf: memberships.map((m) => m.teamId),
    ...(via ? { apiKey: via.apiKey } : {}),
    ...(sessionId !== undefined && !via ? { sessionId } : {}),
  };
}

const SYSTEM_ACTOR: Actor = Object.freeze({
  kind: 'system',
  groups: Object.freeze([]),
  publicTeams: Object.freeze([]),
  memberOf: Object.freeze([]),
});

/** Automations and jobs: not subject to checks, always attributed in history. */
export function systemActor(): Actor {
  return SYSTEM_ACTOR;
}

/**
 * Every sync group the actor may see (SPEC-011 §5.6): its home groups plus `team:<id>` of every
 * public team. Every read path filters with these (`sync_groups && $groups`), never with a sync
 * connection's groups, which hold only the subscribed public teams (§5.7). The system actor sees
 * everything: callers serving it skip the filter instead.
 */
export function visibleGroups(actor: Pick<Actor, 'groups' | 'publicTeams'>): readonly string[] {
  const groups = new Set(actor.groups);
  for (const teamId of actor.publicTeams) groups.add(teamGroup(teamId));
  return [...groups];
}

/** Whether a row with `rowGroups` is visible to an actor (`sync_groups && visibleGroups`). */
export function canSeeGroups(actor: Actor, rowGroups: readonly string[]): boolean {
  if (actor.kind === 'system') return true;
  const visible = new Set(visibleGroups(actor));
  return rowGroups.some((g) => visible.has(g));
}

// ---------------------------------------------------------------------------------------------
// Key permissions (SPEC-060 §5.2, §5.6)

/** The level an operation needs: `read` for queries and `write` for mutations, unless it says `admin`. */
export type KeyLevel = 'read' | 'write' | 'admin';
/** The permission that allows exactly one create operation (`issue.create`, `comment.create`). */
export type KeyCreatePermission = 'create_issues' | 'create_comments';

/** The facts of an operation the key check reads. A registry definition satisfies it. */
export interface KeyOperation {
  readonly name: string;
  readonly kind: 'query' | 'mutation';
  readonly destructive: boolean;
  readonly sessionOnly?: boolean;
  readonly keyPermission?: KeyLevel;
  readonly createKeyPermission?: KeyCreatePermission;
}

/** The level an operation needs from a key (SPEC-003 §3.1 `keyPermission`). */
export function keyLevelOf(op: Pick<KeyOperation, 'kind' | 'keyPermission'>): KeyLevel {
  return op.keyPermission ?? (op.kind === 'query' ? 'read' : 'write');
}

const LEVEL_LABEL: Record<KeyPermission, string> = {
  read: 'Read',
  write: 'Write',
  admin: 'Admin',
  create_issues: 'Create issues',
  create_comments: 'Create comments',
};

/**
 * Whether a selection of permissions covers an operation (SPEC-060 §5.6). Write and Admin each
 * include Read, Admin doesn't include Write, and each Create permission covers its one
 * operation. An empty selection covers nothing. `null` (full access) covers everything that
 * isn't session-only. The owner's role and `allowDestructive` are checked separately.
 */
export function permissionsCover(
  permissions: readonly KeyPermission[] | null,
  op: Pick<KeyOperation, 'kind' | 'keyPermission' | 'createKeyPermission'>,
): boolean {
  if (permissions === null) return true;
  const has = (permission: KeyPermission): boolean => permissions.includes(permission);
  switch (keyLevelOf(op)) {
    case 'read':
      return has('read') || has('write') || has('admin');
    case 'write':
      return has('write') || (op.createKeyPermission !== undefined && has(op.createKeyPermission));
    case 'admin':
      return has('admin');
  }
}

/** Whether the key has only Create permissions, so it can't read (SPEC-060 §5.6). */
export function keyCannotRead(key: Pick<ApiKeyScope, 'permissions'>): boolean {
  const { permissions } = key;
  return (
    permissions !== null &&
    permissions.length > 0 &&
    permissions.every(
      (permission) => permission === 'create_issues' || permission === 'create_comments',
    )
  );
}

function needsMessage(op: KeyOperation): string {
  const level = keyLevelOf(op);
  const names =
    level === 'write' && op.createKeyPermission !== undefined
      ? `${LEVEL_LABEL.write} or ${LEVEL_LABEL[op.createKeyPermission]}`
      : LEVEL_LABEL[level];
  return `This API key needs the ${names} permission to run ${op.name}.`;
}

export const READ_ONLY_MESSAGE = 'This is the read-only MCP address. Use /mcp to make changes.';

/**
 * Why an API or MCP actor may not run an operation (SPEC-003 §5, SPEC-060 §5.2 and §5.6), or
 * `undefined` when it may. Checked at executor step 3, before input is read, and by the catalog
 * and "did you mean" suggestions, so a key is never told the name of an operation it can't run.
 * Session and system actors always pass; an `api` or `mcp` actor with no key details is refused
 * everything. The order is: session-only, permissions, the Admin
 * owner, then `allowDestructive`.
 */
export function keyOperationProblem(
  op: KeyOperation,
  actor: Pick<Actor, 'kind' | 'role' | 'apiKey'>,
): string | undefined {
  const key = actor.apiKey;
  if (actor.kind !== 'api' && actor.kind !== 'mcp' && key === undefined) return undefined;
  if (op.sessionOnly === true) {
    return `${op.name} can't be run with an API key. Sign in to Surface to do this.`;
  }
  // A key actor with no key details fails closed: real keys always have a scope (SPEC-060 §5.6).
  if (key === undefined) {
    return `This request has no API key permissions, so it can't run ${op.name}. Use a valid API key.`;
  }
  // SPEC-061 §4.3: the read-only address refuses every mutation, before the key's permissions.
  if (key.readOnly === true && op.kind === 'mutation') {
    return READ_ONLY_MESSAGE;
  }
  if (!permissionsCover(key.permissions, op)) return needsMessage(op);
  // Admin operations need an Admin owner now, not when the key was made (SPEC-060 §5.6, E21).
  if (keyLevelOf(op) === 'admin' && actor.role !== 'admin') {
    return `${op.name} needs an Admin. This API key's owner isn't one.`;
  }
  if (op.destructive && !key.allowDestructive) {
    return `This API key can't run destructive operations like ${op.name}. Use a key with "allow destructive" turned on.`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Predicates

/** One resolved reference field: a single row, or the rows of a list of references. */
export type ResolvedRef = RefEntity | readonly RefEntity[];

/** Resolved references keyed by input field path (`{ team }` for `input.team`). */
export interface ResolvedRefs {
  readonly [field: string]: ResolvedRef | undefined;
}

/**
 * The predicate helper `p` bound to the actor (SPEC-003 §5). Every predicate returns `false`
 * for a missing reference, and for a list of references every element must pass. The system
 * actor passes every predicate.
 */
export interface PermissionPredicates {
  /** Any authenticated active user. */
  any(): boolean;
  /** The actor's role is Admin. */
  admin(): boolean;
  /** The reference is the actor. */
  self(user: ResolvedRef | undefined): boolean;
  /** The actor is a member of the team. */
  teamMember(team: ResolvedRef | undefined): boolean;
  /** The entity's sync groups intersect the actor's. Checked implicitly for every ref. */
  canSee(entity: ResolvedRef | undefined): boolean;
  /** The actor owns the entity (`creatorId` unless another field is named). */
  owner(entity: ResolvedRef | undefined, field?: string): boolean;
  /**
   * The actor's API key, if any, covers every team (permissions §3.5): a key narrowed by
   * `teamIds` fails it, an empty list included. Workspace-wide operations need it, because they
   * affect teams the key can't see. `action` completes the refusal: "This API key is limited to
   * some teams, so it can't <action>. Use a key for all teams." (SPEC-060 §5.3).
   */
  allTeamsKey(action: string): boolean;
}

/** Predicates bound to an actor, plus who would have passed the ones that failed. */
export interface BoundPredicates {
  readonly p: PermissionPredicates;
  /**
   * Who the failed predicates allow, in call order and without repeats ("Admins",
   * "members of Engineering"). Used to build the `FORBIDDEN` reason.
   */
  allowedWho(): readonly string[];
  /** A complete `FORBIDDEN` reason a failed predicate gave in place of "Only … can …", if any. */
  reason(): string | undefined;
}

/** Binds the predicate helper `p` to an actor. Use a fresh binding per check. */
export function bindPredicates(actor: Actor): BoundPredicates {
  const who: string[] = [];
  let fixedReason: string | undefined;
  const system = actor.kind === 'system';

  /** Records `phrase` when the check fails, and returns the check. */
  const check = (passed: boolean, phrase: string | undefined): boolean => {
    if (system) return true;
    if (!passed && phrase !== undefined && !who.includes(phrase)) who.push(phrase);
    return passed;
  };
  const every = (ref: ResolvedRef | undefined, test: (row: RefEntity) => boolean): boolean => {
    if (ref === undefined) return false;
    if (isRow(ref)) return test(ref);
    return ref.length > 0 && ref.every(test);
  };
  const isUser = actor.kind !== 'system' && actor.userId !== undefined;

  const p: PermissionPredicates = {
    any: () => check(isUser, 'signed-in users'),
    admin: () => check(isUser && actor.role === 'admin', 'Admins'),
    self: (user) =>
      check(isUser && every(user, (row) => row.id === actor.userId), 'that user themselves'),
    teamMember: (team) =>
      check(
        isUser && every(team, (row) => actor.memberOf.includes(row.id)),
        `members of ${teamName(team)}`,
      ),
    canSee: (entity) =>
      check(
        every(entity, (row) => canSeeGroups(actor, stringArray(row.syncGroups))),
        'people who can see it',
      ),
    owner: (entity, field = 'creatorId') =>
      check(
        isUser && every(entity, (row) => row[field] === actor.userId),
        field === 'creatorId' ? 'its creator' : 'its owner',
      ),
    allTeamsKey: (action) => {
      if (system || keyTeamLimit(actor) === null) return true;
      fixedReason ??= `This API key is limited to some teams, so it can't ${action}. Use a key for all teams.`;
      return false;
    },
  };
  return { p, allowedWho: () => [...who], reason: () => fixedReason };
}

function isRow(ref: ResolvedRef): ref is RefEntity {
  return 'id' in ref;
}

function teamName(team: ResolvedRef | undefined): string {
  if (team !== undefined && isRow(team) && typeof team.name === 'string') return team.name;
  return 'the team';
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
