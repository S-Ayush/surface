// The Views pages, `/views` and `/team/:key/views` (SPEC-021 §3.5; PLAN-021 S18), from the
// replica: it holds exactly the views this user can see.
import { CustomView, Team, TeamMembership, User } from '@surface/domain/model';
import { Button, EmptyState } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { Layers, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { fileUrl } from '../files/url.js';
import styles from '../issues/IssueList.module.css';
import { viewPath } from './team-tab-paths.js';
import { ViewListItem, type ViewItemRow } from './ViewListItem.js';
import { viewListRows, viewSections } from './views-list.js';
import own from './ViewsPage.module.css';

type Read =
  | { readonly state: 'loading' }
  | { readonly state: 'missing' }
  | {
      readonly state: 'ready';
      readonly title: string;
      readonly rows: readonly ViewItemRow[];
      readonly teams: readonly (readonly [string, { name: string; mine: boolean }])[];
      readonly teamId: string | null;
    };

export function ViewsPage({ teamKey }: { teamKey?: string }) {
  const app = useApp();
  const navigate = useNavigate();
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return JSON.stringify({ state: 'loading' } satisfies Read);
      let teamId: string | null = null;
      let title = 'Views';
      if (teamKey !== undefined) {
        const team = app.team(teamKey);
        if (team === undefined) return JSON.stringify({ state: 'missing' } satisfies Read);
        teamId = team.id;
        title = `${team.name} views`;
      }
      const rows = store.pool.all(CustomView).map((view): ViewItemRow => {
        const team = view.teamId === null ? undefined : store.pool.get(Team, view.teamId);
        const owner = store.pool.get(User, view.ownerId);
        const project = view.model === 'project';
        return {
          id: view.id,
          name: view.name,
          icon: view.icon,
          color: view.color,
          scope: view.scope,
          teamId: view.teamId,
          teamKey: team?.key ?? null,
          project,
          // A project view opens the projects page (SPEC-034 §7).
          href: project ? `/projects/view/${view.id}` : viewPath(view.id),
          where: view.scope === 'personal' ? 'Personal' : (team?.name ?? 'Workspace'),
          ownerId: view.ownerId,
          ownerName: owner?.name ?? 'Unknown user',
          ownerAvatar: fileUrl(owner?.avatarFileId ?? null) ?? null,
        };
      });
      const me = app.session?.userId;
      const mine = new Set(
        store.pool
          .all(TeamMembership)
          .filter((membership) => membership.userId === me)
          .map((membership) => membership.teamId),
      );
      const teams = store.pool
        .all(Team)
        .map((team) => [team.id, { name: team.name, mine: mine.has(team.id) }] as const);
      return JSON.stringify({ state: 'ready', title, rows, teams, teamId } satisfies Read);
    }, [app, teamKey]),
  );
  const read = useMemo(() => JSON.parse(stored) as Read, [stored]);
  const list = useRef<HTMLDivElement>(null);

  const rowLinks = () => [
    ...(list.current?.querySelectorAll<HTMLElement>('[data-view-row]') ?? []),
  ];
  const move = (delta: 1 | -1) => {
    const links = rowLinks();
    const at = links.indexOf(document.activeElement as HTMLElement);
    links[at < 0 ? 0 : Math.min(links.length - 1, Math.max(0, at + delta))]?.focus();
  };
  useCommand('list:next', () => {
    move(1);
  });
  useCommand('list:previous', () => {
    move(-1);
  });
  // J and K work as soon as the page is there: the first row takes a focus nothing else holds.
  const hasRows = read.state === 'ready' && read.rows.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    const holder = document.activeElement;
    if (holder === null || holder === document.body) {
      list.current?.querySelector<HTMLElement>('[data-view-row]')?.focus({ preventScroll: true });
    }
  }, [hasRows]);

  if (read.state === 'loading') return null;
  if (read.state === 'missing') return <NotFoundPage />;

  const sections =
    read.teamId === null
      ? viewSections(read.rows, new Map(read.teams))
      : [{ key: 'team', title: read.title, rows: viewListRows(read.rows, read.teamId) }].filter(
          (section) => section.rows.length > 0,
        );
  const create = () => {
    void navigate({ href: teamKey === undefined ? '/views/new' : `/views/new?team=${teamKey}` });
  };
  return (
    <>
      <PageHeader
        crumbs={[read.title]}
        title={read.title}
        actions={
          <Button variant="ghost" size="sm" icon={<Plus />} onClick={create}>
            New view
          </Button>
        }
      />
      {sections.length === 0 ? (
        <div className={styles.empty}>
          <EmptyState
            icon={<Layers />}
            title="No views yet"
            description="Create one to save a filtered list."
            action={
              <Button variant="primary" onClick={create}>
                New view
              </Button>
            }
          />
        </div>
      ) : (
        <div ref={list} className={own.page} data-shortcut-scope="list">
          {sections.map((section) => (
            <section key={section.key} aria-label={section.title}>
              {read.teamId === null && <h2 className={own.heading}>{section.title}</h2>}
              <ul className={own.list}>
                {section.rows.map((view) => (
                  <ViewListItem key={view.id} view={view} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
