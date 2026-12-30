// My issues (SPEC-012 §3.9): Assigned at `/my-issues`, Created at `/my-issues/created`. Both render
// from the replica, offline too: it holds every issue assigned to or created by the user.
// Subscribed (SPEC-040 §7) adds the followed issues only the server can describe.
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
import type { ViewState } from '@surface/domain';
import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import { useNarrow } from '../filters/use-narrow.js';
import { BoardView } from '../views/BoardView.js';
import { TeamDisplayToolbar } from '../views/TeamDisplayToolbar.js';
import { useStoredViewState } from '../views/use-tab-view-state.js';
import { useGroupCount } from '../views/use-group-count.js';
import {
  useViewState,
  viewStateSenderFor,
  type ViewStateTarget,
} from '../views/view-state-sender.js';
import { useSubscribed } from '../subscriptions/use-subscribed.js';
import { useDeviceViewState } from '../subscriptions/use-device-view-state.js';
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

const SUBSCRIBED_TARGET = 'my-issues:subscribed';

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
  subscribed: {
    title: "You aren't subscribed to any issues",
    description: 'Issues you follow show up here.',
  },
};

const LIST_LABELS: Record<MyIssuesTab, string> = {
  assigned: 'Issues assigned to you',
  created: 'Issues you created',
  subscribed: 'Issues you follow',
};
const TAB_NAMES: Record<MyIssuesTab, string> = {
  assigned: 'Assigned',
  created: 'Created',
  subscribed: 'Subscribed',
};

export function MyIssuesPage({ tab = 'assigned' }: { tab?: MyIssuesTab }) {
  // Keyed, so each tab starts with its own filter bar (SPEC-023 §3.9).
  return <MyIssuesTabPage key={tab} tab={tab} />;
}

function MyIssuesTabPage({ tab }: { tab: MyIssuesTab }) {
  const app = useApp();
  const userId = app.session?.userId ?? '';
  const subscribed = tab === 'subscribed';
  const followed = useSubscribed(subscribed);
  const scope = useMemo<ListScope>(
    () => (tab === 'subscribed' ? { kind: tab, ids: followed.ids } : { kind: tab, userId }),
    [tab, userId, followed.ids],
  );
  const source = subscribed ? followed.source : undefined;
  // Subscribed has no synced preference yet, so its display is kept on the device.
  const target = useMemo<ViewStateTarget>(
    () => (tab === 'subscribed' ? { view: SUBSCRIBED_TARGET } : { myIssues: tab }),
    [tab],
  );
  const resolved = useStoredViewState(target);
  const synced = useViewState(target, resolved.state);
  const device = useDeviceViewState(SUBSCRIBED_TARGET);
  const viewState = subscribed ? (device.state ?? resolved.state) : synced;
  const sentCount = useGroupCount(null, target, viewState);
  const groupCount =
    subscribed && sentCount !== undefined
      ? {
          mode: sentCount.mode,
          toggle: () => {
            device.change({
              ...viewState,
              groupCount: viewState.groupCount === 'estimate' ? 'issues' : 'estimate',
            });
          },
        }
      : sentCount;
  const sender = viewStateSenderFor(useSyncStore());
  const setViewState = (next: ViewState) => {
    if (subscribed) device.change(next);
    else sender.setViewState(target, next);
  };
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
  const rows = useIssueRows(scope, 'active', passes, viewState, undefined, source);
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
      {/* Activity (later) stays hidden until it is built. */}
      <div className={styles.toolbar}>
        <nav aria-label="My issues views" className={styles.tabs}>
          {(['assigned', 'created', 'subscribed'] as const).map((value) => (
            <Link
              key={value}
              to={myIssuesPath(value)}
              activeOptions={{ exact: true }}
              className={styles.tab}
              aria-current={value === tab ? 'page' : undefined}
            >
              {TAB_NAMES[value]}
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
            personal={subscribed ? device.state !== undefined : resolved.personal}
            narrow={narrow}
            {...(subscribed ? { draft: { change: device.change, reset: device.reset } } : {})}
          />
        </div>
      </div>
      {filter.bar}
      {tooLongToShare ? (
        <p role="status" className={styles.filterNotice}>
          {TOO_LONG_MESSAGE}
        </p>
      ) : null}
      {subscribed && followed.waiting === 'offline' ? (
        <p role="status" className={styles.filterNotice}>
          Some issues are available when online.
        </p>
      ) : subscribed && followed.waiting === 'failed' ? (
        <p role="status" className={styles.filterNotice}>
          Couldn’t load some issues.{' '}
          <Button variant="ghost" size="sm" onClick={followed.retry}>
            Try again
          </Button>
        </p>
      ) : null}
      {!rows.ready || (subscribed && followed.waiting === 'loading' && rows.groups.length === 0) ? (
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
            setViewState({ ...viewState, showSubIssues: true });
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
            ariaLabel={`${LIST_LABELS[tab]} board`}
            {...(source === undefined ? {} : { source })}
            viewKey={`board:${myIssuesKey(tab)}`}
            href={myIssuesPath(tab)}
            viewState={viewState}
            setViewState={setViewState}
            passes={passes}
          />
        </div>
      ) : (
        <div className={styles.area}>
          <IssueList
            key={tab}
            ariaLabel={LIST_LABELS[tab]}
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
