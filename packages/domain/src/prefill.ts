// The pre-filled create URL (SPEC-023 §3.9, PLAN-023 S26): `/new?…` and `/team/:key/new?…` read
// into the composer's starting values, and `prefillUrl` writes one back from an issue. Pure: it
// resolves names only against the store it is given (the client's replica), so a private team the
// user can't see, and its statuses, labels and members, read exactly like values that don't exist
// (SPEC-023 §5.3 item 11). Every value from a link is plain data: nothing here interprets it as
// markup or as an address, and the description stays Markdown text for the caller to convert.
import { type EstimateConfig, isValidEstimate } from './estimate.js';
import {
  ISSUE_LABEL_LIMIT,
  ISSUE_TITLE_MAX_LENGTH,
  issueStatusProblem,
  normalizeTitle,
} from './issue.js';
import type { StatusCategory } from './status-category.js';

/** A link longer than this leaves the description out when it is made (SPEC-023 §3.9 item 6). */
export const PREFILL_URL_MAX_LENGTH = 8000;

/** The longest description a link may carry in; more is dropped with the note, not cut. */
export const PREFILL_DESCRIPTION_MAX_LENGTH = 50_000;

/** What a link may set. `cycle`, `project`, `projectMilestone`, `template` and `links` wait for M3/M4. */
export const PREFILL_IGNORED_PARAMS = [
  'cycle',
  'project',
  'projectMilestone',
  'template',
  'links',
] as const;

const PRIORITY_NAMES: Readonly<Record<string, number>> = {
  none: 0,
  urgent: 1,
  high: 2,
  medium: 3,
  low: 4,
};
const PRIORITY_VALUE_NAMES = ['none', 'urgent', 'high', 'medium', 'low'] as const;

/** What the parser reads of the replica: only rows the user can see. */
export interface PrefillStore {
  /** The signed-in user (`assignee=me`). */
  readonly me: string;
  /** The team a link without a usable team opens in (the composer's default team), if any. */
  readonly defaultTeamId: string | undefined;
  readonly teams: readonly {
    readonly id: string;
    readonly key: string;
    readonly private: boolean;
    readonly estimate: EstimateConfig;
  }[];
  /** Members of each private team (only private teams' are needed). */
  readonly members: Readonly<Record<string, readonly string[]>>;
  readonly statuses: readonly {
    readonly id: string;
    readonly teamId: string;
    readonly name: string;
    readonly category: StatusCategory;
  }[];
  readonly labels: readonly {
    readonly id: string;
    /** Null for a workspace label. */
    readonly teamId: string | null;
    readonly name: string;
    readonly archived: boolean;
    readonly isGroup: boolean;
  }[];
  readonly users: readonly {
    readonly id: string;
    readonly name: string;
    readonly displayName: string;
    readonly active: boolean;
  }[];
}

export interface PrefillValues {
  /** Undefined: no usable team and no default (the composer then can't open). */
  readonly teamId: string | undefined;
  readonly title: string;
  /** Markdown, to be converted by the caller; null when absent. */
  readonly description: string | null;
  readonly statusId: string | null;
  /** 0 none, 1 urgent … 4 low. */
  readonly priority: number;
  readonly assigneeId: string | null;
  readonly estimate: number | null;
  readonly labelIds: readonly string[];
}

export interface PrefillResult extends PrefillValues {
  /** What didn't apply, as `assignee "bob"`, for the note "Not applied from the link: …". */
  readonly dropped: readonly string[];
}

export const NOT_APPLIED_PREFIX = 'Not applied from the link: ';

/** The note under the composer header, or undefined when everything applied. */
export function prefillNote(dropped: readonly string[]): string | undefined {
  return dropped.length === 0 ? undefined : `${NOT_APPLIED_PREFIX}${dropped.join(', ')}.`;
}

const quote = (value: string) => {
  // Shown back in the note; long or control-laden values are shortened so the note stays one line.
  const clean = [...value]
    .filter((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f)
    .join('');
  const shown = [...clean].length > 40 ? `${[...clean].slice(0, 40).join('')}…` : clean;
  return `"${shown}"`;
};

/** Removes NUL and other control characters except tab and line breaks. */
const stripControls = (text: string) =>
  [...text]
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
    })
    .join('')
    .replaceAll('\u007f', '');

/** A decoded query string. A repeated name keeps its first value; a broken `%` escape stays as typed. */
class Params {
  private readonly map = new Map<string, string>();
  constructor(search: string) {
    const text = search.startsWith('?') ? search.slice(1) : search;
    for (const part of text.split('&')) {
      if (part === '') continue;
      const eq = part.indexOf('=');
      const name = decode(eq === -1 ? part : part.slice(0, eq));
      const value = decode(eq === -1 ? '' : part.slice(eq + 1));
      if (!this.map.has(name)) this.map.set(name, value);
    }
  }
  get(name: string): string | null {
    return this.map.get(name) ?? null;
  }
  has(name: string): boolean {
    return this.map.has(name);
  }
}

function decode(raw: string): string {
  const spaced = raw.replaceAll('+', ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

const encode = (value: string) => encodeURIComponent(value).replaceAll('%20', '+');

function paramsOf(search: string): Params {
  return new Params(search);
}

/** The first non-empty value of a parameter (a repeated one: the first wins). */
function first(params: Params, name: string): string | undefined {
  const value = params.get(name);
  return value === null || value.trim() === '' ? undefined : value;
}

/**
 * Case-insensitively matches `value` against `candidates`: the exact-case match when there is one,
 * else the only case-insensitive match; undefined when none or more than one (ambiguous).
 */
function pickByName<T>(
  value: string,
  items: readonly T[],
  nameOf: (item: T) => string,
): T | undefined {
  const exact = items.filter((item) => nameOf(item) === value);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  const lower = value.toLowerCase();
  const loose = items.filter((item) => nameOf(item).toLowerCase() === lower);
  return loose.length === 1 ? loose[0] : undefined;
}

function resolveTeam(
  store: PrefillStore,
  pathKey: string | undefined,
  paramValue: string | undefined,
  dropped: string[],
): string | undefined {
  const ref = pathKey ?? paramValue;
  if (ref !== undefined) {
    const lower = ref.toLowerCase();
    const team = store.teams.find((t) => t.id === ref || t.key.toLowerCase() === lower);
    if (team !== undefined) return team.id;
    // An unknown key and a private team the user isn't in read the same (§3.9 item 4).
    dropped.push(`team ${quote(ref)}`);
  }
  return store.defaultTeamId !== undefined && store.teams.some((t) => t.id === store.defaultTeamId)
    ? store.defaultTeamId
    : undefined;
}

function resolveStatus(store: PrefillStore, teamId: string, ref: string): string | undefined {
  const inTeam = store.statuses.filter(
    (s) => s.teamId === teamId && issueStatusProblem(s.category) === undefined,
  );
  return inTeam.find((s) => s.id === ref)?.id ?? pickByName(ref, inTeam, (s) => s.name)?.id;
}

function resolveAssignee(store: PrefillStore, teamId: string, ref: string): string | undefined {
  const team = store.teams.find((t) => t.id === teamId);
  if (team === undefined) return undefined;
  // A private team's members only: anyone else reads as an unknown name (§3.9 item 3).
  const eligible = store.users.filter(
    (u) => u.active && (!team.private || (store.members[teamId]?.includes(u.id) ?? false)),
  );
  if (ref.toLowerCase() === 'me') return eligible.find((u) => u.id === store.me)?.id;
  return (
    eligible.find((u) => u.id === ref)?.id ??
    pickByName(ref, eligible, (u) => u.displayName)?.id ??
    pickByName(ref, eligible, (u) => u.name)?.id
  );
}

function resolveLabel(store: PrefillStore, teamId: string, ref: string): string | undefined {
  const usable = store.labels.filter((l) => !l.archived && !l.isGroup);
  // The team's labels first, then workspace labels (§3.9 table).
  const own = usable.filter((l) => l.teamId === teamId);
  const shared = usable.filter((l) => l.teamId === null);
  return (
    [...own, ...shared].find((l) => l.id === ref)?.id ??
    pickByName(ref, own, (l) => l.name)?.id ??
    pickByName(ref, shared, (l) => l.name)?.id
  );
}

/**
 * The composer's starting values from a link's query string (`?title=…&status=…`), resolved only
 * against `store`. `pathTeamKey` is the key of `/team/:key/new`: it wins over a `team` parameter,
 * which is ignored then. A value that doesn't resolve is dropped and named in `dropped`.
 */
export function parsePrefillParams(
  search: string,
  store: PrefillStore,
  pathTeamKey?: string,
): PrefillResult {
  const params = paramsOf(search);
  const dropped: string[] = [];
  const teamId = resolveTeam(store, pathTeamKey, first(params, 'team'), dropped);
  const team = store.teams.find((t) => t.id === teamId);

  const rawTitle = first(params, 'title');
  const title =
    rawTitle === undefined
      ? ''
      : [...normalizeTitle(stripControls(rawTitle))].slice(0, ISSUE_TITLE_MAX_LENGTH).join('');

  let description: string | null = null;
  const rawDescription = first(params, 'description');
  if (rawDescription !== undefined) {
    if (rawDescription.length > PREFILL_DESCRIPTION_MAX_LENGTH) dropped.push('description');
    else description = stripControls(rawDescription);
  }

  let statusId: string | null = null;
  const rawStatus = first(params, 'status');
  if (rawStatus !== undefined) {
    const id = teamId === undefined ? undefined : resolveStatus(store, teamId, rawStatus);
    if (id === undefined) dropped.push(`status ${quote(rawStatus)}`);
    else statusId = id;
  }

  let priority = 0;
  const rawPriority = first(params, 'priority');
  if (rawPriority !== undefined) {
    const value = PRIORITY_NAMES[rawPriority.trim().toLowerCase()];
    if (value === undefined || !Object.hasOwn(PRIORITY_NAMES, rawPriority.trim().toLowerCase())) {
      dropped.push(`priority ${quote(rawPriority)}`);
    } else {
      priority = value;
    }
  }

  let assigneeId: string | null = null;
  const rawAssignee = first(params, 'assignee');
  if (rawAssignee !== undefined) {
    const id = teamId === undefined ? undefined : resolveAssignee(store, teamId, rawAssignee);
    if (id === undefined) dropped.push(`assignee ${quote(rawAssignee)}`);
    else assigneeId = id;
  }

  let estimate: number | null = null;
  const rawEstimate = first(params, 'estimate');
  if (rawEstimate !== undefined) {
    const value = /^\d{1,6}$/.test(rawEstimate.trim()) ? Number(rawEstimate.trim()) : undefined;
    if (value === undefined || team === undefined || !isValidEstimate(team.estimate, value)) {
      dropped.push(`estimate ${quote(rawEstimate)}`);
    } else {
      estimate = value;
    }
  }

  const labelIds: string[] = [];
  const rawLabels = [first(params, 'labels'), first(params, 'label')]
    .filter((v): v is string => v !== undefined)
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v !== '');
  for (const ref of rawLabels) {
    const id = teamId === undefined ? undefined : resolveLabel(store, teamId, ref);
    if (id === undefined || (!labelIds.includes(id) && labelIds.length >= ISSUE_LABEL_LIMIT)) {
      dropped.push(`label ${quote(ref)}`);
    } else if (!labelIds.includes(id)) {
      labelIds.push(id);
    }
  }

  // Parameters that wait for later milestones are ignored and named (E24).
  for (const name of PREFILL_IGNORED_PARAMS) {
    if (params.has(name)) dropped.push(name);
  }

  return {
    teamId,
    title,
    description,
    statusId,
    priority,
    assigneeId,
    estimate,
    labelIds,
    dropped,
  };
}

/** An issue as `prefillUrl` reads it; the description is Markdown. */
export interface PrefillIssue {
  readonly teamId: string;
  readonly title: string;
  readonly description: string | null;
  readonly statusId: string | null;
  readonly priority: number;
  readonly assigneeId: string | null;
  readonly estimate: number | null;
  readonly labelIds: readonly string[];
}

export interface PrefillUrl {
  readonly url: string;
  /** The link was over `PREFILL_URL_MAX_LENGTH` with the description, so it was left out. */
  readonly descriptionOmitted: boolean;
}

/**
 * `<origin>/team/ENG/new?…` for an issue (§3.9 item 6). Each reference is written as a name when
 * that name resolves back to the same row, else as the id, so the link always reads back the same.
 * Over `PREFILL_URL_MAX_LENGTH` the description is left out. Undefined for an unknown team.
 */
export function prefillUrl(
  issue: PrefillIssue,
  store: PrefillStore,
  origin: string,
): PrefillUrl | undefined {
  const team = store.teams.find((t) => t.id === issue.teamId);
  if (team === undefined) return undefined;
  const build = (withDescription: boolean) => {
    const query: string[] = [];
    const set = (name: string, value: string) => query.push(`${name}=${encode(value)}`);
    if (issue.title !== '') set('title', issue.title);
    if (withDescription && issue.description !== null && issue.description.trim() !== '') {
      set('description', issue.description);
    }
    const status = store.statuses.find((s) => s.id === issue.statusId && s.teamId === team.id);
    if (status !== undefined) {
      set(
        'status',
        resolveStatus(store, team.id, status.name) === status.id ? status.name : status.id,
      );
    }
    const priority = PRIORITY_VALUE_NAMES[issue.priority];
    if (priority !== undefined && issue.priority !== 0) set('priority', priority);
    const user = store.users.find((u) => u.id === issue.assigneeId);
    if (user !== undefined) {
      const byName = [user.displayName, user.name].find(
        (n) =>
          n !== '' &&
          resolveAssignee(
            { ...store, users: store.users.map((u) => ({ ...u, active: true })) },
            team.id,
            n,
          ) === user.id,
      );
      set('assignee', byName ?? user.id);
    }
    if (issue.estimate !== null) set('estimate', String(issue.estimate));
    const labels = issue.labelIds.flatMap((id) => {
      const label = store.labels.find((l) => l.id === id);
      if (label === undefined) return [];
      return [
        !label.name.includes(',') && resolveLabel(store, team.id, label.name) === id
          ? label.name
          : id,
      ];
    });
    if (labels.length > 0) set('labels', labels.join(','));
    const text = query.join('&');
    return `${origin}/team/${team.key}/new${text === '' ? '' : `?${text}`}`;
  };
  const full = build(true);
  if (full.length <= PREFILL_URL_MAX_LENGTH) return { url: full, descriptionOmitted: false };
  return {
    url: build(false),
    descriptionOmitted: issue.description !== null && issue.description.trim() !== '',
  };
}
