// A workspace or personal view, and the page of a new view (SPEC-021 §3.4; PLAN-021 S18). It shows
// the issues of the viewer's own teams, which the replica always holds, and names the teams it
// leaves out. The server part for those (SPEC-021 §5.4, PLAN-021 S12b) is not built yet.
import { builtInFilter, filterFromChips, type Filter } from '@surface/domain';
import { CustomView, Team } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog, DialogClose, EmptyState, ViewIcon } from '@surface/ui';
import { useBlocker } from '@tanstack/react-router';
import { Layers, ListFilter } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { useFilterControls } from '../filters/FilterBarHost.js';
import { useFilterBar } from '../filters/filter-state.js';
import {
  TOO_LONG_MESSAGE,
  useFilterUrl,
  useLinkFilter,
  useRelativeClock,
} from '../filters/use-filter-url.js';
import { useFilterLookups } from '../filters/use-filter-lookups.js';
import { useNarrow } from '../filters/use-narrow.js';
import { ListSkeleton } from '../issues/ListParts.js';
import type { ListScope } from '../issues/list-model.js';
import { useTeamLoadState } from '../issues/team-load.js';
import { useIssueRows } from '../issues/useIssueRows.js';
import { BoardView } from './BoardView.js';
import { CreateViewDialog } from './CreateViewDialog.js';
import { IssueViewSurface } from './IssueViewSurface.js';
import type { SavedViewRef } from './saved-view.js';
import { TeamDisplayToolbar } from './TeamDisplayToolbar.js';
import { useStoredViewState } from './use-tab-view-state.js';
import { useViewState, viewStateSenderFor, type ViewStateTarget } from './view-state-sender.js';
import { ViewActions } from './ViewActions.js';
import listStyles from '../issues/IssueList.module.css';
import styles from './ViewPage.module.css';

export interface MultiTeamViewProps {
  /** Null on `/views/new`. */
  readonly saved: SavedViewRef | null;
  /** The team of a new team view. */
  readonly team?: { readonly id: string; readonly key: string } | undefined;
}

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

function useShownTeams(team: MultiTeamViewProps['team']) {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const pool = app.readyStore?.pool;
      const mine = app.sidebarTeams();
      const own = new Set(mine.map((t) => t.id));
      return JSON.stringify({
        mine: mine.map((t) => ({ id: t.id, name: t.name })),
        others: (pool?.all(Team) ?? [])
          .filter((t) => !own.has(t.id))
          .map((t) => t.name)
          .sort((a, b) => a.localeCompare(b, 'en')),
      });
    }, [app]),
  );
  const teamId = team?.id;
  return useMemo(() => {
    const read = JSON.parse(stored) as { mine: { id: string; name: string }[]; others: string[] };
    if (teamId !== undefined) return { ids: [teamId], note: undefined };
    return {
      ids: read.mine.map((t) => t.id),
      note:
        read.others.length === 0
          ? undefined
          : `${
              read.mine.length === 0
                ? 'This view shows the issues of your teams, and you are in none yet.'
                : `Showing issues from your teams: ${listNames(read.mine.map((t) => t.name))}.`
            } Issues from ${listNames(read.others)} aren't included yet.`,
    };
  }, [stored, teamId]);
}

export function MultiTeamView({ saved, team }: MultiTeamViewProps) {
  const app = useApp();
  const sender = viewStateSenderFor(useSyncStore());
  const narrow = useNarrow();
  const viewId = saved?.id ?? null;
  const head = useObserved(
    useCallback((): string => {
      const view = viewId === null ? undefined : app.readyStore?.pool.get(CustomView, viewId);
      return JSON.stringify([view?.icon ?? null, view?.color ?? null]);
    }, [app, viewId]),
  );
  const [icon, color] = JSON.parse(head) as [string | null, string | null];
  const { ids: teamIds, note } = useShownTeams(team);
  const scope = useMemo<ListScope>(() => ({ kind: 'teams', teamIds }), [teamIds]);
  // A new view has no row to hold a display yet: it shows, and saves, the default one.
  const target = useMemo<ViewStateTarget>(() => ({ view: viewId ?? 'new' }), [viewId]);
  const stored = useStoredViewState(target);
  const viewState = useViewState(target, stored.state);

  const lookups = useFilterLookups();
  const linked = useLinkFilter();
  const bar = useFilterBar({
    me: app.session?.userId ?? null,
    initial: linked ?? saved?.filters,
    saved: saved?.filters,
    lookups,
    teamIds,
  });
  const tooLong = useFilterUrl(bar.chips, saved?.filters);
  useRelativeClock(bar.chips.length > 0, bar.refresh);
  const rows = useIssueRows(scope, 'active', bar.passes, viewState);
  const count = rows.ready ? rows.groups.reduce((sum, group) => sum + group.rows.length, 0) : 0;
  const filter = useFilterControls({ bar, lookups, teamIds, count, narrow });

  // `/views/new` opens with the filter menu open (§3.4 item 2).
  const { open: openFilter } = filter;
  const isNew = saved === null;
  useEffect(() => {
    if (isNew) openFilter();
  }, [isNew, openFilter]);

  const [saving, setSaving] = useState<'save' | 'duplicate' | null>(null);
  const created = useRef(false);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      isNew && !created.current && bar.chips.length > 0 && current.pathname !== next.pathname,
    enableBeforeUnload: false,
    withResolver: true,
  });

  const address = viewId === null ? '/views/new' : `/view/${viewId}`;
  const name = saved?.name ?? 'New view';
  const canSave = bar.unreadable.size === 0;
  const dialogFilter: Filter | undefined =
    saving === 'duplicate' && saved !== null ? saved.filters : filterFromChips(bar.chips);
  const viewKey = `view:${viewId ?? 'new'}`;

  return (
    <>
      <PageHeader
        crumbs={[
          'Views',
          <span key="name" className={styles.title}>
            <ViewIcon icon={icon} color={color} />
            {name}
          </span>,
        ]}
        title={name}
        actions={
          <>
            {viewId !== null && <FavoriteButton target={{ view: viewId }} />}
            {filter.button}
            {saved === null ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!canSave}
                onClick={() => {
                  setSaving('save');
                }}
              >
                Save view
              </Button>
            ) : (
              <ViewActions
                view={saved}
                chips={bar.chips}
                setChips={bar.setChips}
                unreadable={!canSave}
                onSaveAsNew={() => {
                  setSaving('save');
                }}
                onDuplicate={() => {
                  setSaving('duplicate');
                }}
              />
            )}
            {viewId !== null && (
              <TeamDisplayToolbar
                target={target}
                teamId={null}
                tab="all"
                state={viewState}
                personal={stored.personal}
                narrow={narrow}
              />
            )}
            <span className={listStyles.count}>
              {count === 1 ? '1 issue' : `${count.toLocaleString('en')} issues`}
            </span>
          </>
        }
      />
      <div className={listStyles.area}>
        {filter.bar}
        {tooLong ? (
          <p role="status" className={listStyles.filterNotice}>
            {TOO_LONG_MESSAGE}
          </p>
        ) : null}
        {note === undefined ? null : (
          <p role="status" className={listStyles.filterNotice}>
            {note}
          </p>
        )}
        {viewState.layout === 'board' && !narrow && count > 0 ? (
          <BoardView
            key={viewKey}
            scope={scope}
            ariaLabel={`${name} board`}
            viewKey={`board:${viewKey}`}
            href={address}
            viewState={viewState}
            setViewState={(next) => {
              sender.setViewState(target, next);
            }}
            passes={bar.passes}
          />
        ) : (
          <IssueViewSurface
            scope={scope}
            ariaLabel={`Issues in ${name}`}
            viewKey={viewKey}
            href={address}
            viewState={viewState}
            setViewState={(next) => {
              sender.setViewState(target, next);
            }}
            passes={bar.passes}
            fallback={(result) =>
              !result.ready ? (
                <ListSkeleton />
              ) : result.filterError === true ? (
                <div className={listStyles.empty}>
                  <EmptyState
                    icon={<Layers />}
                    title="This filter can't be read"
                    description="Remove the filter marked in the bar."
                  />
                </div>
              ) : bar.chips.length > 0 ? (
                <div className={listStyles.empty}>
                  <EmptyState
                    icon={<ListFilter />}
                    title="No issues match these filters."
                    action={<Button onClick={bar.removeAll}>Remove all filters</Button>}
                  />
                </div>
              ) : (
                <div className={listStyles.empty}>
                  <EmptyState icon={<Layers />} title="No issues yet" />
                </div>
              )
            }
          />
        )}
      </div>
      <CreateViewDialog
        key={saving ?? 'closed'}
        open={saving !== null}
        onOpenChange={(open) => {
          if (!open) setSaving(null);
        }}
        teamId={team?.id}
        teamKey={team?.key}
        scope={team?.id ?? 'workspace'}
        builtIn={builtInFilter('all')}
        filter={dialogFilter}
        display={viewState}
        {...(saving === 'duplicate' && saved !== null ? { initialName: `${saved.name} copy` } : {})}
        sourceViewId={saving === 'duplicate' ? (viewId ?? undefined) : undefined}
        onCreated={() => {
          created.current = true;
        }}
      />
      <Dialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
        title="Discard this view?"
        description="Its filters haven't been saved."
        size="sm"
        footer={
          <>
            <DialogClose>
              <Button>Keep editing</Button>
            </DialogClose>
            <Button variant="danger" onClick={() => blocker.proceed?.()}>
              Discard
            </Button>
          </>
        }
      />
    </>
  );
}

/** A new team view of a team the user hasn't joined loads the team first, as its tabs do. */
export function TeamNewView({ team }: { team: { id: string; key: string } }) {
  const load = useTeamLoadState(team.id);
  if (load === 'loading') return <ListSkeleton />;
  if (load === 'offline') {
    return (
      <div className={listStyles.empty}>
        <EmptyState icon={<Layers />} title="Available when online" />
      </div>
    );
  }
  return <MultiTeamView saved={null} team={team} />;
}
