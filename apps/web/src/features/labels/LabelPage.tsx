// A label's page, `/team/:key/label/:id` and `/label/:id` (SPEC-021 §3.13; PLAN-021 S21): the
// issues with the label, or with any label of a group. A workspace label spans teams; until the
// server part exists (S12b) it shows the viewer's own teams and says which are left out.
import { filterFromChips, type Filter } from '@surface/domain';
import { Label, Team } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { Button, EmptyState, type LabelHue } from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { ListFilter, Tag } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useCommandContext } from '../../command-menu/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { useFilterControls } from '../filters/FilterBarHost.js';
import { useFilterBar } from '../filters/filter-state.js';
import { useFilterLookups } from '../filters/use-filter-lookups.js';
import {
  TOO_LONG_MESSAGE,
  useFilterUrl,
  useLinkFilter,
  useRelativeClock,
} from '../filters/use-filter-url.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { useNarrow } from '../filters/use-narrow.js';
import { IssueList } from '../issues/IssueList.js';
import { LabelPageTitle } from './LabelPageTitle.js';
import styles from '../issues/IssueList.module.css';
import { ListSkeleton } from '../issues/ListParts.js';
import { issueCount, type ListScope } from '../issues/list-model.js';
import { useTeamLoadState } from '../issues/team-load.js';
import { useIssueRows } from '../issues/useIssueRows.js';
import { isDefaultViewState } from '../issues/view-groups.js';
import { BoardView } from '../views/BoardView.js';
import { CreateViewDialog } from '../views/CreateViewDialog.js';
import { useShownTeams } from '../views/shown-teams.js';
import { TeamDisplayToolbar } from '../views/TeamDisplayToolbar.js';
import { useStoredViewState } from '../views/use-tab-view-state.js';
import { useViewState, viewStateSenderFor } from '../views/view-state-sender.js';
import { labelPageFilter, labelPath } from './label-page-model.js';
import dotStyles from './LabelPage.module.css';

type Read =
  | { readonly state: 'loading' }
  | { readonly state: 'missing' }
  | {
      readonly state: 'ready';
      readonly id: string;
      readonly name: string;
      readonly color: LabelHue;
      readonly archived: boolean;
      readonly team: { readonly id: string; readonly key: string; readonly name: string } | null;
      readonly filter: Filter;
    };

export function LabelPage({ labelId, teamKey }: { labelId: string; teamKey: string | null }) {
  const app = useApp();
  const navigate = useNavigate();
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return JSON.stringify({ state: 'loading' } satisfies Read);
      // From the replica alone: an unknown and an invisible label look the same (§5.3 item 11).
      const label = store.pool.get(Label, labelId);
      if (label === undefined) return JSON.stringify({ state: 'missing' } satisfies Read);
      const team = label.teamId === null ? undefined : store.pool.get(Team, label.teamId);
      if (label.teamId !== null && team === undefined) {
        return JSON.stringify({ state: 'missing' } satisfies Read);
      }
      return JSON.stringify({
        state: 'ready',
        id: label.id,
        name: label.name,
        color: label.color,
        archived: label.archivedAt !== null,
        team: team === undefined ? null : { id: team.id, key: team.key, name: team.name },
        filter: labelPageFilter(label, store.pool.all(Label)),
      } satisfies Read);
    }, [app, labelId]),
  );
  const read = useMemo(() => JSON.parse(stored) as Read, [stored]);

  // Another team's key, or a team route for a workspace label, goes to the label's own (E29).
  const own = read.state === 'ready' ? labelPath(read.id, read.team?.key ?? null) : null;
  const here = labelPath(labelId, teamKey);
  useEffect(() => {
    if (own !== null && own.toLowerCase() !== here.toLowerCase()) {
      void navigate({ href: own, replace: true });
    }
  }, [own, here, navigate]);

  if (read.state === 'loading') return null;
  if (read.state === 'missing') {
    return (
      <div className={styles.empty}>
        <EmptyState
          icon={<Tag />}
          title="This label doesn't exist, or you don't have access to it."
          action={<Link to="/my-issues">Go to my issues</Link>}
        />
      </div>
    );
  }
  return (
    <LabeledIssues
      key={read.id}
      id={read.id}
      name={read.name}
      color={read.color}
      archived={read.archived}
      team={read.team}
      filter={read.filter}
    />
  );
}

interface PageProps {
  readonly id: string;
  readonly name: string;
  readonly color: LabelHue;
  readonly archived: boolean;
  /** Null for a workspace label. */
  readonly team: { readonly id: string; readonly key: string; readonly name: string } | null;
  readonly filter: Filter;
}

function LabeledIssues({ id, name, color, archived, team, filter }: PageProps) {
  const app = useApp();
  const sender = viewStateSenderFor(useSyncStore());
  const target = useMemo(() => ({ label: id }), [id]);
  useCommandContext({ kind: 'label', ids: [id], label: name });
  const { ids: teamIds, note } = useShownTeams(team ?? undefined);
  const scope = useMemo<ListScope>(
    () => (team === null ? { kind: 'teams', teamIds } : { kind: 'team', teamId: team.id }),
    [team, teamIds],
  );
  const lookups = useFilterLookups();
  const linked = useLinkFilter();
  const bar = useFilterBar({
    me: app.session?.userId ?? null,
    builtIn: filter,
    initial: linked,
    lookups,
    teamIds,
  });
  const tooLong = useFilterUrl(bar.chips, undefined);
  useRelativeClock(bar.chips.length > 0, bar.refresh);
  const resolved = useStoredViewState(target);
  const viewState = useViewState(target, resolved.state);
  const rows = useIssueRows(scope, 'active', bar.passes, viewState);
  const narrow = useNarrow();
  const count = rows.ready ? issueCount(rows.groups) : 0;
  const controls = useFilterControls({ bar, lookups, teamIds, count, narrow });
  const [saving, setSaving] = useState(false);
  useCommand(
    'view:save-as',
    () => {
      setSaving(true);
    },
    { when: () => bar.chips.length > 0 && bar.unreadable.size === 0 },
  );
  const address = labelPath(id, team?.key ?? null);

  let content;
  if (!rows.ready) content = <ListSkeleton />;
  else if (rows.filterError === true) {
    content = (
      <div className={styles.empty}>
        <EmptyState
          icon={<Tag />}
          title="This filter can't be read"
          description="Remove the filter marked in the bar."
        />
      </div>
    );
  } else if (rows.groups.length === 0 && bar.chips.length > 0) {
    content = (
      <div className={styles.empty}>
        <EmptyState
          icon={<ListFilter />}
          title="No issues match these filters."
          action={<Button onClick={bar.removeAll}>Remove all filters</Button>}
        />
      </div>
    );
  } else if (rows.groups.length === 0) {
    content = (
      <div className={styles.empty}>
        <EmptyState icon={<Tag />} title={`No issues have the label ${name}.`} />
      </div>
    );
  } else if (viewState.layout === 'board' && !narrow) {
    content = (
      <BoardView
        scope={scope}
        ariaLabel={`${name} board`}
        viewKey={`board:label:${id}`}
        href={address}
        viewState={viewState}
        setViewState={(next) => {
          sender.setViewState(target, next);
        }}
        passes={bar.passes}
      />
    );
  } else {
    content = (
      <IssueList
        ariaLabel={`Issues with the label ${name}`}
        listKey={`label:${id}`}
        href={address}
        groups={rows.groups}
        move={{ scope, viewState }}
        {...(isDefaultViewState(viewState) ? {} : { columns: viewState.properties })}
      />
    );
  }

  return (
    <>
      <PageHeader
        crumbs={[
          ...(team === null ? [] : [team.name]),
          'Labels',
          <span key="name" className={dotStyles.title}>
            <span
              className={dotStyles.dot}
              style={{ backgroundColor: `var(--label-${color})` }}
              aria-hidden="true"
            />
            <LabelPageTitle
              id={id}
              name={name}
              onReset={
                resolved.personal
                  ? () => {
                      void sender.resetViewState(target);
                    }
                  : undefined
              }
            />
          </span>,
        ]}
        title={name}
        actions={
          <>
            <FavoriteButton target={target} />
            {controls.button}
            {bar.chips.length > 0 && bar.unreadable.size === 0 ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSaving(true);
                }}
              >
                Save view
              </Button>
            ) : null}
            <TeamDisplayToolbar
              target={target}
              teamId={null}
              tab="all"
              state={viewState}
              personal={resolved.personal}
              narrow={narrow}
            />
          </>
        }
      />
      <div className={styles.area}>
        {/* With no chips, the first group header would touch the page header's border. */}
        {controls.bar ?? <div className={styles.gap} />}
        {tooLong ? (
          <p role="status" className={styles.filterNotice}>
            {TOO_LONG_MESSAGE}
          </p>
        ) : null}
        {archived ? (
          <p role="status" className={styles.filterNotice}>
            This label is archived.
          </p>
        ) : null}
        {note === undefined ? null : (
          <p role="status" className={styles.filterNotice}>
            {note}
          </p>
        )}
        {team === null ? content : <TeamLoaded teamId={team.id}>{content}</TeamLoaded>}
      </div>
      {saving && (
        <CreateViewDialog
          open
          onOpenChange={(open) => {
            if (!open) setSaving(false);
          }}
          teamId={team?.id}
          teamKey={team?.key}
          builtIn={filter}
          filter={filterFromChips(bar.chips)}
          display={viewState}
        />
      )}
    </>
  );
}

/** A team label's page loads its team on demand, like a team tab. */
function TeamLoaded({ teamId, children }: { teamId: string; children: ReactNode }) {
  const load = useTeamLoadState(teamId);
  if (load === 'loading') return <ListSkeleton />;
  if (load === 'offline') {
    return (
      <div className={styles.empty}>
        <EmptyState icon={<Tag />} title="Available when online" />
      </div>
    );
  }
  return children;
}
