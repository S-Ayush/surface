// A team's cycles and one cycle's page (SPEC-032 §7).
import { Cycle, Issue, Team } from '@surface/domain/model';
import { cycleProgress } from '@surface/operations';
import { Badge, EmptyState } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { IterationCw } from 'lucide-react';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { IssueList } from '../issues/IssueList.js';
import { cycleDisplayName } from './planning-helpers.js';
import { usePlanningRows } from './planning-rows.js';
import { ProgressPanel, useProgress, type Progress } from './ProgressPanel.js';
import styles from './planning.module.css';

const STATE_LABELS = {
  upcoming: 'Upcoming',
  active: 'Current',
  closing: 'Closing',
  completed: 'Completed',
} as const;

function dates(startsAt: string, endsAt: string): string {
  const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  // `endsAt` is exclusive: the last day of the cycle is the one before it.
  return `${format.format(new Date(startsAt))} – ${format.format(new Date(new Date(endsAt).getTime() - 1))}`;
}

function useTeam(teamKey: string) {
  const app = useApp();
  return useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      const team = pool?.all(Team).find((t) => t.key === teamKey.toUpperCase());
      if (pool === undefined || team === undefined) return null;
      return {
        id: team.id,
        key: team.key,
        name: team.name,
        enabled: team.cyclesEnabled,
        cycles: pool
          .all(Cycle)
          .filter((c) => c.teamId === team.id)
          .sort((a, b) => b.number - a.number)
          .map((c) => ({
            id: c.id,
            number: c.number,
            name: cycleDisplayName(c),
            state: c.state,
            startsAt: c.startsAt,
            endsAt: c.endsAt,
          })),
      };
    }, [app, teamKey]),
  );
}

export function TeamCyclesPage({ teamKey }: { teamKey: string }) {
  const team = useTeam(teamKey);
  if (team === null) return null;
  return (
    <>
      <PageHeader crumbs={[team.name, 'Cycles']} title={`${team.name} cycles`} />
      {team.cycles.length === 0 ? (
        <EmptyState
          icon={<IterationCw />}
          title={team.enabled ? 'No cycles yet' : 'Cycles are off for this team'}
          description={
            team.enabled
              ? 'Upcoming cycles appear here as they are created.'
              : 'Turn them on in the team’s settings to plan work in fixed periods.'
          }
          action={
            <Link to="/settings/teams/$key/cycles" params={{ key: team.key }}>
              Open cycle settings
            </Link>
          }
        />
      ) : (
        <div className={styles.page}>
          <ul className={styles.list}>
            {team.cycles.map((cycle) => (
              <li key={cycle.id} className={styles.item}>
                <Link
                  to="/team/$key/cycles/$number"
                  params={{ key: team.key, number: String(cycle.number) }}
                  className={styles.link}
                >
                  <span className={styles.name}>{cycle.name}</span>
                  <span className={styles.muted}>{dates(cycle.startsAt, cycle.endsAt)}</span>
                </Link>
                <Badge>{STATE_LABELS[cycle.state]}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

const readProgress = (result: { totals: Progress['totals']; series: Progress['series'] }) => result;

export function CyclePage({ teamKey, number }: { teamKey: string; number: string }) {
  const team = useTeam(teamKey);
  const cycle = team?.cycles.find((c) => String(c.number) === number);
  if (team === null) return null;
  if (cycle === undefined) {
    return (
      <>
        <PageHeader crumbs={[team.name, 'Cycles']} title="Cycle not found" />
        <EmptyState
          icon={<IterationCw />}
          title="Cycle not found"
          description="It may have been deleted."
        />
      </>
    );
  }
  return <CycleBody key={cycle.id} team={team} cycle={cycle} />;
}

function CycleBody({
  team,
  cycle,
}: {
  team: { key: string; name: string };
  cycle: { id: string; number: number; name: string; startsAt: string; endsAt: string };
}) {
  const app = useApp();
  const groups = usePlanningRows('cycleId', cycle.id);
  const version = useObserved(
    useCallback(() => {
      const issues = app.readyStore?.pool.all(Issue).filter((i) => i.cycleId === cycle.id) ?? [];
      return issues.map((i) => `${i.id}:${i.statusId}:${String(i.estimate)}`).join('|');
    }, [app, cycle.id]),
  );
  const progress = useProgress(
    cycleProgress,
    { team: team.key, cycle: cycle.id },
    readProgress,
    version,
  );
  return (
    <>
      <PageHeader
        crumbs={[team.name, 'Cycles', cycle.name]}
        title={cycle.name}
        actions={<FavoriteButton target={{ team: team.key, cycle: cycle.id }} />}
      />
      <div className={styles.page}>
        <p className={styles.muted}>{dates(cycle.startsAt, cycle.endsAt)}</p>
        <ProgressPanel state={progress} />
        {groups.length === 0 ? (
          <EmptyState
            icon={<IterationCw />}
            title="No issues in this cycle"
            description="Set an issue’s cycle to see it here."
          />
        ) : (
          <IssueList
            ariaLabel={`Issues in ${cycle.name}`}
            listKey={`cycle:${cycle.id}`}
            href={`/team/${team.key}/cycles/${String(cycle.number)}`}
            groups={groups}
          />
        )}
      </div>
    </>
  );
}
