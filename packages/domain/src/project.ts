/**
 * Project rules (SPEC-033 §4, §5; ADR-0038): field schemas, the two visibility kinds, the
 * transitions between team sets, and progress per milestone. Pure, shared by the client's
 * `optimistic` and the server's handlers, which apply them under the project row's lock.
 */
import { z } from 'zod';
import { teamGroup, WORKSPACE_GROUP } from './permissions.js';
import { progressTotals, type ProgressIssue, type ProgressTotals } from './progress.js';
import { uuidv5 } from './uuid.js';

export const PROJECT_STATUSES = [
  'backlog',
  'planned',
  'in_progress',
  'paused',
  'completed',
  'canceled',
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_NAME_MAX_LENGTH = 120;
export const PROJECT_SUMMARY_MAX_LENGTH = 255;
export const MILESTONE_NAME_MAX_LENGTH = 120;
export const MILESTONE_DESCRIPTION_MAX_LENGTH = 2000;
/** The overview's editor JSON, in UTF-8 bytes (SPEC-033 §4). */
export const PROJECT_OVERVIEW_MAX_BYTES = 200 * 1024;

/** Characters as the user sees them (code points), which is what Postgres' `char_length` counts. */
const length = (value: string): number => [...value].length;

const name = (what: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${what} name is required`)
    .refine((v) => length(v) <= max, `${what} name must be ${String(max)} characters or fewer`);

export const projectNameSchema = name('Project', PROJECT_NAME_MAX_LENGTH);
export const projectSummarySchema = z
  .string()
  .trim()
  .refine(
    (v) => length(v) <= PROJECT_SUMMARY_MAX_LENGTH,
    `Summary must be ${String(PROJECT_SUMMARY_MAX_LENGTH)} characters or fewer`,
  );
export const projectStatusSchema = z.enum(PROJECT_STATUSES);
export const projectPrioritySchema = z.int().min(0).max(4);
export const milestoneNameSchema = name('Milestone', MILESTONE_NAME_MAX_LENGTH);
export const milestoneDescriptionSchema = z
  .string()
  .refine(
    (v) => length(v) <= MILESTONE_DESCRIPTION_MAX_LENGTH,
    `Milestone description must be ${String(MILESTONE_DESCRIPTION_MAX_LENGTH)} characters or fewer`,
  );

/** Why these dates can't be a project's, or undefined if they can. Dates are `YYYY-MM-DD`. */
export function projectDatesProblem(
  startDate: string | null,
  targetDate: string | null,
): string | undefined {
  return startDate !== null && targetDate !== null && targetDate < startDate
    ? 'Target date must be on or after the start date'
    : undefined;
}

/** `completedAt` and `canceledAt` of a project entering `status`; a kept status keeps its instant. */
export function projectStatusTimestamps<T>(
  status: ProjectStatus,
  now: T,
  before: { readonly completedAt: T | null; readonly canceledAt: T | null },
): { readonly completedAt: T | null; readonly canceledAt: T | null } {
  return {
    completedAt: status === 'completed' ? (before.completedAt ?? now) : null,
    canceledAt: status === 'canceled' ? (before.canceledAt ?? now) : null,
  };
}

// --- Derived ids -------------------------------------------------------------------------------

const PROJECT_TEAM_NAMESPACE = '6b3b0d55-3f0f-4a57-9b86-0f4d8a7c2e11';
const PROJECT_MEMBER_NAMESPACE = 'a2f4c1de-7b0a-4d0e-8a39-5c7e2b9d4f22';

/** The id of the ProjectTeam row of a project and a team: two writers make one row (E-3). */
export function projectTeamId(projectId: string, teamId: string): string {
  return uuidv5(`${projectId.toLowerCase()}:${teamId.toLowerCase()}`, PROJECT_TEAM_NAMESPACE);
}

/** The id of the ProjectMember row of a project and a user (E-3). */
export function projectMemberId(projectId: string, userId: string): string {
  return uuidv5(`${projectId.toLowerCase()}:${userId.toLowerCase()}`, PROJECT_MEMBER_NAMESPACE);
}

// --- Visibility --------------------------------------------------------------------------------

export interface ProjectTeamFacts {
  readonly id: string;
  readonly private: boolean;
}

export type ProjectKind = 'public' | 'private';

/**
 * A project's kind from its teams (SPEC-033 §5.1): public with at least one public team, private
 * with exactly one team that is private. Undefined for any other set, which no project may have.
 */
export function projectKind(teams: readonly ProjectTeamFacts[]): ProjectKind | undefined {
  if (teams.some((team) => !team.private)) return 'public';
  return teams.length === 1 ? 'private' : undefined;
}

/** INV-16 and the two kinds: the lead team takes part, and is public in a public project. */
export function isValidProjectTeams(
  leadTeamId: string,
  teams: readonly ProjectTeamFacts[],
): boolean {
  const lead = teams.find((team) => team.id === leadTeamId);
  const kind = projectKind(teams);
  if (lead === undefined || kind === undefined) return false;
  return kind === 'private' ? lead.private : !lead.private;
}

/**
 * The sync groups of a Project row, and of its members, milestones and content (SPEC-033 §5.1).
 * They are the lead team's: a public project's lead team is public, and a private project's lead
 * team is its one team.
 */
export function projectSyncGroups(leadTeam: ProjectTeamFacts): readonly string[] {
  return leadTeam.private ? [teamGroup(leadTeam.id)] : [WORKSPACE_GROUP];
}

/**
 * The sync groups of a ProjectTeam row (SPEC-033 §5.1): its own team's. A private team's row in a
 * public project is in that team's group only, so non-members don't learn that it takes part.
 */
export function projectTeamSyncGroups(team: ProjectTeamFacts): readonly string[] {
  return team.private ? [teamGroup(team.id)] : [WORKSPACE_GROUP];
}

// --- Transitions (§5.2) ------------------------------------------------------------------------

export interface ProjectTeamsState {
  readonly leadTeamId: string;
  readonly teams: readonly ProjectTeamFacts[];
}

export type AddProjectTeamDecision =
  | { readonly ok: true; readonly change: 'none' }
  | {
      readonly ok: true;
      readonly change: 'add';
      readonly leadTeamId: string;
      /** The project turns public: every row with the project's groups must be logged again. */
      readonly becomesPublic: boolean;
    }
  | { readonly ok: false; readonly reason: 'privateProject' | 'confirmPublic' };

/**
 * What `project.addTeam` does with `team`. A public project takes any team. A private project
 * takes only a public team, with `confirmPublic`; that team becomes the lead team.
 */
export function addProjectTeam(
  state: ProjectTeamsState,
  team: ProjectTeamFacts,
  options: { readonly confirmPublic: boolean },
): AddProjectTeamDecision {
  if (state.teams.some((t) => t.id === team.id)) return { ok: true, change: 'none' };
  if (projectKind(state.teams) === 'public') {
    return { ok: true, change: 'add', leadTeamId: state.leadTeamId, becomesPublic: false };
  }
  if (team.private) return { ok: false, reason: 'privateProject' };
  if (!options.confirmPublic) return { ok: false, reason: 'confirmPublic' };
  return { ok: true, change: 'add', leadTeamId: team.id, becomesPublic: true };
}

export type IssueJoinDecision =
  | { readonly ok: true; readonly addTeam: boolean }
  | { readonly ok: false; readonly reason: 'privateProject' };

/**
 * Whether an issue of `team` may join the project, and whether its team must be added first
 * (INV-17). An issue never makes a private project public.
 */
export function issueJoinsProject(
  state: ProjectTeamsState,
  team: ProjectTeamFacts,
): IssueJoinDecision {
  if (state.teams.some((t) => t.id === team.id)) return { ok: true, addTeam: false };
  return projectKind(state.teams) === 'public'
    ? { ok: true, addTeam: true }
    : { ok: false, reason: 'privateProject' };
}

export type RemoveProjectTeamDecision =
  | { readonly ok: true; readonly change: 'none' }
  | { readonly ok: true; readonly change: 'remove'; readonly leadTeamId: string }
  | { readonly ok: false; readonly reason: 'hasIssues' | 'lastPublicTeam' | 'lastTeam' };

/**
 * What `project.removeTeam` does with `teamId`. `hasIssues` counts every issue of the team in
 * the project, visible to the actor or not. Removing the lead team hands the lead to the first
 * remaining public team in `state.teams` (pass them oldest first).
 */
export function removeProjectTeam(
  state: ProjectTeamsState,
  teamId: string,
  hasIssues: boolean,
): RemoveProjectTeamDecision {
  const team = state.teams.find((t) => t.id === teamId);
  if (team === undefined) return { ok: true, change: 'none' };
  if (hasIssues) return { ok: false, reason: 'hasIssues' };
  const rest = state.teams.filter((t) => t.id !== teamId);
  if (rest.length === 0) return { ok: false, reason: 'lastTeam' };
  const firstPublic = rest.find((t) => !t.private);
  if (firstPublic === undefined) return { ok: false, reason: 'lastPublicTeam' };
  const leadTeamId = state.leadTeamId === teamId ? firstPublic.id : state.leadTeamId;
  return { ok: true, change: 'remove', leadTeamId };
}

export const PROJECT_MESSAGES = {
  privateProject: (teamName: string): string => `This project is private to ${teamName}`,
  confirmPublic:
    "Adding a public team makes the project's name, overview, milestones, documents and links visible to everyone. Confirm to continue",
  lastPublicTeam: 'A public project keeps at least one public team. Add another public team first',
  lastTeam: 'A project needs at least one team. Add another team first',
  hasIssues: (visible: number): string =>
    visible > 0
      ? `This team has ${String(visible)} ${visible === 1 ? 'issue' : 'issues'} in the project. Move them out first`
      : "This team has issues you can't see in the project",
} as const;

// --- Progress (§5.3) ---------------------------------------------------------------------------

export interface ProjectProgressIssue extends ProgressIssue {
  readonly milestoneId: string | null;
}

export interface ProjectProgress {
  readonly overall: ProgressTotals;
  /** By milestone id. A milestone with no counted issue has no entry. */
  readonly milestones: ReadonlyMap<string, ProgressTotals>;
}

/** Totals overall and per milestone, over the issues the actor can see (AC-8). */
export function projectProgress(issues: readonly ProjectProgressIssue[]): ProjectProgress {
  const byMilestone = new Map<string, ProjectProgressIssue[]>();
  for (const issue of issues) {
    if (issue.milestoneId === null) continue;
    const list = byMilestone.get(issue.milestoneId);
    if (list === undefined) byMilestone.set(issue.milestoneId, [issue]);
    else list.push(issue);
  }
  const milestones = new Map<string, ProgressTotals>();
  for (const [id, list] of byMilestone) {
    const totals = progressTotals(list);
    if (totals.scope.count > 0) milestones.set(id, totals);
  }
  return { overall: progressTotals(issues), milestones };
}
