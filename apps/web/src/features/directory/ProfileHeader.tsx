// The header of a member's profile (SPEC-023 §3.7 item 3; PLAN-023 S22): avatar, name, handle and
// email, role and account state, and their teams. Right-click offers the directory row's menu
// without Open profile (SPEC-022 §3.11).
import { Avatar, Badge } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { useRowTarget } from '../context-menu/row-commands.js';
import { useFavorite } from '../favorites/FavoriteButton.js';
import { teamTabPath } from '../views/team-tab-paths.js';
import type { DirectoryMember } from './model.js';
import styles from './ProfileHeader.module.css';

export function ProfileHeader({ member }: { member: DirectoryMember }) {
  const favorite = useFavorite({ user: member.id });
  const contextMenu = useRowTarget(
    'member',
    member.name,
    [
      {
        id: 'member:favorite',
        title: favorite.id === null ? 'Add to favorites' : 'Remove favorite',
        run: favorite.toggle,
      },
    ],
    member.id,
  );
  return (
    <header className={styles.header} tabIndex={0} aria-label={member.name} {...contextMenu}>
      <Avatar
        name={member.name}
        size={32}
        {...(member.avatarUrl === undefined ? {} : { src: member.avatarUrl })}
      />
      <div className={styles.who}>
        <div className={styles.line}>
          <span className={styles.name}>{member.name}</span>
          {member.admin ? <Badge>Admin</Badge> : null}
          {member.active ? null : <Badge>Deactivated</Badge>}
        </div>
        <span className={styles.meta}>
          @{member.displayName} · {member.email}
        </span>
      </div>
      {member.teams.length > 0 && (
        <ul className={styles.teams} aria-label={`Teams of ${member.name}`}>
          {member.teams.map((team) => (
            <li key={team.id}>
              <Link to={teamTabPath(team.key, 'all')} className={styles.team}>
                {team.key}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </header>
  );
}
