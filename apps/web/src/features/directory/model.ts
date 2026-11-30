// Read model for the members directory, `/members` (SPEC-023 §3.7 items 1 and 2), as plain
// functions over the replica's rows. It is built from the replica alone: a private team's rows
// reach only its members (permissions §2), and this model still drops a private team the viewer
// isn't in (and everyone's membership of it), so a stale or over-wide replica can't leak one
// (SPEC-023 §5.3 item 11, AC-17).
import type { ColorHue, UserRole } from '@surface/domain';
import { fileUrl } from '../files/url.js';

type Live = { readonly $archived?: boolean };

export type DirectoryUserRow = Live & {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: UserRole;
  readonly active: boolean;
  readonly avatarFileId?: string | null;
};
export type DirectoryTeamRow = Live & {
  readonly id: string;
  readonly key: string;
  readonly color: ColorHue;
  readonly private: boolean;
};
export type DirectoryMembershipRow = Live & { readonly teamId: string; readonly userId: string };

export type DirectoryTeam = { readonly id: string; readonly key: string; readonly color: ColorHue };

export type DirectoryMember = {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly email: string;
  readonly admin: boolean;
  readonly active: boolean;
  readonly avatarUrl: string | undefined;
  /** Only teams the viewer may see, sorted by key. */
  readonly teams: readonly DirectoryTeam[];
};

const live = <T extends Live>(rows: readonly T[]): T[] =>
  rows.filter((row) => row.$archived !== true);

const byName = (a: DirectoryMember, b: DirectoryMember) =>
  a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en');

/**
 * Everyone in the workspace, active people first group and deactivated ones second, each sorted by
 * name. A team chip appears only for a public team, or a private team `viewerId` is a member of.
 */
export function directoryMembers(
  users: readonly DirectoryUserRow[],
  teams: readonly DirectoryTeamRow[],
  memberships: readonly DirectoryMembershipRow[],
  viewerId: string,
): { readonly active: DirectoryMember[]; readonly deactivated: DirectoryMember[] } {
  const liveMemberships = live(memberships);
  const viewerTeams = new Set(
    liveMemberships.filter((m) => m.userId === viewerId).map((m) => m.teamId),
  );
  const visible = new Map(
    live(teams)
      .filter((team) => !team.private || viewerTeams.has(team.id))
      .map((team) => [team.id, { id: team.id, key: team.key, color: team.color }] as const),
  );
  const teamsOf = new Map<string, DirectoryTeam[]>();
  for (const membership of liveMemberships) {
    const team = visible.get(membership.teamId);
    if (team === undefined) continue;
    teamsOf.set(membership.userId, [...(teamsOf.get(membership.userId) ?? []), team]);
  }
  const members = live(users).map((user): DirectoryMember => ({
    id: user.id,
    name: user.name,
    displayName: user.displayName,
    email: user.email,
    admin: user.role === 'admin',
    active: user.active,
    avatarUrl: fileUrl(user.avatarFileId),
    teams: (teamsOf.get(user.id) ?? []).sort((a, b) => a.key.localeCompare(b.key, 'en')),
  }));
  return {
    active: members.filter((m) => m.active).sort(byName),
    deactivated: members.filter((m) => !m.active).sort(byName),
  };
}

/** The local filter (SPEC-023 §3.7 item 1): name, display name or email, ignoring case. */
export function filterMembers(
  members: readonly DirectoryMember[],
  query: string,
): DirectoryMember[] {
  const needle = query.trim().replace(/^@/, '').toLowerCase();
  if (needle === '') return [...members];
  return members.filter((member) =>
    [member.name, member.displayName, member.email].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
}

/** One row of the page's list: a member, or the "Deactivated" heading. */
export type DirectoryItem =
  | { readonly kind: 'member'; readonly id: string; readonly member: DirectoryMember }
  | {
      readonly kind: 'heading';
      readonly id: string;
      readonly label: string;
      readonly count: number;
    };

export function directoryItems(
  active: readonly DirectoryMember[],
  deactivated: readonly DirectoryMember[],
): DirectoryItem[] {
  const rows = (members: readonly DirectoryMember[]): DirectoryItem[] =>
    members.map((member) => ({ kind: 'member', id: member.id, member }));
  return [
    ...rows(active),
    ...(deactivated.length === 0
      ? []
      : [
          {
            kind: 'heading' as const,
            id: 'heading:deactivated',
            label: 'Deactivated',
            count: deactivated.length,
          },
          ...rows(deactivated),
        ]),
  ];
}

export const noMatchText = (query: string) => `No members match "${query.trim()}".`;
