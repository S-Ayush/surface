/**
 * Reference types (SPEC-003 §4): inputs name other entities in human-friendly forms (`ENG`,
 * `me`, an email, a status name), and the executor resolves them to rows before the
 * permission check. Parsed input keeps the reference as the caller wrote it, so inputs stay
 * plain JSON for the mutation queue and idempotency records; the resolvers do the lookup.
 */
import { z } from 'zod';

/** JSON Schema / Zod metadata key naming the reference type of a field (SPEC-003 §10). */
export const SURFACE_REF_KEY = 'x-surface-ref';
/** Metadata key naming the input field a scoped reference resolves within (SPEC-003 §4). */
export const SURFACE_REF_SCOPE_KEY = 'x-surface-ref-scope';
/** Metadata key on a `UserRef` that also accepts deactivated users. */
export const SURFACE_REF_ALLOW_INACTIVE_KEY = 'x-surface-ref-allow-inactive';
/**
 * Metadata key on a `FileRef` that also resolves a detached attachment file of an issue the
 * caller sees (SPEC-014 D28): only `attachment.createFile`'s `file`, for the undo of a removal.
 */
export const SURFACE_REF_ALLOW_DETACHED_KEY = 'x-surface-ref-allow-detached';
/**
 * Metadata key marking a lenient reference (SPEC-003 §4, PLAN-020 S7). **The one marker for every
 * lenient form**: PLAN-022 S4 adds `eachOrSkip` and `elementFail` to `REF_MODES`, never another
 * key or a boolean. Where it may appear is pinned by `LENIENT_REF_OPERATIONS` (§11 rule 9).
 */
export const SURFACE_REF_MODE_KEY = 'x-surface-ref-mode';

/**
 * The values of `x-surface-ref-mode` the executor handles. The reference plan refuses any other
 * value, so a new form can't be declared before the resolver handles it.
 */
export const REF_MODES = ['orAbsent', 'eachOrSkip', 'elementFail'] as const;
export type RefMode = (typeof REF_MODES)[number];

export function isRefMode(value: unknown): value is RefMode {
  return typeof value === 'string' && (REF_MODES as readonly string[]).includes(value);
}

export const REF_TYPES = [
  'TeamRef',
  'UserRef',
  'StatusRef',
  'LabelRef',
  'IssueRef',
  'CycleRef',
  'ProjectRef',
  'MilestoneRef',
  'InitiativeRef',
  'DocumentRef',
  'ResourceLinkRef',
  'ViewRef',
  'InviteRef',
  'SessionRef',
  'ApiKeyRef',
  'FileRef',
  'CommentRef',
  'AttachmentRef',
  'FavoriteRef',
  'RecentRef',
  'TemplateRef',
] as const;

export type RefType = (typeof REF_TYPES)[number];

export function isRefType(value: unknown): value is RefType {
  return typeof value === 'string' && (REF_TYPES as readonly string[]).includes(value);
}

/**
 * Reference types whose entities exist (M0's, `IssueRef` from PLAN-011 S3, `CommentRef` from
 * PLAN-013 S3 and `AttachmentRef` from PLAN-014 S4a). The others are declared for docs and lint.
 */
export const AVAILABLE_REF_TYPES: ReadonlySet<RefType> = new Set([
  'TeamRef',
  'UserRef',
  'StatusRef',
  'LabelRef',
  'IssueRef',
  'CycleRef',
  'ProjectRef',
  'MilestoneRef',
  'InviteRef',
  'SessionRef',
  'ApiKeyRef',
  'FileRef',
  'CommentRef',
  'AttachmentRef',
  'FavoriteRef',
  'RecentRef',
  'DocumentRef',
  'ResourceLinkRef',
  'TemplateRef',
]);

/** First milestone where an unavailable reference type can be resolved. */
export const REF_AVAILABLE_FROM: Readonly<Record<RefType, string>> = {
  TeamRef: 'M0',
  UserRef: 'M0',
  StatusRef: 'M0',
  LabelRef: 'M0',
  IssueRef: 'M1',
  CycleRef: 'M1',
  ProjectRef: 'M3',
  MilestoneRef: 'M3',
  InitiativeRef: 'M3',
  DocumentRef: 'M3',
  ResourceLinkRef: 'M3',
  ViewRef: 'M2',
  InviteRef: 'M0',
  SessionRef: 'M0',
  ApiKeyRef: 'M6',
  FileRef: 'M0',
  CommentRef: 'M1',
  AttachmentRef: 'M1',
  FavoriteRef: 'M2',
  RecentRef: 'M2',
  TemplateRef: 'M4',
};

/**
 * A row a reference resolved to. `syncGroups` is the row's visibility, used by `p.canSee`.
 * Server and client resolvers both return this shape.
 */
export interface RefEntity {
  readonly id: string;
  readonly [field: string]: unknown;
}

// ---------------------------------------------------------------------------------------------
// Formats

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEAM_KEY = /^[A-Za-z]{2,5}$/;
const IDENTIFIER = /^([A-Za-z]{2,5})-([1-9][0-9]*)$/;
const EMAIL = /^[^\s@]+@[^\s@]+$/;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** What a reference string means before lookup. Lookups are case-insensitive. */
export type ParsedRef =
  | { readonly by: 'id'; readonly id: string }
  | { readonly by: 'key'; readonly key: string }
  | { readonly by: 'me' }
  | { readonly by: 'email'; readonly email: string }
  | { readonly by: 'name'; readonly name: string }
  | { readonly by: 'groupLabel'; readonly group: string; readonly name: string }
  | { readonly by: 'identifier'; readonly key: string; readonly number: number }
  | { readonly by: 'number'; readonly number: number }
  | { readonly by: 'relative'; readonly which: 'current' | 'next' | 'previous' };

/** `uuid` or a team key (any case; keys are stored uppercase). */
export function parseTeamRef(value: string): ParsedRef | undefined {
  const v = value.trim();
  if (isUuid(v)) return { by: 'id', id: v.toLowerCase() };
  if (TEAM_KEY.test(v)) return { by: 'key', key: v.toUpperCase() };
  return undefined;
}

/** `uuid`, `me`, an email, or a display name, tried in that order. */
export function parseUserRef(value: string): ParsedRef | undefined {
  const v = value.trim();
  if (v === '') return undefined;
  if (isUuid(v)) return { by: 'id', id: v.toLowerCase() };
  if (v.toLowerCase() === 'me') return { by: 'me' };
  if (EMAIL.test(v)) return { by: 'email', email: v.toLowerCase() };
  return { by: 'name', name: v };
}

/** `uuid` or an exact name: statuses, labels, projects, initiatives, documents, views. */
export function parseNamedRef(value: string): ParsedRef | undefined {
  const v = value.trim();
  if (v === '') return undefined;
  if (isUuid(v)) return { by: 'id', id: v.toLowerCase() };
  return { by: 'name', name: v };
}

/**
 * `uuid`, `Group/Label` (spaces around the `/` ignored, SPEC-010 D19), or an exact name. A name
 * has no `/` of its own (SPEC-010 §4.2), so the first `/` always separates the group.
 */
export function parseLabelRef(value: string): ParsedRef | undefined {
  const v = value.trim();
  if (v === '') return undefined;
  if (isUuid(v)) return { by: 'id', id: v.toLowerCase() };
  const slash = v.indexOf('/');
  if (slash < 0) return { by: 'name', name: v };
  const group = v.slice(0, slash).trim();
  const name = v.slice(slash + 1).trim();
  return group === '' || name === '' ? undefined : { by: 'groupLabel', group, name };
}

/** `uuid` only: invites and sessions have no name to look up (PLAN-001 S5). */
export function parseIdRef(value: string): ParsedRef | undefined {
  const v = value.trim();
  return isUuid(v) ? { by: 'id', id: v.toLowerCase() } : undefined;
}

/** `uuid` or an identifier like `ENG-123`. */
export function parseIssueRef(value: string): ParsedRef | undefined {
  const v = value.trim();
  if (isUuid(v)) return { by: 'id', id: v.toLowerCase() };
  const match = IDENTIFIER.exec(v);
  if (match?.[1] && match[2]) {
    return { by: 'identifier', key: match[1].toUpperCase(), number: Number(match[2]) };
  }
  return undefined;
}

/** `uuid`, a cycle number, or `current` / `next` / `previous`. */
export function parseCycleRef(value: string | number): ParsedRef | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? { by: 'number', number: value } : undefined;
  }
  const v = value.trim();
  if (isUuid(v)) return { by: 'id', id: v.toLowerCase() };
  const lower = v.toLowerCase();
  if (lower === 'current' || lower === 'next' || lower === 'previous') {
    return { by: 'relative', which: lower };
  }
  if (/^[1-9][0-9]*$/.test(v)) return { by: 'number', number: Number(v) };
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Schemas

interface RefMeta {
  readonly [SURFACE_REF_KEY]: RefType;
  readonly description: string;
  readonly [SURFACE_REF_SCOPE_KEY]?: string;
  readonly [SURFACE_REF_ALLOW_INACTIVE_KEY]?: true;
  readonly [SURFACE_REF_ALLOW_DETACHED_KEY]?: true;
}

function refString(
  type: RefType,
  description: string,
  parse: (value: string) => ParsedRef | undefined,
  invalid: string,
  extra: Partial<RefMeta> = {},
) {
  return z
    .string()
    .max(320)
    .refine((value) => parse(value) !== undefined, { message: invalid })
    .meta({ [SURFACE_REF_KEY]: type, description, ...extra });
}

export const TeamRef = refString(
  'TeamRef',
  'Team key like ENG (any case), or a team id',
  parseTeamRef,
  'Use a team key like ENG, or a team id',
);

export const UserRef = refString(
  'UserRef',
  'User id, email, display name, or "me". Active users only',
  parseUserRef,
  'Use a user id, an email, a display name, or "me"',
);

/** A `UserRef` that also resolves deactivated users (e.g. `user.reactivate`). */
export const UserRefIncludingInactive = refString(
  'UserRef',
  'User id, email, display name, or "me". Includes deactivated users',
  parseUserRef,
  'Use a user id, an email, a display name, or "me"',
  { [SURFACE_REF_ALLOW_INACTIVE_KEY]: true },
);

/** Scoped to the team in the input field `team` by default; see `scopedTo`. */
export const StatusRef = refString(
  'StatusRef',
  'Status name in the team, like In Progress (any case), or a status id',
  parseNamedRef,
  'Use a status name or a status id',
  { [SURFACE_REF_SCOPE_KEY]: 'team' },
);

/** Team label first, then workspace label. Scoped to the input field `team` when present. */
export const LabelRef = refString(
  'LabelRef',
  "Label name (the team's labels first, then workspace labels), Group/Label for a label inside a group, or a label id",
  parseLabelRef,
  'Use a label name, Group/Label, or a label id',
  { [SURFACE_REF_SCOPE_KEY]: 'team' },
);

export const IssueRef = refString(
  'IssueRef',
  'Issue identifier like ENG-123 (old ones work after a team move), or an issue id',
  parseIssueRef,
  'Use an issue identifier like ENG-123, or an issue id',
);

/**
 * An invite, by id only (PLAN-001 S5): its email would let anyone who may call the operation
 * probe which addresses have pending invites, since lookup runs before the permission check.
 * Server-only, so the client never resolves one.
 */
export const InviteRef = refString(
  'InviteRef',
  'Invite id, from invite.list',
  parseIdRef,
  'Use an invite id from invite.list',
);

/**
 * One of your own sessions, by id from session.list (PLAN-001 S6). Ids only: sessions have
 * nothing people type. Another user's session is NOT_FOUND. Server-only, like InviteRef.
 */
export const SessionRef = refString(
  'SessionRef',
  'Session id, from session.list',
  parseIdRef,
  'Use a session id from session.list',
);

/**
 * An API key, by id only (SPEC-060 §5.1, §6.1). It resolves the actor's own keys, and any key for an
 * Admin; revoked keys resolve too, so revoking one again is a no-op. Anything else is NOT_FOUND,
 * worded as for an unknown id. Server-only, like SessionRef.
 */
export const ApiKeyRef = refString(
  'ApiKeyRef',
  'API key id, from apiKey.list',
  parseIdRef,
  'Use an API key id from apiKey.list',
);

/**
 * An uploaded file, by the id `POST /files/upload` returned (ADR-0014; PLAN-001 S6: avatars and the
 * workspace logo). Ids only, and only a file you uploaded resolves. Server-only, like InviteRef.
 */
export const FileRef = refString(
  'FileRef',
  'File id, from POST /files/upload',
  parseIdRef,
  'Use a file id from POST /files/upload',
);

/**
 * A `FileRef` that also resolves a detached attachment file of an issue the caller sees (SPEC-014
 * D28), so `attachment.createFile` can undo a removal (§3.5). Opt-in: every other `FileRef` answers
 * `NOT_FOUND` for such a file, exactly like an unknown id.
 */
export const FileRefIncludingDetached = refString(
  'FileRef',
  'File id, from POST /files/upload, or the file of an attachment removed from the same issue',
  parseIdRef,
  'Use a file id from POST /files/upload',
  { [SURFACE_REF_ALLOW_DETACHED_KEY]: true },
);

/**
 * A comment, by id only (SPEC-013 §6.1, §12): resolved to a comment of an issue the caller can
 * see; anything else is NOT_FOUND, worded as for a comment that doesn't exist.
 */
export const CommentRef = refString(
  'CommentRef',
  'Comment id, from comment.list',
  parseIdRef,
  'Use a comment id from comment.list',
);

/**
 * An attachment, by id only (SPEC-014 §6.2, PLAN-014 S4a): resolved to an attachment of an issue
 * the caller can see; anything else is NOT_FOUND, worded as for an attachment that doesn't exist.
 */
export const AttachmentRef = refString(
  'AttachmentRef',
  'Attachment id, from issue.get',
  parseIdRef,
  'Use an attachment id from issue.get',
);

/**
 * A favorite, by id only (SPEC-021 §6, PLAN-021 S6): resolved to one of the caller's own
 * favorites; anything else is NOT_FOUND.
 */
export const FavoriteRef = refString(
  'FavoriteRef',
  'Favorite id, from favorite.list',
  parseIdRef,
  'Use a favorite id from favorite.list',
);

/**
 * An entry of the caller's recent history, by id only (SPEC-023 §6, PLAN-023 S10): anything that
 * isn't one of their own rows is NOT_FOUND.
 */
export const RecentRef = refString(
  'RecentRef',
  'Recent entry id',
  parseIdRef,
  'Use the id of one of your recent entries',
);

export const CycleRef = z
  .union([z.string().max(64), z.number().int().positive()])
  .refine((value) => parseCycleRef(value) !== undefined, {
    message: 'Use a cycle number, "current", "next", "previous", or a cycle id',
  })
  .meta({
    [SURFACE_REF_KEY]: 'CycleRef',
    description: 'Cycle number, current, next, previous, or a cycle id, in the team',
    [SURFACE_REF_SCOPE_KEY]: 'team',
  });

function namedRef(type: RefType, noun: string) {
  return refString(
    type,
    `Exact ${noun} name, or a ${noun} id`,
    parseNamedRef,
    `Use a ${noun} name or a ${noun} id`,
  );
}

export const ProjectRef = namedRef('ProjectRef', 'project');

/** A project milestone, by id only: milestone names repeat between projects (SPEC-033 §6). */
export const MilestoneRef = refString(
  'MilestoneRef',
  'Milestone id, from project.get',
  parseIdRef,
  'Use a milestone id from project.get',
);
export const InitiativeRef = namedRef('InitiativeRef', 'initiative');
export const DocumentRef = namedRef('DocumentRef', 'document');
export const ViewRef = namedRef('ViewRef', 'view');

/** A link of a project or a team, by id only: titles and URLs repeat (SPEC-043 §6). */
export const ResourceLinkRef = refString(
  'ResourceLinkRef',
  'Link id, from project.get',
  parseIdRef,
  'Use a link id from project.get',
);

/** An issue template, by id or by its name in the team named in `team` (SPEC-044 §6). */
export const TemplateRef = refString(
  'TemplateRef',
  'Template id, or its exact name in the team',
  parseNamedRef,
  'Use a template name or a template id',
  { [SURFACE_REF_SCOPE_KEY]: 'team' },
);

/**
 * Re-scopes a scoped reference to another input field, e.g. a status that belongs to the
 * team in `toTeam`: `scopedTo(StatusRef, 'toTeam')`. The scope field must be a `TeamRef` at the
 * top level of the input: the resolver looks it up by key, not by dot-path.
 */
export function scopedTo<T extends z.ZodType>(ref: T, field: string): T {
  return ref.meta({ ...ref.meta(), [SURFACE_REF_SCOPE_KEY]: field });
}

/**
 * Declares a single reference absent when it doesn't resolve (SPEC-003 §4, SPEC-020 §4.3 item 2):
 * unknown, purged, in a team the actor can't see, or outside an API key's `teamIds` all leave it
 * out of `ctx.refs`, the same way. Wrap the reference itself, before `.nullable()` or
 * `.optional()`: `orAbsent(IssueRef).nullable().optional()`.
 */
export function orAbsent<T extends z.ZodType>(ref: T): T {
  return ref.meta({ ...ref.meta(), [SURFACE_REF_MODE_KEY]: 'orAbsent' satisfies RefMode });
}

/**
 * Marks the reference an element of a bulk call is scoped by (`updates[].issue`, or the items of
 * `issues: IssueRef[]`): when it doesn't resolve, that element alone is left out (a skip), and the
 * call goes on (SPEC-022 §6.2 item 2, PLAN-022 S4). Wrap the reference itself, before `.nullable()`.
 */
export function eachOrSkip<T extends z.ZodType>(ref: T): T {
  return ref.meta({ ...ref.meta(), [SURFACE_REF_MODE_KEY]: 'eachOrSkip' satisfies RefMode });
}

/**
 * Marks any other reference of a bulk element (`updates[].status`, `.assignee`, `.addLabels[]`):
 * when it fails (not found, ambiguous, deactivated), that element's result is the error, and the
 * other elements still resolve (SPEC-022 §6.2 item 2, PLAN-022 S4).
 */
export function elementFail<T extends z.ZodType>(ref: T): T {
  return ref.meta({ ...ref.meta(), [SURFACE_REF_MODE_KEY]: 'elementFail' satisfies RefMode });
}

// ---------------------------------------------------------------------------------------------
// Client resolution (implemented over the client store in PLAN-002 S6)

/** The outcome of looking one reference up. */
export type RefLookup =
  | { readonly status: 'found'; readonly entity: RefEntity }
  | { readonly status: 'notFound' }
  | { readonly status: 'ambiguous'; readonly candidates: readonly RefEntity[] };

export interface RefLookupOptions {
  /** Team id for scoped references (statuses, team labels, cycles). */
  readonly scopeTeamId?: string;
  /** `UserRef` only: also match deactivated users. */
  readonly allowInactive?: boolean;
}

/**
 * Resolves references against the local replica, for `optimistic()` and command-menu parsing
 * (SPEC-003 §4). It follows the server's rules: same formats, same ambiguity, and rows outside
 * the replica are `notFound`. `me` is the signed-in user.
 */
export interface ClientRefResolver {
  resolve(type: RefType, value: string | number, options?: RefLookupOptions): RefLookup;
}
