/**
 * Client reference resolution (SPEC-003 §4, PLAN-002 S8) over the replica, for
 * `optimistic()` and command-menu parsing. It follows the server's rules
 * (`apps/server/src/executor/refs/sources.ts`) so a reference resolves to the
 * same row on both sides:
 * - names match case-insensitively, and an exact-case match wins over other
 *   case variants; several matches are ambiguous;
 * - statuses resolve within a team, and a status without one is not found;
 * - a team's labels win over workspace labels with the same name, and without
 *   a team only workspace labels match;
 * - deactivated users match only with `allowInactive`.
 *
 * Visibility needs no check here: the replica only holds rows this user may
 * see, so an invisible row is simply `notFound`, as on the server.
 *
 * Teams, users, statuses and labels number in the hundreds at most (NFR
 * reference scale), so lookups scan the model rather than needing indexes.
 */
import type {
  ClientRefResolver,
  RefEntity,
  RefLookup,
  RefLookupOptions,
  RefType,
} from '@surface/domain';
import {
  parseCycleRef,
  parseIdRef,
  parseIssueRef,
  parseLabelRef,
  parseNamedRef,
  parseTeamRef,
  parseUserRef,
} from '@surface/domain';
import { rowOf } from './instance.js';
import type { ReadonlyPool } from './pool.js';

/** The synced model behind each reference type the client resolves (PLAN-001, PLAN-011 S3). */
export const REF_MODELS = {
  TeamRef: 'Team',
  UserRef: 'User',
  StatusRef: 'WorkflowStatus',
  LabelRef: 'Label',
  IssueRef: 'Issue',
  CommentRef: 'Comment',
  AttachmentRef: 'Attachment',
  ViewRef: 'CustomView',
  FavoriteRef: 'Favorite',
  RecentRef: 'Recent',
  TemplateRef: 'Template',
  CycleRef: 'Cycle',
  ProjectRef: 'Project',
  MilestoneRef: 'ProjectMilestone',
  DocumentRef: 'Document',
  ResourceLinkRef: 'ResourceLink',
} as const satisfies Partial<Record<RefType, string>>;

const NOT_FOUND: RefLookup = { status: 'notFound' };

/** The rows references resolve against: the replica, or the overlay being built. */
export interface RefSource {
  /** Every row of a model (an unknown model has none). */
  readonly rows: (model: string) => RefEntity[];
  readonly row: (model: string, id: string) => RefEntity | undefined;
}

/** The replica as views see it. */
export function poolRefSource(pool: ReadonlyPool): RefSource {
  const known = (model: string) => pool.models.some((def) => def.name === model);
  return {
    rows: (model) => (known(model) ? pool.all(model).map(rowOf) : []),
    row: (model, id) => {
      const instance = known(model) ? pool.get(model, id) : undefined;
      return instance && rowOf(instance);
    },
  };
}

/** `me` is the signed-in user's id. */
export function createClientRefResolver(
  source: RefSource,
  me: () => string | undefined,
): ClientRefResolver {
  const rows = (model: string) => source.rows(model);
  const byId = (model: string, id: string) => source.row(model, id);

  const found = (entity: RefEntity | undefined): RefLookup =>
    entity ? { status: 'found', entity } : NOT_FOUND;

  return {
    resolve(type, value, options = {}) {
      if (type === 'CycleRef') return found(cycle(value, options));
      if (typeof value !== 'string') return NOT_FOUND;
      switch (type) {
        case 'ProjectRef':
          return project(value);
        case 'MilestoneRef': {
          const ref = parseIdRef(value);
          return found(ref?.by === 'id' ? byId(REF_MODELS.MilestoneRef, ref.id) : undefined);
        }
        case 'TeamRef':
          return found(team(value));
        case 'UserRef':
          return user(value, options);
        case 'StatusRef':
          return status(value, options);
        case 'LabelRef':
          return label(value, options);
        case 'IssueRef':
          return found(issue(value));
        // By id only, among the comments the replica holds (PLAN-013 S3).
        case 'CommentRef': {
          const ref = parseIdRef(value);
          return found(ref?.by === 'id' ? byId(REF_MODELS.CommentRef, ref.id) : undefined);
        }
        // By id only, among the attachments the replica holds (PLAN-014 S4a).
        case 'AttachmentRef': {
          const ref = parseIdRef(value);
          return found(ref?.by === 'id' ? byId(REF_MODELS.AttachmentRef, ref.id) : undefined);
        }
        // By id only, among the user's own favorites (PLAN-021 S6).
        case 'FavoriteRef': {
          const ref = parseIdRef(value);
          return found(ref?.by === 'id' ? byId(REF_MODELS.FavoriteRef, ref.id) : undefined);
        }
        // By id only, among the user's own recents (PLAN-023 S10).
        case 'RecentRef': {
          const ref = parseIdRef(value);
          return found(ref?.by === 'id' ? byId(REF_MODELS.RecentRef, ref.id) : undefined);
        }
        // By id, or by name within the team (PLAN-044 S2).
        case 'TemplateRef': {
          const ref = parseNamedRef(value);
          if (ref?.by === 'id') return found(byId(REF_MODELS.TemplateRef, ref.id));
          if (ref?.by !== 'name') return NOT_FOUND;
          const inTeam = rows(REF_MODELS.TemplateRef).filter(
            (row) => row.teamId === options.scopeTeamId,
          );
          return pick(sameName(inTeam, 'name', ref.name), (row) => row.name === ref.name);
        }
        // Invites are never in the replica: the server resolves them (PLAN-001 S5).
        case 'InviteRef':
          return NOT_FOUND;
        // Sessions are server-side only (`session.list`), so the server resolves them (PLAN-001 S6).
        case 'SessionRef':
          return NOT_FOUND;
        // API keys are server-only too (SPEC-060 §5.1): the server resolves them.
        case 'ApiKeyRef':
          return NOT_FOUND;
        // Their models arrive with later milestones; until then nothing matches. Files are
        // server-only (SPEC-014 D15): the server resolves them.
        case 'FileRef':
        case 'InitiativeRef':
          return NOT_FOUND;
        // An id, or an exact title (the server's `lookupDocument`); links by id only.
        case 'DocumentRef':
          return document(value);
        case 'ResourceLinkRef': {
          const ref = parseIdRef(value);
          return found(ref?.by === 'id' ? byId(REF_MODELS.ResourceLinkRef, ref.id) : undefined);
        }
        // An id, or an exact name (the server's `lookupView`); the replica holds the views the
        // user may see, so a view they can't see is not found, as there (PLAN-021 S7a).
        case 'ViewRef':
          return view(value);
      }
    },
  };

  function view(value: string): RefLookup {
    const ref = parseNamedRef(value);
    if (ref?.by === 'id') return found(byId(REF_MODELS.ViewRef, ref.id));
    if (ref?.by !== 'name') return NOT_FOUND;
    // The name matches exactly, case included, as `v.name = $1` does on the server.
    const matches = rows(REF_MODELS.ViewRef)
      .filter((row) => row.name === ref.name)
      .sort((a, b) => compare(a.id, b.id));
    const [only] = matches;
    if (only === undefined) return NOT_FOUND;
    return matches.length === 1
      ? { status: 'found', entity: only }
      : { status: 'ambiguous', candidates: matches };
  }

  function document(value: unknown): RefLookup {
    if (typeof value !== 'string') return NOT_FOUND;
    const ref = parseNamedRef(value);
    if (ref?.by === 'id') return found(byId(REF_MODELS.DocumentRef, ref.id));
    if (ref?.by !== 'name') return NOT_FOUND;
    const deletedProjects = new Set(
      rows(REF_MODELS.ProjectRef)
        .filter((row) => row.deletedAt !== null)
        .map((row) => row.id),
    );
    const matches = rows(REF_MODELS.DocumentRef)
      .filter(
        (row) =>
          row.title === ref.name &&
          row.deletedAt === null &&
          !(typeof row.projectId === 'string' && deletedProjects.has(row.projectId)),
      )
      .sort((a, b) => compare(a.id, b.id));
    const [only] = matches;
    if (matches.length > 1) return { status: 'ambiguous', candidates: matches };
    return found(only);
  }

  function cycle(value: unknown, options: RefLookupOptions): RefEntity | undefined {
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const ref = parseCycleRef(String(value));
    const cycles = rows(REF_MODELS.CycleRef);
    if (ref?.by === 'id') return byId(REF_MODELS.CycleRef, ref.id);
    const inTeam = cycles
      .filter((row) => row.teamId === options.scopeTeamId)
      .sort((a, b) => Number(a.number) - Number(b.number));
    if (ref?.by === 'number') return inTeam.find((row) => row.number === ref.number);
    if (ref?.by !== 'relative') return undefined;
    if (ref.which === 'current') return inTeam.find((row) => row.state === 'active');
    if (ref.which === 'next') return inTeam.find((row) => row.state === 'upcoming');
    return inTeam.filter((row) => row.state === 'closing' || row.state === 'completed').at(-1);
  }

  function project(value: string): RefLookup {
    const ref = parseNamedRef(value);
    if (ref?.by === 'id') return found(byId(REF_MODELS.ProjectRef, ref.id));
    if (ref?.by !== 'name') return NOT_FOUND;
    const name = ref.name.toLowerCase();
    const matches = rows(REF_MODELS.ProjectRef).filter(
      (row) =>
        typeof row.name === 'string' && row.name.toLowerCase() === name && row.deletedAt === null,
    );
    const exact = matches.filter((row) => row.name === ref.name);
    const pool = exact.length > 0 ? exact : matches;
    const [first] = pool;
    if (pool.length > 1) return { status: 'ambiguous', candidates: pool };
    return found(first);
  }

  function team(value: string): RefEntity | undefined {
    const ref = parseTeamRef(value);
    if (ref?.by === 'id') return byId(REF_MODELS.TeamRef, ref.id);
    if (ref?.by === 'key') return rows(REF_MODELS.TeamRef).find((row) => row.key === ref.key);
    return undefined;
  }

  /**
   * By id, or by identifier (`ENG-42`, any case) through the team's key. A pending issue has no
   * number yet, so only its id finds it (SPEC-011 §4.1). The replica holds only issues the user
   * may see, so an invisible one is simply not found, as on the server (E13).
   */
  function issue(value: string): RefEntity | undefined {
    const ref = parseIssueRef(value);
    if (ref?.by === 'id') return byId(REF_MODELS.IssueRef, ref.id);
    if (ref?.by !== 'identifier') return undefined;
    const owner = rows(REF_MODELS.TeamRef).find((row) => row.key === ref.key);
    if (owner === undefined) return undefined;
    return rows(REF_MODELS.IssueRef).find(
      (row) => row.teamId === owner.id && row.number === ref.number,
    );
  }

  function user(value: string, options: RefLookupOptions): RefLookup {
    const ref = parseUserRef(value);
    let matches: RefEntity[] = [];
    if (ref?.by === 'id' || ref?.by === 'me') {
      const id = ref.by === 'id' ? ref.id : me();
      const row = id === undefined ? undefined : byId(REF_MODELS.UserRef, id);
      matches = row ? [row] : [];
    } else if (ref?.by === 'email') {
      matches = rows(REF_MODELS.UserRef).filter((row) => row.email === ref.email);
    } else if (ref?.by === 'name') {
      matches = sortByName(sameName(rows(REF_MODELS.UserRef), 'displayName', ref.name));
    }
    const picked = pick(matches, (row) => row.displayName === value.trim());
    if (picked.status !== 'found') return picked;
    return picked.entity.active === false && !options.allowInactive ? NOT_FOUND : picked;
  }

  function status(value: string, options: RefLookupOptions): RefLookup {
    const teamId = options.scopeTeamId;
    if (teamId === undefined) return NOT_FOUND;
    const ref = parseNamedRef(value);
    if (ref?.by === 'id') {
      const row = byId(REF_MODELS.StatusRef, ref.id);
      return found(row?.teamId === teamId ? row : undefined);
    }
    if (ref?.by !== 'name') return NOT_FOUND;
    const inTeam = rows(REF_MODELS.StatusRef).filter((row) => row.teamId === teamId);
    return pick(sortByName(sameName(inTeam, 'name', ref.name)), (row) => row.name === value.trim());
  }

  function label(value: string, options: RefLookupOptions): RefLookup {
    const teamId = options.scopeTeamId ?? null;
    const usable = (row: RefEntity) => row.teamId === null || row.teamId === teamId;
    const ref = parseLabelRef(value);
    // SPEC-010 §6: an id resolves to any label the replica holds, with or without a team.
    if (ref?.by === 'id') return found(byId(REF_MODELS.LabelRef, ref.id));
    if (ref?.by !== 'name' && ref?.by !== 'groupLabel') return NOT_FOUND;
    let matches = sameName(rows(REF_MODELS.LabelRef).filter(usable), 'name', ref.name);
    if (ref.by === 'groupLabel') {
      const wanted = ref.group.toLowerCase();
      matches = matches.filter((row) => {
        const parent = typeof row.parentId === 'string' ? byId('Label', row.parentId) : undefined;
        return typeof parent?.name === 'string' && parent.name.toLowerCase() === wanted;
      });
    }
    // SPEC-003 §4: the team's labels win over workspace labels with the same name.
    const teamRows = matches.filter((row) => row.teamId !== null);
    const candidates = sortLabels(teamRows.length > 0 ? teamRows : matches);
    return pick(candidates, (row) => row.name === ref.name);
  }

  /** Sorted like the server's `ORDER BY p.name NULLS FIRST, l.name, l.id` (`COLLATE "C"`). */
  function sortLabels(labels: RefEntity[]): RefEntity[] {
    const group = (row: RefEntity): string | undefined => {
      const parent = typeof row.parentId === 'string' ? byId('Label', row.parentId) : undefined;
      return typeof parent?.name === 'string' ? parent.name : undefined;
    };
    return labels.sort(
      (a, b) =>
        compareNullsFirst(group(a), group(b)) ||
        compare(String(a.name), String(b.name)) ||
        compare(a.id, b.id),
    );
  }
}

function sameName(rows: RefEntity[], field: string, name: string): RefEntity[] {
  const wanted = name.toLowerCase();
  return rows.filter((row) => {
    const value = row[field];
    return typeof value === 'string' && value.toLowerCase() === wanted;
  });
}

/** The only match, else the only exact-case match, else ambiguous (server `pickByName`). */
function pick(rows: RefEntity[], exact: (row: RefEntity) => boolean): RefLookup {
  const [only] = rows;
  if (only === undefined) return NOT_FOUND;
  if (rows.length === 1) return { status: 'found', entity: only };
  const exactRows = rows.filter(exact);
  const [first] = exactRows;
  if (exactRows.length === 1 && first) return { status: 'found', entity: first };
  return { status: 'ambiguous', candidates: exactRows.length > 1 ? exactRows : rows };
}

/** Sorted like `ORDER BY name COLLATE "C", id`: by UTF-16 code unit, which matches for BMP text. */
function sortByName(rows: RefEntity[]): RefEntity[] {
  const name = (row: RefEntity) => String(row.displayName ?? row.name);
  return rows.sort((a, b) => compare(name(a), name(b)) || compare(a.id, b.id));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNullsFirst(a: string | undefined, b: string | undefined): number {
  if (a === undefined) return b === undefined ? 0 : -1;
  return b === undefined ? 1 : compare(a, b);
}
