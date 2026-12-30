// What a new set of teams sends (SPEC-033 §5.2). A public team added to a private project makes it
// public, so it waits for the user's confirmation and goes with `confirmPublic`.
import { projectAddTeam, projectRemoveTeam, type InputOf } from '@surface/operations';

export interface TeamChoice {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
}

export type TeamChange =
  | { readonly op: typeof projectAddTeam; readonly input: InputOf<typeof projectAddTeam> }
  | { readonly op: typeof projectRemoveTeam; readonly input: InputOf<typeof projectRemoveTeam> };

export function teamChanges(
  project: {
    readonly id: string;
    readonly teamIds: readonly string[];
    readonly isPrivate: boolean;
    readonly teams: readonly TeamChoice[];
  },
  ids: readonly string[],
): { readonly now: readonly TeamChange[]; readonly confirm: readonly TeamChoice[] } {
  const added = project.teams.filter((t) => ids.includes(t.id) && !project.teamIds.includes(t.id));
  const confirm = project.isPrivate ? added.filter((t) => !t.isPrivate) : [];
  return {
    confirm,
    now: [
      ...added
        .filter((t) => !confirm.includes(t))
        .map((t) => ({ op: projectAddTeam, input: { project: project.id, team: t.id } })),
      ...project.teamIds
        .filter((id) => !ids.includes(id))
        .map((team) => ({ op: projectRemoveTeam, input: { project: project.id, team } })),
    ],
  };
}

/** The confirmed additions. */
export const makePublicChanges = (
  projectId: string,
  teams: readonly TeamChoice[],
): readonly TeamChange[] =>
  teams.map((team) => ({
    op: projectAddTeam,
    input: { project: projectId, team: team.id, confirmPublic: true },
  }));
