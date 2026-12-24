/**
 * A small workspace for the scope check's tests (PLAN-021 S2): public teams ENG and OPS, private
 * teams DES and HR, and lookups built two ways (a scan over arrays, as the client reads the
 * replica; an index of maps, as the server preloads rows), so a test can show both agree.
 * Test support only: nothing exports it.
 */
import type { StatusCategory } from './status-category.js';
import type { ScopeTeam, ViewScopeLookups } from './view-scope.js';

export const uid = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const ENG: ScopeTeam = { id: uid(1), key: 'ENG', name: 'Engineering', private: false };
export const OPS: ScopeTeam = { id: uid(2), key: 'OPS', name: 'Operations', private: false };
export const DES: ScopeTeam = { id: uid(3), key: 'DES', name: 'Design', private: true };
export const HR: ScopeTeam = { id: uid(4), key: 'HR', name: 'People', private: true };
export const TEAMS = [ENG, OPS, DES, HR] as const;

export interface WorldStatus {
  readonly id: string;
  readonly teamId: string;
  readonly category: StatusCategory;
  readonly name: string;
}
export interface WorldLabel {
  readonly id: string;
  readonly teamId: string | null;
  readonly name: string;
}

export const STATUSES: readonly WorldStatus[] = [
  { id: uid(10), teamId: ENG.id, category: 'unstarted', name: 'Todo' },
  { id: uid(11), teamId: ENG.id, category: 'started', name: 'Review' },
  { id: uid(12), teamId: ENG.id, category: 'started', name: "Won't fix: later" },
  { id: uid(13), teamId: OPS.id, category: 'started', name: 'Doing' },
  { id: uid(14), teamId: DES.id, category: 'started', name: 'Review' },
  { id: uid(15), teamId: DES.id, category: 'started', name: 'Only DES' },
  { id: uid(16), teamId: HR.id, category: 'started', name: 'Only HR' },
  { id: uid(17), teamId: OPS.id, category: 'completed', name: 'Review' },
  { id: uid(18), teamId: DES.id, category: 'started', name: 'Pair' },
  { id: uid(19), teamId: HR.id, category: 'started', name: 'Pair' },
];

export const LABELS: readonly WorldLabel[] = [
  { id: uid(20), teamId: null, name: 'Bug' },
  { id: uid(21), teamId: ENG.id, name: 'Shared' },
  { id: uid(22), teamId: DES.id, name: 'Shared' },
  { id: uid(23), teamId: DES.id, name: 'Bug: p1' },
  { id: uid(24), teamId: HR.id, name: 'Only HR' },
  { id: uid(25), teamId: null, name: 'Ticket: p2' },
  { id: uid(26), teamId: HR.id, name: 'Pair' },
  { id: uid(27), teamId: DES.id, name: 'Pair' },
];

/** A project sits with its lead team; a cycle with its team. */
export interface WorldPlanning {
  readonly id: string;
  readonly teamId: string;
}

export const PROJECTS: readonly WorldPlanning[] = [
  { id: uid(40), teamId: ENG.id },
  { id: uid(41), teamId: DES.id },
  { id: uid(42), teamId: HR.id },
];

export const CYCLES: readonly WorldPlanning[] = [
  { id: uid(50), teamId: ENG.id },
  { id: uid(51), teamId: OPS.id },
  { id: uid(52), teamId: DES.id },
];

/** A milestone sits with its project's lead team. */
export const MILESTONES: readonly WorldPlanning[] = [
  { id: uid(60), teamId: ENG.id },
  { id: uid(61), teamId: DES.id },
  { id: uid(62), teamId: HR.id },
];

/** An issue sits with its team. */
export const ISSUES: readonly WorldPlanning[] = [
  { id: uid(70), teamId: ENG.id },
  { id: uid(71), teamId: DES.id },
  { id: uid(72), teamId: HR.id },
];

/** Users can always be named; deactivated ones too. */
export const USERS: readonly string[] = [uid(30), uid(31)];

/** The ids the tests use for rows nobody holds. */
export const UNKNOWN = {
  team: uid(90),
  status: uid(91),
  label: uid(92),
  user: uid(93),
  project: uid(94),
  cycle: uid(95),
  milestone: uid(96),
  issue: uid(97),
} as const;

/** What an actor who is a member of `memberOf` sees: public teams, plus those private teams. */
export function visibleTeams(memberOf: readonly string[]): readonly ScopeTeam[] {
  return TEAMS.filter((team) => !team.private || memberOf.includes(team.id));
}

/** The client's way: scan arrays. */
export function scanLookups(memberOf: readonly string[]): ViewScopeLookups {
  const teams = visibleTeams(memberOf);
  const teamOf = (id: string) => teams.find((team) => team.id === id);
  return {
    team: (id) => teamOf(id),
    status: (id) => {
      const status = STATUSES.find((s) => s.id === id && teamOf(s.teamId) !== undefined);
      return status === undefined ? undefined : { teamId: status.teamId };
    },
    label: (id) => {
      const label = LABELS.find(
        (l) => l.id === id && (l.teamId === null || teamOf(l.teamId) !== undefined),
      );
      return label === undefined ? undefined : { teamId: label.teamId };
    },
    user: (id) => USERS.includes(id),
    project: (id) => PROJECTS.find((p) => p.id === id && teamOf(p.teamId) !== undefined),
    cycle: (id) => CYCLES.find((c) => c.id === id && teamOf(c.teamId) !== undefined),
    milestone: (id) => MILESTONES.find((m) => m.id === id && teamOf(m.teamId) !== undefined),
    issue: (id) => ISSUES.find((i) => i.id === id && teamOf(i.teamId) !== undefined),
    statusNameTeams: (category, name) =>
      STATUSES.filter(
        (s) => s.category === category && s.name === name && teamOf(s.teamId) !== undefined,
      ).map((s) => s.teamId),
    labelNameTeams: (name) =>
      LABELS.filter(
        (l) => l.name === name && (l.teamId === null || teamOf(l.teamId) !== undefined),
      ).map((l) => l.teamId),
  };
}

/** The server's way: rows loaded once into maps (what a SQL-backed lookup would return). */
export function indexedLookups(memberOf: readonly string[]): ViewScopeLookups {
  const teams = new Map(visibleTeams(memberOf).map((team) => [team.id, team]));
  const statuses = new Map<string, { teamId: string }>();
  const statusNames = new Map<string, string[]>();
  for (const s of STATUSES) {
    if (!teams.has(s.teamId)) continue;
    statuses.set(s.id, { teamId: s.teamId });
    const key = JSON.stringify([s.category, s.name]);
    statusNames.set(key, [...(statusNames.get(key) ?? []), s.teamId]);
  }
  const labels = new Map<string, { teamId: string | null }>();
  const labelNames = new Map<string, (string | null)[]>();
  for (const l of LABELS) {
    if (l.teamId !== null && !teams.has(l.teamId)) continue;
    labels.set(l.id, { teamId: l.teamId });
    labelNames.set(l.name, [...(labelNames.get(l.name) ?? []), l.teamId]);
  }
  const users = new Set(USERS);
  const projects = new Map(PROJECTS.filter((p) => teams.has(p.teamId)).map((p) => [p.id, p]));
  const cycles = new Map(CYCLES.filter((c) => teams.has(c.teamId)).map((c) => [c.id, c]));
  const milestones = new Map(MILESTONES.filter((m) => teams.has(m.teamId)).map((m) => [m.id, m]));
  const issues = new Map(ISSUES.filter((i) => teams.has(i.teamId)).map((i) => [i.id, i]));
  return {
    team: (id) => teams.get(id),
    status: (id) => statuses.get(id),
    label: (id) => labels.get(id),
    user: (id) => users.has(id),
    project: (id) => projects.get(id),
    cycle: (id) => cycles.get(id),
    milestone: (id) => milestones.get(id),
    issue: (id) => issues.get(id),
    statusNameTeams: (category, name) => statusNames.get(JSON.stringify([category, name])) ?? [],
    labelNameTeams: (name) => labelNames.get(name) ?? [],
  };
}
