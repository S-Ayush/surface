// My issues (SPEC-012 §3.9): Assigned at `/my-issues`, Created at `/my-issues/created`. Both render
// from the replica, offline too: it holds every issue assigned to or created by the user.
import { Button, EmptyState, Kbd } from '@surface/ui';
import { useFilterControls } from '../filters/FilterBarHost.js';
import { useFilterBar } from '../filters/filter-state.js';
import { useFilterLookups } from '../filters/use-filter-lookups.js';
import {
  TOO_LONG_MESSAGE,
  useFilterUrl,
  useLinkFilter,
  useRelativeClock,
} from '../filters/use-filter-url.js';
import { Link } from '@tanstack/react-router';
import { CircleAlert, Inbox, ListFilter } from 'lucide-react';
import { useSyncStore } from '@surface/sync-react';
import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import { useNarrow } from '../filters/use-narrow.js';
import { BoardView } from '../views/BoardView.js';
import { TeamDisplayToolbar } from '../views/TeamDisplayToolbar.js';
import { useStoredViewState } from '../views/use-tab-view-state.js';
import { useGroupCount } from '../views/use-group-count.js';
import { useViewState, viewStateSenderFor } from '../views/view-state-sender.js';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { IssueList } from './IssueList.js';
import styles from './IssueList.module.css';
import { myIssuesKey } from './focus-model.js';
import {
  CreateIssueButton,
  HiddenSubIssues,
  ListSkeleton,
  NewIssueButton,
  useListReturns,
} from './ListParts.js';
import { issueCount, type ListScope } from './list-model.js';
import { myIssuesPath, rememberMyIssuesTab, type MyIssuesTab } from './my-issues-tab.js';
import { useIssueRows } from './useIssueRows.js';
import { isDefaultViewState } from './view-groups.js';

const EMPTY: Record<MyIssuesTab, { title: string; description?: ReactNode }> = {
  assigned: {
    title: 'Nothing is assigned to you',
    description: 'Issues assigned to you show up here.',
  },
  created: {
    title: "You haven't created any issues yet",
    description: (
      <>
        Create one with <Kbd keys="C" />
      </>
    ),
  },
};

export function MyIssuesPage({ tab = 'assigned' }: { tab?: MyIssuesTab }) {
  // Keyed, so each tab starts with its own filter bar (SPEC-023 §3.9).
  return <MyIssuesTabPage key={tab} tab={tab} />;
}

function MyIssuesTabPage({ tab }: { tab: MyIssuesTab }) {
  const app = useApp();
  const userId = app.session?.userId ?? '';
  const scope = useMemo<ListScope>(() => ({ kind: tab, userId }), [tab, userId]);
  const target = useMemo(() => ({ myIssues: tab }), [tab]);
  const resolved = useStoredViewState(target);
  const viewState = useViewState(target, resolved.state);
  const groupCount = useGroupCount(null, target, viewState);
  const sender = viewStateSenderFor(useSyncStore());
  const narrow = useNarrow();
  const lookups = useFilterLookups();
  const me = app.session?.userId ?? null;
  const teamIds = useObserved(
    useCallback(
      () =>
        app
          .teams()
          .map((team) => team.id)
          .join(','),
      [app],
    ),
  );
  const teamList = useMemo(() => (teamIds === '' ? [] : teamIds.split(',')), [teamIds]);
  const linked = useLinkFilter();
  const filterBar = useFilterBar({ me, initial: linked, lookups, teamIds: teamList });
  const tooLongToShare = useFilterUrl(filterBar.chips, undefined);
  useRelativeClock(filterBar.chips.length > 0, filterBar.refresh);
  const passes = filterBar.passes;
  const rows = useIssueRows(scope, 'active', passes, viewState);
  const count = rows.ready ? issueCount(rows.groups) : 0;
  const filter = useFilterControls({ bar: filterBar, lookups, teamIds: teamList, count, narrow });
  useEffect(() => {
    rememberMyIssuesTab(tab);
  }, [tab]);

  const returning = useListReturns(
    tab,
    rows.ready && rows.groups.length === 0 && (filterBar.chips.length > 0 || !!rows.filterError),
  );

  const empty = EMPTY[tab];
  return (
    <>
      <PageHeader crumbs={['My issues']} title="My issues" actions={<NewIssueButton />} />
      {/* Subscribed (M4) and Activity (later) stay hidden until they are built. */}
      <div className={styles.toolbar}>
        <nav aria-label="My issues views" className={styles.tabs}>
          {(['assigned', 'created'] as const).map((value) => (
            <Link
              key={value}
              to={value === 'assigned' ? '/my-issues' : '/my-issues/created'}
              activeOptions={{ exact: true }}
              className={styles.tab}
              aria-current={value === tab ? 'page' : undefined}
            >
              {value === 'assigned' ? 'Assigned' : 'Created'}
            </Link>
          ))}
        </nav>
        <div className={styles.toolbarActions}>
          {filter.button}
          <TeamDisplayToolbar
            teamId={null}
            // Assigned holds open issues only, so Completed issues is not offered there.
            tab={tab === 'assigned' ? 'active' : 'all'}
            target={target}
            state={viewState}
            personal={resolved.personal}
            narrow={narrow}
          />
        </div>
      </div>
      {filter.bar}
      {tooLongToShare ? (
        <p role="status" className={styles.filterNotice}>
          {TOO_LONG_MESSAGE}
        </p>
      ) : null}
      {!rows.ready ? (
        <ListSkeleton />
      ) : rows.filterError === true ? (
        <div className={styles.empty}>
          <EmptyState
            icon={<CircleAlert />}
            title="This filter can't be read"
            description="Remove the filter marked in the bar."
          />
        </div>
      ) : rows.groups.length === 0 && (rows.hiddenSubIssues ?? 0) > 0 ? (
        <HiddenSubIssues
          count={rows.hiddenSubIssues ?? 0}
          onShow={() => {
            sender.setViewState(target, { ...viewState, showSubIssues: true });
          }}
        />
      ) : rows.groups.length === 0 && filterBar.chips.length > 0 ? (
        <div className={styles.empty}>
          <EmptyState
            icon={<ListFilter />}
            title="No issues match these filters."
            action={<Button onClick={filterBar.removeAll}>Remove all filters</Button>}
          />
        </div>
      ) : rows.groups.length === 0 ? (
        <div className={styles.empty}>
          <EmptyState
            icon={<Inbox />}
            title={empty.title}
            {...(empty.description === undefined ? {} : { description: empty.description })}
            action={<CreateIssueButton />}
          />
        </div>
      ) : viewState.layout === 'board' && !narrow ? (
        <div className={styles.area}>
          <BoardView
            key={tab}
            scope={scope}
            ariaLabel={tab === 'assigned' ? 'Assigned to you board' : 'Created by you board'}
            viewKey={`board:${myIssuesKey(tab)}`}
            href={myIssuesPath(tab)}
            viewState={viewState}
            setViewState={(next) => {
              sender.setViewState(target, next);
            }}
            passes={passes}
          />
        </div>
      ) : (
        <div className={styles.area}>
          <IssueList
            key={tab}
            ariaLabel={tab === 'assigned' ? 'Issues assigned to you' : 'Issues you created'}
            listKey={myIssuesKey(tab)}
            href={myIssuesPath(tab)}
            returning={returning}
            groups={rows.groups}
            move={{ scope, viewState }}
            {...(isDefaultViewState(viewState) ? {} : { columns: viewState.properties })}
            {...(groupCount === undefined ? {} : { groupCount })}
          />
        </div>
      )}
    </>
  );
}
