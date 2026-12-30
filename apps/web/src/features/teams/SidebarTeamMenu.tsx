// The ⋯ menu of a team in the sidebar (SPEC-021 §3.7): favorite, copy link and settings. Join and
// Leave stay in the team page's menu, which has their dialog.
import { Team } from '@surface/domain/model';
import { IconButton, Menu, toast } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { MoreHorizontal } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useFavorite } from '../favorites/FavoriteButton.js';
import { copyText } from '../members/reset-link.js';
import styles from './SidebarTeamMenu.module.css';

export function SidebarTeamMenu({ teamId }: { teamId: string }) {
  const app = useApp();
  const navigate = useNavigate();
  const favorite = useFavorite({ team: teamId });
  const stored = useObserved(
    useCallback((): string => {
      const team = app.readyStore?.pool.get(Team, teamId);
      return JSON.stringify(team === undefined ? null : [team.key, team.name]);
    }, [app, teamId]),
  );
  const team = useMemo(() => JSON.parse(stored) as [string, string] | null, [stored]);
  if (team === null) return null;
  const [key, name] = team;
  const copy = () => {
    const url = new URL(`/team/${key}`, window.location.origin).href;
    void copyText(url, navigator.clipboard).then((ok) => {
      toast(
        ok
          ? { message: 'Team link copied.' }
          : { tone: 'danger', message: 'The link could not be copied. Try again.' },
      );
    });
  };
  return (
    <span className={styles.menu}>
      <Menu
        align="start"
        trigger={
          <IconButton size="sm" icon={<MoreHorizontal />} aria-label={`${name} team menu`} />
        }
        items={[
          {
            type: 'item',
            label: favorite.id === null ? 'Add team to favorites' : 'Remove team favorite',
            onSelect: favorite.toggle,
          },
          { type: 'item', label: 'Copy link', onSelect: copy },
          {
            type: 'item',
            label: 'Team settings',
            onSelect: () => void navigate({ to: '/settings/teams/$key/general', params: { key } }),
          },
        ]}
      />
    </span>
  );
}
