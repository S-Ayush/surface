// A label's page, `/team/:key/label/:id` (SPEC-021 §3.13; PLAN-021 S21): the team's issues with
// the label, or with any label of a group. A workspace label spans teams and waits for S12b.
import type { Filter } from '@surface/domain';
import { Label, Team } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { EmptyState } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { Tag } from 'lucide-react';
import { useCallback, useEffect, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { NotFoundPage } from '../../pages/NotFoundPage.js';
import { PageHeader } from '../../shell/PageHeader.js';
import type { FilterPasses } from '../filters/filter-eval.js';
import { useRowTarget } from '../context-menu/row-commands.js';
import { FavoriteButton, useFavorite } from '../favorites/FavoriteButton.js';
import { useNarrow } from '../filters/use-narrow.js';
import { IssueList } from '../issues/IssueList.js';
import styles from '../issues/IssueList.module.css';
import { ListSkeleton } from '../issues/ListParts.js';
import type { ListScope } from '../issues/list-model.js';
import { useTeamLoadState } from '../issues/team-load.js';
import { useIssueRows } from '../issues/useIssueRows.js';
import { isDefaultViewState } from '../issues/view-groups.js';
import { BoardView } from '../views/BoardView.js';
import { TeamDisplayToolbar } from '../views/TeamDisplayToolbar.js';
import { useStoredViewState } from '../views/use-tab-view-state.js';
import { useViewState, viewStateSenderFor } from '../views/view-state-sender.js';
import { labelPageFilter, labelPath } from './label-page-model.js';

type Read =
  | { readonly state: 'loading' }
  | { readonly state: 'missing' }
  | {
      readonly state: 'ready';
      readonly id: string;
      readonly name: string;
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
  if (read.state === 'missing') return <NotFoundPage />;
  if (read.team === null) {
    return (
      <div className={styles.empty}>
        <EmptyState icon={<Tag />} title="Pages of workspace labels can't be opened yet" />
      </div>
    );
  }
  return (
    <LabeledIssues
      key={read.id}
      id={read.id}
      name={read.name}
      archived={read.archived}
      team={read.team}
      filter={read.filter}
    />
  );
}

function LabeledIssues({
  id,
  name,
  archived,
  team,
  filter,
}: {
  id: string;
  name: string;
  archived: boolean;
  team: { readonly id: string; readonly key: string; readonly name: string };
  filter: Filter;
}) {
  const app = useApp();
  const sender = viewStateSenderFor(useSyncStore());
  const target = useMemo(() => ({ label: id }), [id]);
  const scope = useMemo<ListScope>(() => ({ kind: 'team', teamId: team.id }), [team.id]);
  const me = app.session?.userId ?? null;
  const passes = useMemo<FilterPasses>(
    () => ({ kind: 'ok', parts: [filter], ctx: { now: 0, timeZone: 'UTC', me } }),
    [filter, me],
  );
  const resolved = useStoredViewState(target);
  const viewState = useViewState(target, resolved.state);
  const rows = useIssueRows(scope, 'active', passes, viewState);
  const load = useTeamLoadState(team.id);
  const narrow = useNarrow();
  const address = labelPath(id, team.key);
  return (
    <>
      <PageHeader
        crumbs={[team.name, <LabelTitle key="name" id={id} name={name} />]}
        title={name}
        actions={
          <>
            <FavoriteButton target={target} />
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
      {archived ? (
        <p role="status" className={styles.filterNotice}>
          This label is archived.
        </p>
      ) : null}
      {!rows.ready || load === 'loading' ? (
        <ListSkeleton />
      ) : rows.groups.length === 0 ? (
        <div className={styles.empty}>
          <EmptyState
            icon={<Tag />}
            title={
              load === 'offline' ? 'Available when online' : `No issues have the label ${name}.`
            }
          />
        </div>
      ) : viewState.layout === 'board' && !narrow ? (
        <div className={styles.area}>
          <BoardView
            scope={scope}
            ariaLabel={`${name} board`}
            viewKey={`board:label:${id}`}
            href={address}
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
            ariaLabel={`Issues with the label ${name}`}
            listKey={`label:${id}`}
            href={address}
            groups={rows.groups}
            {...(isDefaultViewState(viewState) ? {} : { columns: viewState.properties })}
          />
        </div>
      )}
    </>
  );
}

/** The label page's title: its right-click menu (SPEC-022 §3.11, "Label page header"). */
function LabelTitle({ id, name }: { id: string; name: string }) {
  const favorite = useFavorite({ label: id });
  const target = useRowTarget(
    'label',
    name,
    [
      {
        id: 'label:favorite',
        title: favorite.id === null ? 'Add to favorites' : 'Remove favorite',
        run: favorite.toggle,
      },
    ],
    id,
  );
  return (
    <span tabIndex={0} {...target}>
      {name}
    </span>
  );
}
