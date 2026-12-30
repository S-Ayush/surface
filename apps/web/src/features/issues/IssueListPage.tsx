// A team's Issues page and its three built-in tabs, `/team/:key/all`, `/active` and `/backlog`
// (SPEC-012 §3.3; SPEC-021 §3.1). Member teams render from the replica
// at once, offline too; a public team the user hasn't joined shows the states of §7.2 from the
// load seam (`team-load.ts`).
import { builtInFilter, filterFromChips, type BuiltInTab } from '@surface/domain';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { CreateViewDialog } from '../views/CreateViewDialog.js';
import type { SavedViewRef } from '../views/saved-view.js';
import { ViewActions } from '../views/ViewActions.js';
import { Button, EmptyState, Kbd, toast } from '@surface/ui';
import type { FilterPasses } from '../filters/filter-eval.js';
import { TeamDisplayToolbar } from '../views/TeamDisplayToolbar.js';
import { BoardView } from '../views/BoardView.js';
import { TeamTabs } from '../views/TeamTabs.js';
import { teamTabPath } from '../views/team-tab-paths.js';
import { useStoredViewState } from '../views/use-tab-view-state.js';
import { useGroupCount } from '../views/use-group-count.js';
import { useViewState, viewStateSenderFor } from '../views/view-state-sender.js';
import { isDefaultViewState } from './view-groups.js';
import { useSyncStore } from '@surface/sync-react';
import { useNavigate } from '@tanstack/react-router';
import { CircleDot, CircleAlert, CloudOff, ListFilter } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { lostTeamMessage, observeTeam, type TeamView } from '../../app/workspace.js';
import { useCommandContext } from '../../command-menu/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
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
import {
  CreateIssueButton,
  HiddenSubIssues,
  ListSkeleton,
  NewIssueButton,
  useListReturns,
} from './ListParts.js';
import { teamListKey } from './focus-model.js';
import { issueCount, type ListScope } from './list-model.js';
import { useTeamLoadState } from './team-load.js';
import { useIssueRows } from './useIssueRows.js';

interface TeamRef {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

/** A team's saved view, shown on the team page in place of a built-in tab. */
const EMPTY_TAB: Readonly<Record<Exclude<BuiltInTab, 'all'>, (key: string) => string>> = {
  active: (key) => `No active issues in ${key}.`,
  backlog: (key) => `Nothing in the ${key} backlog.`,
};

export function IssueListPage({
  teamKey,
  tab = 'all',
  view: savedView,
}: {
  teamKey: string;
  tab?: BuiltInTab;
  view?: SavedViewRef;
}) {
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
  return (
    <TeamIssueList
      key={`${team.id}:${savedView?.id ?? tab}`}
      team={team}
      tab={tab}
      savedView={savedView ?? null}
    />
  );
}

function TeamIssueList({
  team,
  tab,
  savedView,
}: {
  team: TeamRef;
  tab: BuiltInTab;
  savedView: SavedViewRef | null;
}) {
  // `duplicate` saves the view as stored; `save` saves what the filter bar shows (SPEC-021 §3.4).
  const [saving, setSaving] = useState<'save' | 'duplicate' | null>(null);
  const viewId = savedView?.id ?? null;
  const target = useMemo(
    () => (viewId === null ? { team: team.id, tab } : { view: viewId }),
    [viewId, team.id, tab],
  );
  const address = viewId === null ? teamTabPath(team.key, tab) : `/view/${viewId}`;
  const app = useApp();
  const sender = viewStateSenderFor(useSyncStore());
  const scope = useMemo<ListScope>(() => ({ kind: 'team', teamId: team.id }), [team.id]);
  // The filter bar. With no chip the passes are `undefined` and the list is the M1 list.
  const lookups = useFilterLookups();
  const teamIds = useMemo(() => [team.id], [team.id]);
  const linked = useLinkFilter();
  const filterBar = useFilterBar({
    me: app.session?.userId ?? null,
    // A saved view opens with its own chips; a link's filter replaces them (SPEC-021 §3.3).
    initial: linked ?? savedView?.filters,
    saved: savedView?.filters,
    lookups,
    teamIds,
  });
  useCommand(
    'view:save-as',
    () => {
      setSaving('save');
    },
    { when: () => filterBar.chips.length > 0 && filterBar.unreadable.size === 0 },
  );
  const tooLongToShare = useFilterUrl(filterBar.chips, savedView?.filters);
  useRelativeClock(filterBar.chips.length > 0, filterBar.refresh);
  // The tab's own filter runs first and is not a chip; the bar's passes follow (SPEC-021 §3.2).
  const barPasses = filterBar.passes;
  const me = app.session?.userId ?? null;
  const passes = useMemo<FilterPasses | undefined>(() => {
    const builtIn = viewId === null ? builtInFilter(tab) : undefined;
    if (builtIn === undefined) return barPasses;
    if (barPasses === undefined) {
      return { kind: 'ok', parts: [builtIn], ctx: { now: 0, timeZone: 'UTC', me } };
    }
    if (barPasses.kind === 'error') return barPasses;
    return { ...barPasses, parts: [builtIn, ...barPasses.parts] };
  }, [tab, viewId, barPasses, me]);
  const resolved = useStoredViewState(target);
  const viewState = useViewState(target, resolved.state);
  const groupCount = useGroupCount(team.id, target, viewState);
  const rows = useIssueRows(scope, 'active', passes, viewState);
  const load = useTeamLoadState(team.id);
  const narrow = useNarrow();
  const count = rows.ready ? issueCount(rows.groups) : 0;
  const filter = useFilterControls({
    bar: filterBar,
    lookups,
    teamIds,
    count,
    narrow,
  });

  const returning = useListReturns(
    team.id,
    rows.ready && rows.groups.length === 0 && (filterBar.chips.length > 0 || !!rows.filterError),
  );

  if (!rows.ready) return undefined;
  const header = (
    <>
      <PageHeader
        crumbs={[team.name, 'Issues']}
        title={`${team.name} issues`}
        star={
          <FavoriteButton
            target={viewId === null ? { teamView: { team: team.id, tab } } : { view: viewId }}
          />
        }
        actions={
          <>
            <span className={styles.count}>
              {count === 1 ? '1 issue' : `${count.toLocaleString('en')} issues`}
            </span>
            <NewIssueButton />
          </>
        }
      />
      <TeamTabs
        teamId={team.id}
        teamKey={team.key}
        tab={tab}
        viewId={viewId}
        actions={
          <>
            {savedView !== null ? (
              <ViewActions
                view={savedView}
                teamKey={team.key}
                chips={filterBar.chips}
                setChips={filterBar.setChips}
                unreadable={filterBar.unreadable.size > 0}
                onSaveAsNew={() => {
                  setSaving('save');
                }}
                onDuplicate={() => {
                  setSaving('duplicate');
                }}
              />
            ) : filterBar.chips.length > 0 && filterBar.unreadable.size === 0 ? (
              <Button
                variant="ghost"

                size="sm"

                onClick={() => {
                  setSaving('save');
                }}
              >
                Save view
              </Button>
            ) : null}
            {filter.button}
            <TeamDisplayToolbar
              target={target}
              teamId={team.id}
              tab={tab}
              state={viewState}
              personal={resolved.personal}
              narrow={narrow}
            />
          </>
        }
      />
      <CreateViewDialog
        key={saving ?? 'closed'}
        open={saving !== null}
        sourceViewId={saving === 'duplicate' ? savedView?.id : undefined}
        {...(saving === 'duplicate' && savedView !== null
          ? { initialName: `${savedView.name} copy` }
          : {})}

        onOpenChange={(open) => {
          if (!open) setSaving(null);
        }}

        teamId={team.id}

        teamKey={team.key}

        builtIn={viewId === null ? builtInFilter(tab) : undefined}

        filter={
          saving === 'duplicate' && savedView !== null
            ? savedView.filters
            : filterFromChips(filterBar.chips)
        }

        display={viewState}
      />
    </>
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
  const hidden = rows.groups.length === 0 ? (rows.hiddenSubIssues ?? 0) : 0;
  if (hidden > 0) {
    return (
      <>
        {header}
        {filter.bar}
        <HiddenSubIssues
          count={hidden}
          onShow={() => {
            sender.setViewState(target, { ...viewState, showSubIssues: true });
          }}
        />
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
            title={tab === 'all' ? `No issues in ${team.key} yet` : EMPTY_TAB[tab](team.key)}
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
  } else if (rows.groups.length === 0 && filterBar.chips.length === 0 && tab !== 'all') {
    content = (
      <div className={styles.empty}>
        <EmptyState icon={<CircleDot />} title={EMPTY_TAB[tab](team.key)} />
      </div>
    );
  } else if (viewState.layout === 'board' && !narrow && (rows.groups.length > 0 || count > 0)) {
    content = (
      <BoardView
        key={`${team.key}:${viewId ?? tab}`}
        scope={scope}
        ariaLabel={`${savedView?.name ?? team.name} board`}
        viewKey={`board:${team.key.toUpperCase()}:${viewId ?? tab}`}
        href={address}
        viewState={viewState}
        setViewState={(next) => {
          sender.setViewState(target, next);
        }}
        passes={passes}
      />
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
        key={`${team.key}:${viewId ?? tab}`}
        ariaLabel={`Issues in ${team.key}`}
        listKey={
          viewId === null && tab === 'all'
            ? teamListKey(team.key)
            : `${teamListKey(team.key)}:${viewId ?? tab}`
        }
        href={address}
        returning={returning}
        groups={rows.groups}
        move={{ scope, viewState }}
        {...(isDefaultViewState(viewState) ? {} : { columns: viewState.properties })}
        {...(groupCount === undefined ? {} : { groupCount })}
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
        {resolved.notes.map((note) => (
          <p key={note} role="status" className={styles.filterNotice}>
            {note}
          </p>
        ))}
        {rows.filterError === true ? null : <ArchivedCountFooter team={team} />}
      </div>
    </>
  );
}
