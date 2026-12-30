// What the project page's parts share.
import type { ProjectStatus } from '@surface/domain';
import type { InputOf, projectUpdate } from '@surface/operations';

export interface MilestoneFacts {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly targetDate: string | null;
  /** Issues in scope that this replica sees, and the completed share of them by points. */
  readonly issueCount: number;
  readonly percent: number;
}

export interface ProjectFacts {
  readonly id: string;
  readonly name: string;
  readonly icon: string | null;
  readonly color: string;
  readonly summary: string;
  readonly status: ProjectStatus;
  readonly priority: number;
  readonly leadId: string | null;
  readonly startDate: string | null;
  readonly targetDate: string | null;
  readonly teamIds: readonly string[];
  readonly memberIds: readonly string[];
  readonly isPrivate: boolean;
  readonly users: readonly { id: string; name: string }[];
  readonly teams: readonly { id: string; name: string; isPrivate: boolean }[];
  readonly milestones: readonly MilestoneFacts[];
  /** Changes when an issue's progress facts do. */
  readonly version: string;
}

export interface ProjectActions {
  readonly update: (change: Omit<InputOf<typeof projectUpdate>, 'project'>) => void;
  readonly setMembers: (ids: readonly string[]) => void;
  readonly setTeams: (ids: readonly string[]) => void;
}
