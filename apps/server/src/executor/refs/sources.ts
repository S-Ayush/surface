/**
 * Per-type lookups for the server resolvers (SPEC-003 §4). Every query filters by visibility
 * in SQL (`sync_groups && $groups`), so a row the actor can't see behaves exactly like a row
 * that doesn't exist: `NOT_FOUND`, with the same message (permissions.md §5, CLAUDE.md rule 4).
 *
 * Tables and columns follow PLAN-001 S1 (`teams`, `users`, `workflow_statuses`, `labels`).
 * Names match case-insensitively; an exact-case match wins over other case variants.
 * Candidates sort with `COLLATE "C"` so their order doesn't depend on the database locale.
 */
import {
  ATTACHMENT_MESSAGES,
  parseCycleRef,
  parseIdRef,
  parseIssueRef,
  parseLabelRef,
  parseNamedRef,
  parseTeamRef,
  parseUserRef,
  keyTeamLimit,
  REF_AVAILABLE_FROM,
  visibleGroups,
  type Actor,
  type RefEntity,
  type RefType,
} from '@surface/domain';
import type { Queryable } from '../../db/pool.js';
import { fileReaderOf, reattachableFile, visibleFile } from '../../files/store.js';
import { SurfaceError, type ErrorCandidate } from '../errors.js';

/** What resolution needs from the actor: `me`, the groups for visibility, and key narrowing. */
export type ResolveActor = Pick<
  Actor,
  'kind' | 'userId' | 'role' | 'groups' | 'publicTeams' | 'apiKey'
>;

export interface LookupContext {
  readonly db: Queryable;
  readonly actor: ResolveActor;
  /** Input path of the value, for error issues (`['labels', 1]`). */
  readonly path: readonly (string | number)[];
  /** The resolved scope team, for scoped references. */
  readonly scopeTeam?: RefEntity;
  readonly allowInactive: boolean;
  /** `FileRef`: also a detached attachment file of a visible issue (SPEC-014 D28). */
  readonly allowDetached?: boolean;
}

const MAX_CANDIDATES = 10;

export async function lookup(
  type: RefType,
  value: unknown,
  ctx: LookupContext,
): Promise<RefEntity> {
  switch (type) {
    case 'TeamRef':
      return lookupTeam(stringValue(value), ctx);
    case 'UserRef':
      return lookupUser(stringValue(value), ctx);
    case 'StatusRef':
      return lookupStatus(stringValue(value), ctx);
    case 'LabelRef':
      return lookupLabel(stringValue(value), ctx);
    case 'InviteRef':
      return lookupInvite(stringValue(value), ctx);
    case 'SessionRef':
      return lookupSession(stringValue(value), ctx);
    case 'ApiKeyRef':
      return lookupApiKey(stringValue(value), ctx);
    case 'FileRef':
      return lookupFile(stringValue(value), ctx);
    case 'IssueRef':
      return lookupIssue(stringValue(value), ctx);
    case 'CommentRef':
      return lookupComment(stringValue(value), ctx);
    case 'AttachmentRef':
      return lookupAttachment(stringValue(value), ctx);
    case 'ViewRef':
      return lookupView(stringValue(value), ctx);
    case 'FavoriteRef':
      return lookupFavorite(stringValue(value), ctx);
    case 'TemplateRef':
      return lookupTemplate(value as string, ctx);
    case 'RecentRef':
      return lookupRecent(stringValue(value), ctx);
    case 'CycleRef':
      return lookupCycle(value, ctx);
    case 'ProjectRef':
      return lookupProject(stringValue(value), ctx);
    case 'MilestoneRef':
      return lookupMilestone(stringValue(value), ctx);
    case 'DocumentRef':
      return lookupDocument(stringValue(value), ctx);
    case 'ResourceLinkRef':
      return lookupResourceLink(stringValue(value), ctx);
    case 'InitiativeRef':
      // A definition bug: no operation may use these before their entities exist.
      throw new Error(`${type} is not available until ${REF_AVAILABLE_FROM[type]}`);
  }
}

/**
 * The groups a ref may resolve in: every group the actor may see, every public team's included
 * (SPEC-011 §5.6). `null` means "every group": the system actor is not subject to visibility
 * (permissions.md §1).
 */
export function groupsFilter(actor: ResolveActor): readonly string[] | null {
  return actor.kind === 'system' ? null : visibleGroups(actor);
}

function stringValue(value: unknown): string {
  // Input was validated against the ref schema; anything else is a planner or schema bug.
  if (typeof value !== 'string')
    throw new Error(`Reference value must be a string, got ${typeof value}`);
  return value;
}

function invalid(
  ctx: Pick<LookupContext, 'path'>,
  message: string,
  candidates?: ErrorCandidate[],
): SurfaceError {
  return new SurfaceError('INVALID_INPUT', message, {
    issues: [{ path: ctx.path, message }],
    ...(candidates ? { candidates } : {}),
  });
}

/** SPEC-003 E1, marked where it is made so an element can take it (PLAN-022 S4). */
export function meRequiresUser(ctx: Pick<LookupContext, 'path'>): SurfaceError {
  return elementFailure(invalid(ctx, "'me' requires a user actor"));
}

/** An element-level refusal: the same `invalid` error, marked at the place it is thrown. */
function ambiguousOrInactive(
  ctx: Pick<LookupContext, 'path'>,
  message: string,
  candidates?: ErrorCandidate[],
): SurfaceError {
  return elementFailure(invalid(ctx, message, candidates));
}

/** The errors `refNotFound` made: the only failures a lenient reference may turn into "absent". */
const LOOKUP_MISSES = new WeakSet<Error>();

/**
 * The failures that are about one reference and may become an element's skip or error (PLAN-022
 * S4): a miss, an ambiguous name, a deactivated user, `'me'` without a user. **Marked where they
 * are thrown**, never by shape or in the shared `invalid()`, so a bug that happens to be an
 * `INVALID_INPUT` still fails the whole call.
 */
const ELEMENT_FAILURES = new WeakSet<Error>();

function elementFailure(error: SurfaceError): SurfaceError {
  ELEMENT_FAILURES.add(error);
  return error;
}

export function isElementFailure(error: unknown): error is SurfaceError {
  return error instanceof SurfaceError && ELEMENT_FAILURES.has(error);
}

/**
 * Whether `error` is a lookup that found nothing (`refNotFound`), as opposed to bad input, an
 * ambiguous name, a database error or a bug, which a lenient reference still fails with
 * (SPEC-003 §4).
 */
export function isRefNotFound(error: unknown): boolean {
  return error instanceof SurfaceError && LOOKUP_MISSES.has(error);
}

/**
 * The `NOT_FOUND` for a reference. One template per type, shared with the executor's key-scope
 * backstop, so every path that hides a row says exactly the same thing (permissions.md §5).
 */
export function refNotFound(
  type: RefType,
  value: string,
  path: readonly (string | number)[],
  scopeTeam?: RefEntity,
): SurfaceError {
  const teamKey = scopeTeam ? String(scopeTeam.key) : undefined;
  const message = ((): string => {
    switch (type) {
      case 'TeamRef':
        return `Team "${value}" not found. Use a team key like ENG, or a team id.`;
      case 'UserRef':
        return `User "${value}" not found. Use an email, a display name, "me", or a user id.`;
      case 'StatusRef':
        return `Status "${value}" not found in ${teamKey ?? 'the team'}. Use a status name of that team, or a status id.`;
      case 'LabelRef':
        return `Label "${value}" not found in ${teamKey ? `${teamKey} or the workspace labels` : 'the workspace labels'}. Use a label name or a label id.`;
      case 'InviteRef':
        return `Invite "${value}" not found. Use an invite id from invite.list.`;
      case 'SessionRef':
        return `Session "${value}" not found. Use a session id from session.list.`;
      case 'ApiKeyRef':
        // One template for an unknown key and for another person's key (SPEC-060 §5.1).
        return `API key "${value}" not found. Use an API key id from apiKey.list.`;
      case 'FileRef':
        // SPEC-014 §6.4: the same words for an unknown file and one `createFile` can't take.
        return `File "${value}" not found. ${ATTACHMENT_MESSAGES.fileNotFound}`;
      case 'IssueRef':
        return `Issue "${value}" not found. Use an issue identifier like ENG-123, or an issue id.`;
      case 'CommentRef':
        return `Comment "${value}" not found. Use a comment id from comment.list.`;
      case 'AttachmentRef':
        return `Attachment "${value}" not found. Use an attachment id from issue.get.`;
      case 'ViewRef':
        // One template for every view the actor can't get: unknown, hidden, someone else's
        // personal view, another team's view for a limited key (SPEC-021 §5.2, §5.3 item 1).
        return `View "${value}" not found. Use a view name or a view id from view.list.`;
      case 'FavoriteRef':
        // One template for an unknown favorite and for someone else's.
        return `Favorite "${value}" not found. Use a favorite id from favorite.list.`;
      case 'TemplateRef':
        // One answer for an unknown template and a hidden one (SPEC-044 §5).
        return `Template "${value}" not found. Use a template name of the team, or an id from template.list.`;
      case 'RecentRef':
        // One template for an unknown entry and for someone else's.
        return `Recent entry "${value}" not found. Use the id of one of your recent entries.`;
      case 'CycleRef':
        return `Cycle "${value}" not found in ${teamKey ?? 'the team'}. Use a cycle number, current, next, previous, or a cycle id.`;
      case 'ProjectRef':
        return `Project "${value}" not found. Use a project name or a project id from project.list.`;
      case 'MilestoneRef':
        return `Milestone "${value}" not found. Use a milestone id from project.get.`;
      case 'DocumentRef':
        return `Document "${value}" not found. Use a document title or a document id from document.list.`;
      case 'ResourceLinkRef':
        return `Link "${value}" not found. Use a link id from project.get.`;
      case 'InitiativeRef':
        return `${type.replace(/Ref$/, '')} "${value}" not found.`;
    }
  })();
  const error = new SurfaceError('NOT_FOUND', message, { issues: [{ path, message }] });
  LOOKUP_MISSES.add(error);
  ELEMENT_FAILURES.add(error);
  return error;
}

/**
 * One row from a case-insensitive name match: the only row, else the only exact-case row,
 * else ambiguity with candidates.
 */
function pickByName<Row extends RefEntity>(
  rows: readonly Row[],
  exact: (row: Row) => boolean,
): Row | { ambiguous: readonly Row[] } | undefined {
  if (rows.length <= 1) return rows[0];
  const exactRows = rows.filter(exact);
  const [first] = exactRows;
  if (exactRows.length === 1 && first) return first;
  return { ambiguous: exactRows.length > 1 ? exactRows : rows };
}

function isAmbiguous<Row>(
  picked: Row | { ambiguous: readonly Row[] },
): picked is { ambiguous: readonly Row[] } {
  return typeof picked === 'object' && picked !== null && 'ambiguous' in picked;
}

function candidates<Row extends RefEntity>(
  rows: readonly Row[],
  label: (row: Row) => string,
): ErrorCandidate[] {
  return rows.slice(0, MAX_CANDIDATES).map((row) => ({ id: row.id, label: label(row) }));
}

// ---------------------------------------------------------------------------------------------
// Teams

interface TeamRow extends RefEntity {
  key: string;
  name: string;
  private: boolean;
  syncGroups: string[];
}

async function lookupTeam(value: string, ctx: LookupContext): Promise<TeamRow> {
  const ref = parseTeamRef(value);
  const groups = groupsFilter(ctx.actor);
  // permissions.md §3.5: a key limited to some teams sees no others, public ones included.
  // Statuses and labels resolve within a team ref, so this one filter covers them too.
  const keyTeams = keyTeamLimit(ctx.actor);
  let rows: TeamRow[] = [];
  if (ref?.by === 'id') {
    ({ rows } = await ctx.db.query<TeamRow>(
      `SELECT id, key, name, private, sync_groups AS "syncGroups"
         FROM teams
        WHERE id = $1 AND ($2::text[] IS NULL OR sync_groups && $2::text[])
          AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`,
      [ref.id, groups, keyTeams],
    ));
  } else if (ref?.by === 'key') {
    ({ rows } = await ctx.db.query<TeamRow>(
      `SELECT id, key, name, private, sync_groups AS "syncGroups"
         FROM teams
        WHERE key = $1 AND ($2::text[] IS NULL OR sync_groups && $2::text[])
          AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))`,
      [ref.key, groups, keyTeams],
    ));
  }
  const [team] = rows;
  if (!team) throw refNotFound('TeamRef', value, ctx.path);
  return team;
}

// ---------------------------------------------------------------------------------------------
// Users

export interface UserRow extends RefEntity {
  email: string;
  name: string;
  displayName: string;
  role: string;
  active: boolean;
  syncGroups: string[];
}

async function lookupUser(value: string, ctx: LookupContext): Promise<UserRow> {
  const ref = parseUserRef(value);
  const groups = groupsFilter(ctx.actor);
  let rows: UserRow[] = [];

  if (ref?.by === 'me' && ctx.actor.userId === undefined) {
    // SPEC-003 E1
    throw meRequiresUser(ctx);
  }
  const id = ref?.by === 'id' ? ref.id : ref?.by === 'me' ? ctx.actor.userId : undefined;
  if (id !== undefined) {
    ({ rows } = await ctx.db.query<UserRow>(
      `SELECT id, email, name, display_name AS "displayName", role, active, sync_groups AS "syncGroups"
         FROM users
        WHERE id = $1 AND ($2::text[] IS NULL OR sync_groups && $2::text[])`,
      [id, groups],
    ));
  } else if (ref?.by === 'email') {
    ({ rows } = await ctx.db.query<UserRow>(
      `SELECT id, email, name, display_name AS "displayName", role, active, sync_groups AS "syncGroups"
         FROM users
        WHERE email = $1 AND ($2::text[] IS NULL OR sync_groups && $2::text[])`,
      [ref.email, groups],
    ));
  } else if (ref?.by === 'name') {
    ({ rows } = await ctx.db.query<UserRow>(
      `SELECT id, email, name, display_name AS "displayName", role, active, sync_groups AS "syncGroups"
         FROM users
        WHERE lower(display_name) = lower($1) AND ($2::text[] IS NULL OR sync_groups && $2::text[])
        ORDER BY display_name COLLATE "C", id`,
      [ref.name, groups],
    ));
  }

  return pickUser(rows, value, ctx);
}

/**
 * The user a lookup's rows name, or the refusal. Shared by the single lookup and the grouped one
 * (`elements.ts`), so both choose and word errors the same way (PLAN-022 S4).
 */
export function pickUser(
  rows: readonly UserRow[],
  value: string,
  ctx: Pick<LookupContext, 'path' | 'allowInactive'>,
): UserRow {
  const picked = pickByName(rows, (row) => row.displayName === value.trim());
  if (picked === undefined) {
    throw refNotFound('UserRef', value, ctx.path);
  }
  if (isAmbiguous(picked)) {
    throw ambiguousOrInactive(
      ctx,
      `${picked.ambiguous.length} users match "${value}". Use the email or the user id instead.`,
      candidates(picked.ambiguous, (u) => `${u.displayName} (${u.email})`),
    );
  }
  if (!picked.active && !ctx.allowInactive) {
    throw ambiguousOrInactive(
      ctx,
      `${picked.displayName} is deactivated. Choose an active user, or reactivate them first.`,
    );
  }
  return picked;
}

// ---------------------------------------------------------------------------------------------
// Workflow statuses (scoped to a team)

export interface StatusRow extends RefEntity {
  teamId: string;
  name: string;
  category: string;
  syncGroups: string[];
}

/**
 * An invite by id (PLAN-001 S5, session E). Invites are server-only and workspace-wide, with no
 * sync groups; who may act on one is the operation's permission (Admins). Accepted, revoked and
 * expired invites resolve too: what an operation does with them is the handler's call.
 */
async function lookupInvite(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<{ id: string }>('SELECT id FROM invites WHERE id = $1', [ref.id])
      : { rows: [] };
  const row = rows[0];
  if (row === undefined) throw refNotFound('InviteRef', value, ctx.path);
  return { id: row.id };
}

/**
 * One of the actor's own live sessions (PLAN-001 S6). Another user's session, an ended one, or
 * any session for an actor without a user (the system actor) is not found: nobody learns which
 * session ids exist.
 */
async function lookupSession(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const userId = ctx.actor.userId;
  const { rows } =
    ref?.by === 'id' && userId !== undefined
      ? await ctx.db.query<{ id: string; userId: string }>(
          `SELECT id, user_id AS "userId" FROM sessions
            WHERE id = $1 AND user_id = $2 AND expires_at > now()`,
          [ref.id, userId],
        )
      : { rows: [] };
  const row = rows[0];
  if (row === undefined) throw refNotFound('SessionRef', value, ctx.path);
  return { id: row.id, userId: row.userId };
}

/**
 * An API key by id (SPEC-060 §5.1): the actor's own keys, and any key for an Admin. Revoked keys
 * resolve too, so revoking one again succeeds and changes nothing. Another person's key for a
 * Member, and any key for an actor without a user (the system), is not found: nobody learns which
 * key ids exist. Reads only the id and the owner: never the name, prefix, hash or teams.
 */
async function lookupApiKey(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const userId = ctx.actor.userId;
  // Only a signed-in Admin reaches other people's keys: a key actor never does, even its owner's
  // Admin key (the operations that take this reference are session-only as well). A missing role
  // is not Admin, and an actor that carries a key never is, whatever its kind says.
  const admin =
    ctx.actor.kind === 'user' && ctx.actor.role === 'admin' && ctx.actor.apiKey === undefined;
  const { rows } =
    ref?.by === 'id' && userId !== undefined
      ? await ctx.db.query<{ id: string; userId: string }>(
          `SELECT id, user_id AS "userId" FROM api_keys
            WHERE id = $1 AND (user_id = $2 OR $3::boolean)`,
          [ref.id, userId, admin],
        )
      : { rows: [] };
  const row = rows[0];
  if (row === undefined) throw refNotFound('ApiKeyRef', value, ctx.path);
  return { id: row.id, userId: row.userId };
}

/**
 * A file the actor can see (PLAN-001 S6, PLAN-014 S1; SPEC-014 §4.2): the same rule as
 * `GET /files/:id`, after key narrowing, so any avatar or logo in use resolves, and someone
 * else's upload that nothing uses yet doesn't. Seeing isn't owning: handlers that store a file id
 * also check `uploaderId` (`user.updateProfile`, `workspace.update`; SPEC-003 §4), so another
 * user's file can't be borrowed. An actor without a user (the system) reads no file here.
 *
 * One opt-in addition to the download rule (SPEC-014 D28): where the input field is
 * `FileRefIncludingDetached` (only `attachment.createFile`'s `file`), a detached attachment file of
 * an issue the actor sees resolves too, unreadable as ever, so the removal can be undone (§3.5).
 * Every other `FileRef` answers `NOT_FOUND` for it, exactly like an unknown id.
 */
async function lookupFile(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const reader = fileReaderOf(ctx.actor);
  if (ref?.by !== 'id' || reader === undefined) throw refNotFound('FileRef', value, ctx.path);
  const file = await visibleFile(ctx.db, ref.id, reader);
  if (file !== undefined) {
    return { id: file.id, purpose: file.purpose, uploaderId: file.uploaderId };
  }
  const detached =
    ctx.allowDetached === true ? await reattachableFile(ctx.db, ref.id, reader) : undefined;
  if (detached === undefined) throw refNotFound('FileRef', value, ctx.path);
  return detached;
}

async function lookupStatus(value: string, ctx: LookupContext): Promise<StatusRow> {
  const team = ctx.scopeTeam;
  if (!team) throw invalid(ctx, `Status "${value}" needs a team. Set the team as well.`);
  const ref = parseNamedRef(value);
  const groups = groupsFilter(ctx.actor);
  let rows: StatusRow[] = [];
  if (ref?.by === 'id') {
    ({ rows } = await ctx.db.query<StatusRow>(
      `SELECT id, team_id AS "teamId", name, category, sync_groups AS "syncGroups"
         FROM workflow_statuses
        WHERE id = $1 AND team_id = $2 AND ($3::text[] IS NULL OR sync_groups && $3::text[])`,
      [ref.id, team.id, groups],
    ));
  } else if (ref?.by === 'name') {
    ({ rows } = await ctx.db.query<StatusRow>(
      `SELECT id, team_id AS "teamId", name, category, sync_groups AS "syncGroups"
         FROM workflow_statuses
        WHERE lower(name) = lower($1) AND team_id = $2
          AND ($3::text[] IS NULL OR sync_groups && $3::text[])
        ORDER BY name COLLATE "C", id`,
      [ref.name, team.id, groups],
    ));
  }

  return pickStatus(rows, value, team, ctx);
}

/** The status a lookup's rows name, or the refusal; shared with the grouped lookup. */
export function pickStatus(
  rows: readonly StatusRow[],
  value: string,
  team: RefEntity,
  ctx: Pick<LookupContext, 'path'>,
): StatusRow {
  const teamKey = String(team.key);
  const picked = pickByName(rows, (row) => row.name === value.trim());
  if (picked === undefined) {
    throw refNotFound('StatusRef', value, ctx.path, team);
  }
  if (isAmbiguous(picked)) {
    throw ambiguousOrInactive(
      ctx,
      `${picked.ambiguous.length} statuses in ${teamKey} match "${value}". Use the exact name or the status id.`,
      candidates(picked.ambiguous, (s) => s.name),
    );
  }
  return picked;
}

// ---------------------------------------------------------------------------------------------
// Issues (PLAN-011 S3)

export interface IssueRow extends RefEntity {
  teamId: string;
  teamKey: string;
  number: number;
  syncGroups: string[];
}

/**
 * An issue by identifier (`ENG-42`, any case) or id, in every lifecycle state (SPEC-015 §4.3:
 * reads see archived and deleted issues). Visibility is the issue row's own groups, and a key
 * limited to some teams sees no issue of another team, public ones included (SPEC-011 §5.6). A
 * missing issue, one in a private team the actor isn't in and one outside the key's teams are the
 * same `NOT_FOUND` (E13).
 */
/** `issues.number` is a Postgres `integer`. */
const MAX_ISSUE_NUMBER = 2_147_483_647;

export function isIssueNumberInRange(n: number): boolean {
  return Number.isSafeInteger(n) && n <= MAX_ISSUE_NUMBER;
}

async function lookupIssue(value: string, ctx: LookupContext): Promise<IssueRow> {
  const ref = parseIssueRef(value);
  const groups = groupsFilter(ctx.actor);
  const keyTeams = keyTeamLimit(ctx.actor);
  const select = `SELECT i.id, i.team_id AS "teamId", t.key AS "teamKey", i.number,
                         i.sync_groups AS "syncGroups"
                    FROM issues i JOIN teams t ON t.id = i.team_id`;
  const visible = `($2::text[] IS NULL OR i.sync_groups && $2::text[])
                   AND ($3::uuid[] IS NULL OR i.team_id = ANY($3::uuid[]))`;
  let rows: IssueRow[] = [];
  if (ref?.by === 'id') {
    ({ rows } = await ctx.db.query<IssueRow>(`${select} WHERE i.id = $1 AND ${visible}`, [
      ref.id,
      groups,
      keyTeams,
    ]));
  } else if (ref?.by === 'identifier' && isIssueNumberInRange(ref.number)) {
    // Team keys are unique and the number is unique per team, so at most one row. A number past
    // the `integer` column can't match, and Postgres would fail on it, so it isn't queried (E13).
    // The second branch is an identifier from before a team move (SPEC-031 §4): it resolves only
    // for an actor who can see the issue and the team it came from (ADR-0036). One statement, so
    // a miss, a hidden issue and a hit cost the same query.
    ({ rows } = await ctx.db.query<IssueRow>(
      `${select} WHERE ${visible}
         AND ((t.key = $1 AND i.number = $4)
           OR i.id = (SELECT a.issue_id
                        FROM issue_identifier_aliases a JOIN teams ft ON ft.id = a.from_team_id
                       WHERE a.identifier = $5
                         AND ($2::text[] IS NULL OR NOT ft.private
                              OR ('team:' || ft.id::text) = ANY($2::text[]))
                         AND ($3::uuid[] IS NULL OR ft.id = ANY($3::uuid[]))))`,
      [ref.key, groups, keyTeams, ref.number, `${ref.key}-${String(ref.number)}`],
    ));
  }
  const [issue] = rows;
  if (!issue) throw refNotFound('IssueRef', value, ctx.path);
  return issue;
}

// ---------------------------------------------------------------------------------------------
// Comments (PLAN-013 S3)

interface CommentRow extends RefEntity {
  issueId: string;
  teamId: string;
  parentCommentId: string | null;
}

/**
 * A comment by id, of an issue the actor can see (SPEC-013 §6.1, §12): both the issue row and the
 * comment row must meet the actor's visible groups (`visibleGroups`, every public team's
 * included), and a key limited to some teams sees no comment of another team. A
 * missing comment, one on a private team's issue the actor can't see and one outside the key's
 * teams are the same `NOT_FOUND` (permissions.md §5). Soft-deleted comments resolve (`deleted`):
 * resolve and reopen work on a placeholder root; the handlers refuse the rest.
 */
async function lookupComment(value: string, ctx: LookupContext): Promise<CommentRow> {
  const ref = parseIdRef(value);
  const groups = groupsFilter(ctx.actor);
  const keyTeams = keyTeamLimit(ctx.actor);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<CommentRow>(
          `SELECT c.id, c.issue_id AS "issueId", c.team_id AS "teamId",
                  c.parent_comment_id AS "parentCommentId"
             FROM comments c JOIN issues i ON i.id = c.issue_id
            WHERE c.id = $1
              AND ($2::text[] IS NULL OR (i.sync_groups && $2::text[] AND c.sync_groups && $2::text[]))
              AND ($3::uuid[] IS NULL OR c.team_id = ANY($3::uuid[]))`,
          [ref.id, groups, keyTeams],
        )
      : { rows: [] };
  const [comment] = rows;
  if (!comment) throw refNotFound('CommentRef', value, ctx.path);
  return comment;
}

// ---------------------------------------------------------------------------------------------
// Attachments (PLAN-014 S4a)

interface AttachmentRow extends RefEntity {
  issueId: string;
  teamId: string;
  teamName: string;
  creatorId: string;
  kind: string;
  fileId: string | null;
}

/**
 * An attachment by id, of an issue the actor can see (SPEC-014 §6.2, §5): the issue row and the
 * attachment row must both meet the actor's visible groups, and a key limited to some teams sees
 * no attachment of another team. A missing attachment, one of a private team's issue the actor
 * can't see and one outside the key's teams are the same `NOT_FOUND` (permissions.md §5).
 * `teamName` words a refusal ("members of Engineering").
 */
async function lookupAttachment(value: string, ctx: LookupContext): Promise<AttachmentRow> {
  const ref = parseIdRef(value);
  const groups = groupsFilter(ctx.actor);
  const keyTeams = keyTeamLimit(ctx.actor);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<AttachmentRow>(
          `SELECT a.id, a.issue_id AS "issueId", a.team_id AS "teamId", t.name AS "teamName",
                  a.creator_id AS "creatorId", a.kind, a.file_id AS "fileId"
             FROM attachments a
             JOIN issues i ON i.id = a.issue_id
             JOIN teams t ON t.id = a.team_id
            WHERE a.id = $1
              AND ($2::text[] IS NULL OR (i.sync_groups && $2::text[] AND a.sync_groups && $2::text[]))
              AND ($3::uuid[] IS NULL OR a.team_id = ANY($3::uuid[]))`,
          [ref.id, groups, keyTeams],
        )
      : { rows: [] };
  const [attachment] = rows;
  if (!attachment) throw refNotFound('AttachmentRef', value, ctx.path);
  return attachment;
}

// ---------------------------------------------------------------------------------------------
// Issue templates (PLAN-044 S2): by id, or by name within the team. The row's groups and the
// key's teams decide, so a private team's template reads like one that doesn't exist.

async function lookupTemplate(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseNamedRef(value);
  const groups = groupsFilter(ctx.actor);
  const keyTeams = keyTeamLimit(ctx.actor);
  const team = ctx.scopeTeam;
  if (ref?.by === 'name' && !team) {
    throw invalid(ctx, `Template "${value}" needs a team. Set the team as well, or use its id.`);
  }
  const { rows } =
    ref?.by === 'id' || ref?.by === 'name'
      ? await ctx.db.query<RefEntity>(
          `SELECT id, team_id AS "teamId", name, sync_groups AS "syncGroups"
             FROM templates
            WHERE ${ref.by === 'id' ? 'id = $1::uuid' : 'lower(name) = lower($1) AND team_id = $4::uuid'}
              AND ($2::text[] IS NULL OR sync_groups && $2::text[])
              AND ($3::uuid[] IS NULL OR team_id = ANY($3::uuid[]))`,
          ref.by === 'id' ? [ref.id, groups, keyTeams] : [ref.name, groups, keyTeams, team?.id],
        )
      : { rows: [] };
  const [template] = rows;
  if (!template) throw refNotFound('TemplateRef', value, ctx.path);
  return template;
}

// ---------------------------------------------------------------------------------------------
// Favorites (PLAN-021 S6, SPEC-021 §5.2): the caller's own rows, whatever their target.

async function lookupRecent(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<RefEntity>(
          `SELECT r.id, r.user_id AS "userId"
             FROM recents r
            WHERE r.id = $1
              AND ($2::text[] IS NULL OR (r.sync_groups && $2::text[] AND r.user_id = $3::uuid))`,
          [ref.id, groupsFilter(ctx.actor), ctx.actor.userId ?? null],
        )
      : { rows: [] };
  const [recent] = rows;
  if (!recent) throw refNotFound('RecentRef', value, ctx.path);
  return recent;
}

async function lookupFavorite(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<RefEntity>(
          `SELECT f.id, f.user_id AS "userId"
             FROM favorites f
            WHERE f.id = $1
              AND ($2::text[] IS NULL OR (f.sync_groups && $2::text[] AND f.user_id = $3::uuid))`,
          [ref.id, groupsFilter(ctx.actor), ctx.actor.userId ?? null],
        )
      : { rows: [] };
  const [favorite] = rows;
  if (!favorite) throw refNotFound('FavoriteRef', value, ctx.path);
  return favorite;
}

// ---------------------------------------------------------------------------------------------
// Views (PLAN-021 S4, SPEC-021 §5.2)

interface ViewRefRow extends RefEntity {
  name: string;
  scope: string;
  teamId: string | null;
  ownerId: string;
  teamKey: string | null;
  syncGroups: string[];
}

/**
 * The views a reference may name, for `lookupView`. `$2` is the actor's visible groups (null for
 * the system actor), `$3` the key's teams (null: no limit), `$4` the actor's user. A personal view
 * needs the group of its owner **and** to be the actor's own, so a row with a wrong group still
 * never resolves for another user. A key limited to some teams resolves workspace views and its
 * teams' views, and never a personal view, its owner's own included (SPEC-021 §5.2): an empty
 * list reaches no team, only null means every team (SPEC-060 §4.1). Exported for tests.
 */
export const VIEW_VISIBLE_SQL = `(
    $2::text[] IS NULL
    OR (v.sync_groups && $2::text[] AND (v.scope <> 'personal' OR v.owner_id = $4::uuid))
  )
  AND (
    $3::uuid[] IS NULL
    OR v.scope = 'workspace'
    OR (v.scope = 'team' AND v.team_id = ANY($3::uuid[]))
  )`;

/**
 * A view by id or **exact** name (SPEC-003 §4: `uuid · exact name`: matched as written, case and
 * spacing included, unlike a label's), among the views the actor can see after key narrowing. Everything
 * else (unknown, a private team's view for a non-member, someone else's personal view, another
 * team's view for a limited key) is the same `NOT_FOUND` (permissions.md §5). Only visible views
 * are counted, listed or named: two views of one name give the ambiguity message only when the
 * actor sees both, and its candidates are visible views (SPEC-003 §4).
 */
async function lookupView(value: string, ctx: LookupContext): Promise<ViewRefRow> {
  const ref = parseNamedRef(value);
  const groups = groupsFilter(ctx.actor);
  const keyTeams = keyTeamLimit(ctx.actor);
  const userId = ctx.actor.userId ?? null;
  const select = `SELECT v.id, v.name, v.scope, v.team_id AS "teamId", v.owner_id AS "ownerId",
                         t.key AS "teamKey", v.sync_groups AS "syncGroups"
                    FROM custom_views v LEFT JOIN teams t ON t.id = v.team_id`;
  let rows: ViewRefRow[] = [];
  if (ref?.by === 'id') {
    ({ rows } = await ctx.db.query<ViewRefRow>(
      `${select} WHERE v.id = $1 AND ${VIEW_VISIBLE_SQL}`,
      [ref.id, groups, keyTeams, userId],
    ));
  } else if (ref?.by === 'name') {
    ({ rows } = await ctx.db.query<ViewRefRow>(
      `${select} WHERE v.name = $1 AND ${VIEW_VISIBLE_SQL}
        ORDER BY v.name COLLATE "C", v.id`,
      [ref.name, groups, keyTeams, userId],
    ));
  }
  const [view] = rows;
  if (view === undefined) throw refNotFound('ViewRef', value, ctx.path);
  if (rows.length > 1) {
    throw invalid(
      ctx,
      `${rows.length} views are named "${view.name}". Use the view id from view.list instead.`,
      candidates(rows, (v) => `${v.name} (${viewScopeLabel(v)})`),
    );
  }
  return view;
}

/** Where a view lives, for a candidate's label: `workspace`, a team key, or `personal`. */
function viewScopeLabel(view: ViewRefRow): string {
  if (view.scope === 'team') return view.teamKey ?? 'team';
  return view.scope;
}

// ---------------------------------------------------------------------------------------------
// Labels (team labels first, then workspace labels)

export interface LabelRow extends RefEntity {
  teamId: string | null;
  parentId: string | null;
  groupName: string | null;
  name: string;
  isGroup: boolean;
  syncGroups: string[];
}

async function lookupLabel(value: string, ctx: LookupContext): Promise<LabelRow> {
  const team = ctx.scopeTeam;
  const ref = parseLabelRef(value);
  const groups = groupsFilter(ctx.actor);
  // An API key limited to teams sees their labels and workspace labels only, as for issues.
  const keyTeams = keyTeamLimit(ctx.actor);
  let rows: LabelRow[] = [];
  const columns = `l.id, l.team_id AS "teamId", l.parent_id AS "parentId", p.name AS "groupName",
              l.name, l.is_group AS "isGroup", l.sync_groups AS "syncGroups"`;
  // `$2` is null without a team scope, so only workspace labels (team_id IS NULL) match by name.
  if (ref?.by === 'id') {
    // SPEC-010 §6: an id resolves to any label the actor can see, with or without a team.
    ({ rows } = await ctx.db.query<LabelRow>(
      `SELECT ${columns}
         FROM labels l LEFT JOIN labels p ON p.id = l.parent_id
        WHERE l.id = $1 AND ($2::text[] IS NULL OR l.sync_groups && $2::text[])
          AND ($3::uuid[] IS NULL OR l.team_id IS NULL OR l.team_id = ANY($3::uuid[]))`,
      [ref.id, groups, keyTeams],
    ));
  } else if (ref?.by === 'name' || ref?.by === 'groupLabel') {
    ({ rows } = await ctx.db.query<LabelRow>(
      `SELECT ${columns}
         FROM labels l LEFT JOIN labels p ON p.id = l.parent_id
        WHERE lower(l.name) = lower($1) AND (l.team_id IS NULL OR l.team_id = $2::uuid)
          AND ($3::text[] IS NULL OR l.sync_groups && $3::text[])
          AND ($4::text IS NULL OR lower(p.name) = lower($4))
          AND ($5::uuid[] IS NULL OR l.team_id IS NULL OR l.team_id = ANY($5::uuid[]))
        ORDER BY p.name COLLATE "C" NULLS FIRST, l.name COLLATE "C", l.id`,
      [ref.name, team?.id ?? null, groups, ref.by === 'groupLabel' ? ref.group : null, keyTeams],
    ));
  }

  return pickLabel(rows, ref, value, team, ctx);
}

/**
 * The label a lookup's rows name, or the refusal. The team's labels win over workspace labels with
 * the same name (SPEC-003 §4). Shared with the grouped lookup.
 */
export function pickLabel(
  rows: readonly LabelRow[],
  ref: ReturnType<typeof parseLabelRef>,
  value: string,
  team: RefEntity | undefined,
  ctx: Pick<LookupContext, 'path'>,
): LabelRow {
  const teamRows = ref?.by === 'id' ? [] : rows.filter((row) => row.teamId !== null);
  const pool = teamRows.length > 0 ? teamRows : rows;

  const picked = pickByName(pool, (row) => row.name === (ref && 'name' in ref ? ref.name : ''));
  if (picked === undefined) {
    throw refNotFound('LabelRef', value, ctx.path, team);
  }
  if (isAmbiguous(picked)) {
    const names = candidates(picked.ambiguous, (l) =>
      l.groupName ? `${l.groupName}/${l.name}` : l.name,
    );
    // E9: "2 labels named 'Small': Size/Small, Scope/Small. Use Group/Label or the label id."
    throw ambiguousOrInactive(
      ctx,
      `${picked.ambiguous.length} labels named '${picked.ambiguous[0]?.name ?? value}': ${names
        .map((c) => c.label)
        .join(', ')}. Use Group/Label or the label id.`,
      names,
    );
  }
  return picked;
}

// ---------------------------------------------------------------------------------------------
// Cycles (scoped to a team) and projects

interface CycleRefRow extends RefEntity {
  teamId: string;
  number: number;
  state: string;
  syncGroups: string[];
}

async function lookupCycle(value: unknown, ctx: LookupContext): Promise<CycleRefRow> {
  const team = ctx.scopeTeam;
  const text = typeof value === 'number' ? String(value) : stringValue(value);
  if (!team) throw invalid(ctx, `Cycle "${text}" needs a team. Set the team as well.`);
  const ref = parseCycleRef(text);
  const groups = groupsFilter(ctx.actor);
  // SPEC-032 §4.2: previous is the newest cycle that has ended, next the first upcoming one.
  const [condition, order, arg]: [string, string, unknown] =
    ref?.by === 'id'
      ? ['id = $3::uuid', 'number', ref.id]
      : ref?.by === 'number'
        ? ['number = $3::int', 'number', ref.number]
        : ref?.by === 'relative' && ref.which === 'current'
          ? ['state = $3', 'number', 'active']
          : ref?.by === 'relative' && ref.which === 'next'
            ? ['state = $3', 'number', 'upcoming']
            : ["state IN ('closing', $3)", 'number DESC', 'completed'];
  const { rows } = await ctx.db.query<CycleRefRow>(
    `SELECT id, team_id AS "teamId", number, state, sync_groups AS "syncGroups"
       FROM cycles
      WHERE team_id = $1 AND ($2::text[] IS NULL OR sync_groups && $2::text[]) AND ${condition}
      ORDER BY ${order}
      LIMIT 1`,
    [team.id, groups, arg],
  );
  const row = ref === undefined ? undefined : rows[0];
  if (row === undefined) throw refNotFound('CycleRef', text, ctx.path, team);
  return row;
}

interface ProjectRefRow extends RefEntity {
  name: string;
  leadTeamId: string | null;
  syncGroups: string[];
}

async function lookupProject(value: string, ctx: LookupContext): Promise<ProjectRefRow> {
  const ref = parseNamedRef(value);
  const groups = groupsFilter(ctx.actor);
  // A limited key reaches a project through one of its teams (ADR-0038).
  const keyTeams = keyTeamLimit(ctx.actor);
  const byId = ref?.by === 'id';
  const { rows } =
    ref?.by === 'id' || ref?.by === 'name'
      ? await ctx.db.query<ProjectRefRow>(
          `SELECT p.id, p.name, p.lead_team_id AS "leadTeamId", p.sync_groups AS "syncGroups"
             FROM projects p
            WHERE ${byId ? 'p.id = $1::uuid' : 'lower(p.name) = lower($1) AND p.deleted_at IS NULL'}
              AND ($2::text[] IS NULL OR p.sync_groups && $2::text[])
              AND ($3::uuid[] IS NULL OR EXISTS (
                    SELECT 1 FROM project_teams pt WHERE pt.project_id = p.id AND pt.team_id = ANY($3::uuid[])))
            ORDER BY p.name COLLATE "C", p.id`,
          [ref.by === 'id' ? ref.id : ref.name, groups, keyTeams],
        )
      : { rows: [] };
  const picked = pickByName(rows, (row) => row.name === value.trim());
  if (picked === undefined) throw refNotFound('ProjectRef', value, ctx.path);
  if (isAmbiguous(picked)) {
    throw ambiguousOrInactive(
      ctx,
      `${picked.ambiguous.length} projects match "${value}". Use the project id instead.`,
      candidates(picked.ambiguous, (p) => p.name),
    );
  }
  return picked;
}

interface DocumentRefRow extends RefEntity {
  title: string;
  teamId: string | null;
  projectId: string | null;
  syncGroups: string[];
}

/**
 * A document by id or exact title (SPEC-043 §6, E-1). A limited key reads workspace documents,
 * its teams' and those of a project one of its teams works on (§5.3). A title never names a
 * deleted document or one of a deleted project; an id does (`document.get`, `.restore`).
 */
async function lookupDocument(value: string, ctx: LookupContext): Promise<DocumentRefRow> {
  const ref = parseNamedRef(value);
  const byId = ref?.by === 'id';
  const { rows } =
    ref?.by === 'id' || ref?.by === 'name'
      ? await ctx.db.query<DocumentRefRow>(
          `SELECT d.id, d.title, d.team_id AS "teamId", d.project_id AS "projectId",
                  d.sync_groups AS "syncGroups"
             FROM documents d
             LEFT JOIN projects p ON p.id = d.project_id
            WHERE ${byId ? 'd.id = $1::uuid' : 'd.title = $1 AND d.deleted_at IS NULL AND p.deleted_at IS NULL'}
              AND ($2::text[] IS NULL OR d.sync_groups && $2::text[])
              AND ($3::uuid[] IS NULL
                   OR (d.team_id IS NULL AND d.project_id IS NULL)
                   OR d.team_id = ANY($3::uuid[])
                   OR EXISTS (
                     SELECT 1 FROM project_teams pt
                      WHERE pt.project_id = d.project_id AND pt.team_id = ANY($3::uuid[])))
            ORDER BY d.title COLLATE "C", d.id`,
          [ref.by === 'id' ? ref.id : ref.name, groupsFilter(ctx.actor), keyTeamLimit(ctx.actor)],
        )
      : { rows: [] };
  const [only, second] = rows;
  if (only === undefined) throw refNotFound('DocumentRef', value, ctx.path);
  if (second !== undefined) {
    throw ambiguousOrInactive(
      ctx,
      `${rows.length} documents are titled "${value}". Use the document id instead.`,
      candidates(rows, (d) => d.title),
    );
  }
  return only;
}

/** A project's or team's link, by id only (SPEC-043 §6). */
async function lookupResourceLink(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<{
          id: string;
          teamId: string | null;
          projectId: string | null;
          syncGroups: string[];
        }>(
          `SELECT l.id, l.team_id AS "teamId", l.project_id AS "projectId",
                  l.sync_groups AS "syncGroups"
             FROM resource_links l
            WHERE l.id = $1::uuid AND ($2::text[] IS NULL OR l.sync_groups && $2::text[])
              AND ($3::uuid[] IS NULL
                   OR l.team_id = ANY($3::uuid[])
                   OR EXISTS (
                     SELECT 1 FROM project_teams pt
                      WHERE pt.project_id = l.project_id AND pt.team_id = ANY($3::uuid[])))`,
          [ref.id, groupsFilter(ctx.actor), keyTeamLimit(ctx.actor)],
        )
      : { rows: [] };
  const row = rows[0];
  if (row === undefined) throw refNotFound('ResourceLinkRef', value, ctx.path);
  return row;
}

async function lookupMilestone(value: string, ctx: LookupContext): Promise<RefEntity> {
  const ref = parseIdRef(value);
  const keyTeams = keyTeamLimit(ctx.actor);
  const { rows } =
    ref?.by === 'id'
      ? await ctx.db.query<{ id: string; projectId: string; syncGroups: string[] }>(
          `SELECT m.id, m.project_id AS "projectId", m.sync_groups AS "syncGroups"
             FROM project_milestones m
            WHERE m.id = $1 AND ($2::text[] IS NULL OR m.sync_groups && $2::text[])
              AND ($3::uuid[] IS NULL OR EXISTS (
                    SELECT 1 FROM project_teams pt WHERE pt.project_id = m.project_id AND pt.team_id = ANY($3::uuid[])))`,
          [ref.id, groupsFilter(ctx.actor), keyTeams],
        )
      : { rows: [] };
  const row = rows[0];
  if (row === undefined) throw refNotFound('MilestoneRef', value, ctx.path);
  return row;
}
