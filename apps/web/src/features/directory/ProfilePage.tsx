// A member's profile, `/profiles/:username` and `/profiles/:username/created` (SPEC-023 §3.7 items
// 3 and 6; PLAN-023 S22). Both tabs read the replica with My issues' scopes, so one's own profile
// lists what My issues lists. Another member's server-backed list (item 4) is not built yet, so
// their tabs say that they show only the issues on this device.
import { Team, TeamMembership, User } from '@surface/domain/model';
import { Avatar, Badge, Button, EmptyState } from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { Inbox, UserX } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { IssueList } from '../issues/IssueList.js';
import listStyles from '../issues/IssueList.module.css';
import { ListSkeleton } from '../issues/ListParts.js';
import type { ListGroup, ListScope } from '../issues/list-model.js';
import { useIssueRows } from '../issues/useIssueRows.js';
import { teamTabPath } from '../views/team-tab-paths.js';
import styles from './directory.module.css';
import { directoryMembers, type DirectoryMember } from './model.js';
import { profilePath, type ProfileTab } from './profile-path.js';

export function ProfilePage({ username, tab }: { username: string; tab: ProfileTab }) {
  const app = useApp();
  const navigate = useNavigate();
  const people = useObserved(
    useCallback(() => {
      const store = app.readyStore;
      const viewer = app.session?.userId;
      if (store === null || viewer === undefined) return null;
      return directoryMembers(
        store.pool.all(User),
        store.pool.all(Team),
        store.pool.all(TeamMembership),
        viewer,
      );
    }, [app]),
  );
  if (people === null) return <ListSkeleton />;
  const wanted = username.toLowerCase();
  const member = [...people.active, ...people.deactivated].find(
    (candidate) => candidate.displayName.toLowerCase() === wanted,
  );
  if (member === undefined) {
    return (
      <div className={listStyles.empty}>
        <EmptyState
          icon={<UserX />}
          title={`No member is named @${username}.`}
          action={
            <Button
              onClick={() => {
                void navigate({ to: '/members' });
              }}
            >
              Go to members
            </Button>
          }
        />
      </div>
    );
  }
  return <Profile key={`${member.id}:${tab}`} member={member} tab={tab} />;
}

const count = (groups: readonly ListGroup[]) =>
  groups.reduce((sum, group) => sum + group.rows.length, 0);

function Profile({ member, tab }: { member: DirectoryMember; tab: ProfileTab }) {
  const app = useApp();
  const assignedScope = useMemo<ListScope>(
    () => ({ kind: 'assigned', userId: member.id }),
    [member.id],
  );
  const createdScope = useMemo<ListScope>(
    () => ({ kind: 'created', userId: member.id }),
    [member.id],
  );
  const assigned = useIssueRows(assignedScope);
  const created = useIssueRows(createdScope);
  const rows = tab === 'assigned' ? assigned : created;
  const own = app.session?.userId === member.id;
  const target = useMemo(() => ({ user: member.id }), [member.id]);
  return (
    <>
      <PageHeader
        crumbs={['Members', member.name]}
        title={member.name}
        actions={<FavoriteButton target={target} />}
      />
      <div className={styles.profile}>
        <Avatar
          name={member.name}
          size={32}
          {...(member.avatarUrl === undefined ? {} : { src: member.avatarUrl })}
        />
        <span className={styles.who}>
          <span>@{member.displayName}</span>
          <span>{member.email}</span>
        </span>
        {member.admin ? <Badge>Admin</Badge> : null}
        {member.active ? null : <Badge>Deactivated</Badge>}
        {member.teams.map((team) => (
          <Link key={team.id} to={teamTabPath(team.key, 'all')} className={styles.teamLink}>
            {team.key}
          </Link>
        ))}
      </div>
      <nav aria-label={`Issues of ${member.name}`} className={listStyles.tabs}>
        {(['assigned', 'created'] as const).map((value) => {
          const read = value === 'assigned' ? assigned : created;
          return (
            <Link
              key={value}
              to={profilePath(member.displayName, value)}
              activeOptions={{ exact: true }}
              className={listStyles.tab}
              aria-current={value === tab ? 'page' : undefined}
            >
              {value === 'assigned' ? 'Assigned' : 'Created'}
              {read.ready ? ` ${String(count(read.groups))}` : ''}
            </Link>
          );
        })}
      </nav>
      {own ? null : (
        <p role="status" className={listStyles.filterNotice}>
          Showing only issues on this device.
        </p>
      )}
      {!rows.ready ? (
        <ListSkeleton />
      ) : rows.groups.length === 0 ? (
        <div className={listStyles.empty}>
          <EmptyState
            icon={<Inbox />}
            title={tab === 'assigned' ? 'No assigned issues' : 'No created issues'}
          />
        </div>
      ) : (
        <div className={listStyles.area}>
          <IssueList
            ariaLabel={
              tab === 'assigned'
                ? `Issues assigned to ${member.name}`
                : `Issues ${member.name} created`
            }
            listKey={`profile:${member.id}:${tab}`}
            href={profilePath(member.displayName, tab)}
            groups={rows.groups}
          />
        </div>
      )}
    </>
  );
}
