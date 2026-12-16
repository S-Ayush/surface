// My issues (SPEC-012 §3.9): Assigned at `/my-issues`, Created at `/my-issues/created`. Both render
// from the replica, offline too: it holds every issue assigned to or created by the user.
import { EmptyState, Kbd } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { Inbox } from 'lucide-react';
import { useSyncStore } from '@surface/sync-react';
import { useEffect, useMemo, type ReactNode } from 'react';
import { useNarrow } from '../filters/use-narrow.js';
import { BoardView } from '../views/BoardView.js';
import { TeamDisplayToolbar } from '../views/TeamDisplayToolbar.js';
import { useStoredViewState } from '../views/use-tab-view-state.js';
import { useViewState, viewStateSenderFor } from '../views/view-state-sender.js';
import { useApp } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { IssueList } from './IssueList.js';
import styles from './IssueList.module.css';
import { myIssuesKey } from './focus-model.js';
import { CreateIssueButton, ListSkeleton } from './ListParts.js';
import type { ListScope } from './list-model.js';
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
  const app = useApp();
  const userId = app.session?.userId ?? '';
  const scope = useMemo<ListScope>(() => ({ kind: tab, userId }), [tab, userId]);
  const target = useMemo(() => ({ myIssues: tab }), [tab]);
  const resolved = useStoredViewState(target);
  const viewState = useViewState(target, resolved.state);
  const sender = viewStateSenderFor(useSyncStore());
  const narrow = useNarrow();
  const rows = useIssueRows(scope, 'active', undefined, viewState);
  useEffect(() => {
    rememberMyIssuesTab(tab);
  }, [tab]);

  const empty = EMPTY[tab];
  return (
    <>
      <PageHeader
        crumbs={['My issues']}
        title="My issues"
        actions={
          <TeamDisplayToolbar
            teamId={null}
            // Assigned holds open issues only, so Completed issues is not offered there.
            tab={tab === 'assigned' ? 'active' : 'all'}
            target={target}
            state={viewState}
            personal={resolved.personal}
            narrow={narrow}
          />
        }
      />
      {/* Subscribed (M4) and Activity (later) stay hidden until they are built. */}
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
      {!rows.ready ? (
        <ListSkeleton />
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
          />
        </div>
      ) : (
        <div className={styles.area}>
          <IssueList
            key={tab}
            ariaLabel={tab === 'assigned' ? 'Issues assigned to you' : 'Issues you created'}
            listKey={myIssuesKey(tab)}
            href={myIssuesPath(tab)}
            groups={rows.groups}
            {...(isDefaultViewState(viewState) ? {} : { columns: viewState.properties })}
          />
        </div>
      )}
    </>
  );
}
