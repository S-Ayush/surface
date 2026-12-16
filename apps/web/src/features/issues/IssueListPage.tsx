// The team issue list, `/team/:key/issues` (SPEC-012 §3.3). Member teams render from the replica
// at once, offline too; a public team the user hasn't joined shows the states of §7.2 from the
// load seam (`team-load.ts`).
import { Button, EmptyState, Kbd, toast } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { CircleDot, CircleAlert, CloudOff, ListFilter } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { lostTeamMessage, observeTeam, type TeamView } from '../../app/workspace.js';
import { useCommandContext } from '../../command-menu/context.js';
import { GLOBAL_TARGET } from '../../command-menu/model.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { useFilterControls } from '../filters/FilterBarHost.js';
import { useFilterBar } from '../filters/filter-state.js';
import { useFilterLookups } from '../filters/use-filter-lookups.js';
import {
  TOO_LONG_MESSAGE,
  useFilterUrl,
  useLinkFilter,
  useRelativeClock,
} from '../filters/use-filter-url.js';
import { useNarrow } from '../filters/use-narrow.js';
import { ArchivedCountFooter } from '../archive/ArchivedCountFooter.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { IssueList } from './IssueList.js';
import styles from './IssueList.module.css';
import { CreateIssueButton, ListSkeleton } from './ListParts.js';
import { teamListKey } from './focus-model.js';
import type { ListScope } from './list-model.js';
import { useTeamLoadState } from './team-load.js';
import { useIssueRows } from './useIssueRows.js';

interface TeamRef {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export function IssueListPage({ teamKey }: { teamKey: string }) {
  const app = useApp();
  const navigate = useNavigate();
  const team = useObserved(
    useCallback((): TeamRef | null => {
      const row = app.team(teamKey);
      return row === undefined ? null : { id: row.id, key: row.key, name: row.name };
    }, [app, teamKey]),
  );
  // As the team home page: a team that disappears while open sends the user home (SPEC-005 E5).
  const [view, setView] = useState<TeamView | null>(null);
  const observed = observeTeam(view, teamKey, team !== null);
  if (view?.key !== observed.view.key || view.seen !== observed.view.seen) setView(observed.view);
  const state = observed.state;
  useCommandContext(
    team === null ? GLOBAL_TARGET : { kind: 'team', ids: [team.id], label: team.key },
  );
  useEffect(() => {
    if (state !== 'lost') return;
    toast({ tone: 'danger', message: lostTeamMessage(teamKey) });
    void navigate({ to: '/', replace: true });
  }, [state, teamKey, navigate]);

  if (state === 'not-found') return <NotFoundPage />;
  if (team === null) return undefined;
  // PLAN-021 S13: keyed by the team's id, so another team starts with an empty bar and a fresh
  // clock and the old team's filter never touches the new list, not even for one frame; nothing is
  // set during render. `/team/eng` and `/team/ENG` are one team (one id): the bar is kept, as M1
  // kept the list's state. A team that is lost is handled above, with its `view` state intact.
  return <TeamIssueList key={team.id} team={team} />;
}

function TeamIssueList({ team }: { team: TeamRef }) {
  const app = useApp();
  const scope = useMemo<ListScope>(() => ({ kind: 'team', teamId: team.id }), [team.id]);
  // The filter bar. With no chip the passes are `undefined` and the list is the M1 list.
  const lookups = useFilterLookups();
  const teamIds = useMemo(() => [team.id], [team.id]);
  const linked = useLinkFilter();
  const filterBar = useFilterBar({
    me: app.session?.userId ?? null,
    initial: linked,
    lookups,
    teamIds,
  });
  const tooLongToShare = useFilterUrl(filterBar.chips, undefined);
  useRelativeClock(filterBar.chips.length > 0, filterBar.refresh);
  const rows = useIssueRows(scope, 'active', filterBar.passes);
  const load = useTeamLoadState(team.id);
  const count = rows.ready ? rows.groups.reduce((sum, group) => sum + group.rows.length, 0) : 0;
  const filter = useFilterControls({
    bar: filterBar,
    lookups,
    teamIds,
    count,
    narrow: useNarrow(),
  });

  if (!rows.ready) return undefined;
  const header = (
    <PageHeader
      crumbs={[team.name, 'Issues']}
      title={`${team.name} issues`}
      actions={
        <>
          {filter.button}
          <span className={styles.count}>
            {count === 1 ? '1 issue' : `${count.toLocaleString('en')} issues`}
          </span>
        </>
      }
    />
  );

  // No bar while the team loads or is offline: there is nothing to filter yet, and no chip can
  // exist (the page starts with none).
  if (load === 'loading') {
    return (
      <>
        {header}
        <ListSkeleton />
      </>
    );
  }
  if (load === 'offline') {
    return (
      <>
        {header}
        <div className={styles.empty}>
          <EmptyState icon={<CloudOff />} title="Available when online" />
        </div>
      </>
    );
  }
  if (rows.groups.length === 0 && filter.bar === null && rows.filterError !== true) {
    return (
      <>
        {header}
        <div className={styles.empty}>
          <EmptyState
            icon={<CircleDot />}
            title={`No issues in ${team.key} yet`}
            description={
              <>
                Create one with <Kbd keys="C" />
              </>
            }
            action={<CreateIssueButton />}
          />
        </div>
        <ArchivedCountFooter team={team} />
      </>
    );
  }
  // One tree for the list, "No issues match" and the unreadable filter: the bar is the first child
  // of one wrapper and never moves, so its open menu, its focus and its element survive a switch
  // between them, a live update included. Only what is below it changes.
  let content: ReactNode;
  if (rows.filterError === true) {
    // A filter `resolveFilter` refuses is never evaluated and never shows every issue (§3.2 item 9).
    content = (
      <div className={styles.empty}>
        <EmptyState
          icon={<CircleAlert />}
          title="This filter can't be read"
          description="Remove the filter marked in the bar."
        />
      </div>
    );
  } else if (rows.groups.length === 0) {
    content = (
      <div className={styles.empty}>
        <EmptyState
          icon={<ListFilter />}
          title="No issues match these filters."
          action={<Button onClick={filterBar.removeAll}>Remove all filters</Button>}
        />
      </div>
    );
  } else {
    content = (
      <IssueList
        key={team.key}
        ariaLabel={`Issues in ${team.key}`}
        listKey={teamListKey(team.key)}
        href={`/team/${team.key}/issues`}
        groups={rows.groups}
      />
    );
  }
  return (
    <>
      {header}
      <div className={styles.area}>
        {filter.bar}
        {tooLongToShare ? (
          <p role="status" className={styles.filterNotice}>
            {TOO_LONG_MESSAGE}
          </p>
        ) : null}
        {content}
        {/* SPEC-015 §3.3: the way to the team's archive page (PLAN-015 S4). The empty page of M1
            shows it too, so "No issues match" does (SPEC-021 is silent). */}
        {rows.filterError === true ? null : <ArchivedCountFooter team={team} />}
      </div>
    </>
  );
}
