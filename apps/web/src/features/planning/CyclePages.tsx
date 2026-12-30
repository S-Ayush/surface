// A team's cycles and one cycle's page (SPEC-032 §7).
import { DEFAULT_VIEW_STATE, formatDueDate, parseDueDate, type ViewState } from '@surface/domain';
import { Cycle, Issue, Team, TeamMembership } from '@surface/domain/model';
import { cycleProgress, cycleUpdate, type InputOf } from '@surface/operations';
import {
  Badge,
  Button,
  DatePicker,
  DisplayOptions,
  EditableTitle,
  EmptyState,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ProgressBar,
  ViewToolbar,
} from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { CircleAlert, IterationCw, ListFilter } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useCommandContext } from '../../command-menu/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { useFilterControls } from '../filters/FilterBarHost.js';
import { useFilterBar } from '../filters/filter-state.js';
import { useFilterLookups } from '../filters/use-filter-lookups.js';
import { useRelativeClock } from '../filters/use-filter-url.js';
import { useNarrow } from '../filters/use-narrow.js';
import { IssueList } from '../issues/IssueList.js';
import { issueCount, type ListScope } from '../issues/list-model.js';
import { HiddenSubIssues, NewIssueButton, useListReturns } from '../issues/ListParts.js';
import { localToday, useIssueRows } from '../issues/useIssueRows.js';
import { isDefaultViewState } from '../issues/view-groups.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { displayControls } from '../views/display-options-model.js';
import { addCalendarDays, completedPercent, dateInZone, timeLeft } from './cycle-model.js';
import styles from './cycles.module.css';
import { cycleDisplayName } from './planning-helpers.js';
import { ProgressPanel, useProgress, type Progress } from './ProgressPanel.js';

const STATE_LABELS = {
  upcoming: 'Upcoming',
  active: 'Current',
  closing: 'Closing',
  completed: 'Completed',
} as const;

type CycleState = keyof typeof STATE_LABELS;

interface TeamRef {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly timezone: string;
}

interface CycleRow {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly state: CycleState;
  readonly startsAt: string;
  readonly endsAt: string;
}

/** A calendar date as the app writes short dates ("Jan 4"). */
const dayLabel = (date: string) => formatDueDate(date, localToday());

/** The cycle's first and last day in the team's zone: `endsAt` is exclusive. */
function days(cycle: CycleRow, timeZone: string) {
  return {
    first: dateInZone(cycle.startsAt, timeZone),
    last: addCalendarDays(dateInZone(cycle.endsAt, timeZone), -1),
  };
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
        timezone: team.timezone,
        enabled: team.cyclesEnabled,
        cycles: pool
          .all(Cycle)
          .filter((c) => c.teamId === team.id)
          .sort((a, b) => b.number - a.number)
          .map((c): CycleRow => ({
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

const readProgress = (result: { totals: Progress['totals']; series: Progress['series'] }) => result;

/** The server's numbers for one cycle, read again when its issues change. */
function useCycleProgress(teamKey: string, cycleId: string) {
  const app = useApp();
  const version = useObserved(
    useCallback(() => {
      const issues = app.readyStore?.pool.all(Issue).filter((i) => i.cycleId === cycleId) ?? [];
      return issues.map((i) => `${i.id}:${i.statusId}:${String(i.estimate)}`).join('|');
    }, [app, cycleId]),
  );
  return useProgress(cycleProgress, { team: teamKey, cycle: cycleId }, readProgress, version);
}

export function TeamCyclesPage({ teamKey }: { teamKey: string }) {
  const team = useTeam(teamKey);
  if (team === null) return null;
  const inState = (...states: CycleState[]) =>
    team.cycles.filter((cycle) => states.includes(cycle.state));
  const sections = [
    { title: 'Current', cycles: inState('active', 'closing') },
    // Soonest first; past cycles newest first.
    { title: 'Upcoming', cycles: inState('upcoming').reverse() },
    { title: 'Past', cycles: inState('completed') },
  ].filter((section) => section.cycles.length > 0);
  return (
    <>
      <PageHeader crumbs={[team.name, 'Cycles']} title={`${team.name} cycles`} />
      {team.cycles.length === 0 ? (
        <EmptyState
          className={styles.centre}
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
        sections.map((section) => (
          <section key={section.title} aria-label={`${section.title} cycles`}>
            <h2 className={styles.sectionTitle}>{section.title}</h2>
            <ul className={styles.rows}>
              {section.cycles.map((cycle) => (
                <li key={cycle.id}>
                  <CycleListRow team={team} cycle={cycle} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}

function CycleListRow({ team, cycle }: { team: TeamRef; cycle: CycleRow }) {
  const [now] = useState(() => Date.now());
  const { first, last } = days(cycle, team.timezone);
  // Past cycles pile up: their numbers are asked for only once the row is on screen.
  const [seen, setSeen] = useState(
    () => cycle.state !== 'completed' || typeof IntersectionObserver === 'undefined',
  );
  const row = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (seen || row.current === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(row.current);
    return () => {
      observer.disconnect();
    };
  }, [seen]);
  return (
    <Link
      ref={row}
      to="/team/$key/cycles/$number"
      params={{ key: team.key, number: String(cycle.number) }}
      className={styles.row}
    >
      <IterationCw aria-hidden="true" />
      <span className={styles.name}>{cycle.name}</span>
      <span className={styles.meta}>{`${dayLabel(first)} – ${dayLabel(last)}`}</span>
      <span className={styles.end}>
        {cycle.state !== 'completed' && (
          <span className={styles.meta}>{timeLeft(cycle.startsAt, cycle.endsAt, now)}</span>
        )}
        {seen && <CycleNumbers team={team} cycle={cycle} />}
      </span>
    </Link>
  );
}

/** The share completed, and what it is a share of: points where estimated, else issues. */
function CycleNumbers({ team, cycle }: { team: TeamRef; cycle: CycleRow }) {
  const progress = useCycleProgress(team.key, cycle.id);
  if (progress.kind !== 'ready') return null;
  const { scope } = progress.progress.totals;
  const percent = completedPercent(progress.progress.totals);
  const [amount, unit] = scope.points > 0 ? [scope.points, 'point'] : [scope.count, 'issue'];
  return (
    <>
      <ProgressBar className={styles.bar} value={percent} aria-label={`${cycle.name} completed`} />
      <span className={styles.meta}>
        {`${String(percent)}% of ${String(amount)} ${amount === 1 ? unit : `${unit}s`}`}
      </span>
    </>
  );
}

export function CyclePage({ teamKey, number }: { teamKey: string; number: string }) {
  const team = useTeam(teamKey);
  const cycle = team?.cycles.find((c) => String(c.number) === number);
  if (team === null) return null;
  if (cycle === undefined) {
    return (
      <>
        <PageHeader crumbs={[team.name, 'Cycles']} title="Cycle not found" />
        <EmptyState
          className={styles.centre}
          icon={<IterationCw />}
          title="Cycle not found"
          description="It may have been deleted."
        />
      </>
    );
  }
  return <CycleBody key={cycle.id} team={team} cycle={cycle} />;
}

function CycleBody({ team, cycle }: { team: TeamRef; cycle: CycleRow }) {
  const app = useApp();
  const narrow = useNarrow();
  const progress = useCycleProgress(team.key, cycle.id);
  useCommandContext({ kind: 'team', ids: [team.id], label: team.key });

  // The page's own filters and display: not saved, as a cycle has no stored view.
  const lookups = useFilterLookups();
  const teamIds = useMemo(() => [team.id], [team.id]);
  const filterBar = useFilterBar({
    me: app.session?.userId ?? null,
    initial: undefined,
    lookups,
    teamIds,
  });
  const [viewState, setViewState] = useState<ViewState>(DEFAULT_VIEW_STATE);
  const [displayOpen, setDisplayOpen] = useState(false);
  useCommand('view:display-options', () => {
    setDisplayOpen(true);
  });
  const scope = useMemo<ListScope>(() => ({ kind: 'team', teamId: team.id }), [team.id]);
  const rows = useIssueRows(scope, 'active', filterBar.passes, viewState, cycle.id);
  const count = rows.ready ? issueCount(rows.groups) : 0;
  useRelativeClock(filterBar.chips.length > 0, filterBar.refresh);
  const filter = useFilterControls({ bar: filterBar, lookups, teamIds, count, narrow });
  const returning = useListReturns(
    cycle.id,
    rows.ready && rows.groups.length === 0 && (filterBar.chips.length > 0 || !!rows.filterError),
  );
  const controls = displayControls(viewState, 'all', [], setViewState);

  return (
    <div className={styles.body}>
      <PageHeader
        crumbs={[
          team.name,
          <Link key="cycles" to="/team/$key/cycles" params={{ key: team.key }}>
            Cycles
          </Link>,
          cycle.name,
        ]}
        title={cycle.name}
        star={<FavoriteButton target={{ team: team.key, cycle: cycle.id }} />}
        actions={<NewIssueButton />}
      />
      <CycleHeader team={team} cycle={cycle}>
        <ProgressPanel state={progress} range={cycle} timeZone={team.timezone} />
      </CycleHeader>
      <div className={styles.toolbar}>
        {filter.button}
        <ViewToolbar
          layout="list"
          onLayoutChange={() => undefined}
          layoutToggle={false}
          displayOpen={displayOpen}
          onDisplayOpenChange={setDisplayOpen}
          displayOptions={
            <DisplayOptions
              {...controls}
              layout="list"
              onLayoutChange={() => undefined}
              // No board on a cycle yet, so no layout choice.
              layoutToggle={false}
              narrow={narrow}
              showReset={!isDefaultViewState(viewState)}
              onReset={() => {
                setViewState(DEFAULT_VIEW_STATE);
              }}
              showSetDefault={false}
              onSetDefault={() => undefined}
            />
          }
        />
      </div>
      {filter.bar}
      <div className={styles.issues}>
        {!rows.ready ? null : rows.filterError === true ? (
          <EmptyState
            className={styles.centre}
            icon={<CircleAlert />}
            title="This filter can't be read"
            description="Remove the filter marked in the bar."
          />
        ) : rows.groups.length === 0 && (rows.hiddenSubIssues ?? 0) > 0 ? (
          <HiddenSubIssues
            count={rows.hiddenSubIssues ?? 0}
            onShow={() => {
              setViewState({ ...viewState, showSubIssues: true });
            }}
          />
        ) : rows.groups.length > 0 ? (
          <IssueList
            ariaLabel={`Issues in ${cycle.name}`}
            listKey={`cycle:${cycle.id}`}
            href={`/team/${team.key}/cycles/${String(cycle.number)}`}
            returning={returning}
            groups={rows.groups}
            {...(isDefaultViewState(viewState) ? {} : { columns: viewState.properties })}
          />
        ) : filterBar.chips.length > 0 ? (
          <EmptyState
            className={styles.centre}
            icon={<ListFilter />}
            title="No issues match these filters."
            action={<Button onClick={filterBar.removeAll}>Remove all filters</Button>}
          />
        ) : (
          <EmptyState
            className={styles.centre}
            icon={<IterationCw />}
            title="No issues in this cycle"
            description="Set an issue’s cycle to see it here."
          />
        )}
      </div>
    </div>
  );
}

/** The cycle's name (editable), its dates (editable while upcoming), state and days left. */
function CycleHeader({
  team,
  cycle,
  children,
}: {
  team: TeamRef;
  cycle: CycleRow;
  children: ReactNode;
}) {
  const app = useApp();
  const [editing, setEditing] = useState(false);
  const [now] = useState(() => Date.now());
  const { first, last } = days(cycle, team.timezone);
  const canEdit = useObserved(
    useCallback(
      () =>
        app.isAdmin() === true ||
        (app.readyStore?.pool
          .all(TeamMembership)
          .some((m) => m.teamId === team.id && m.userId === app.session?.userId) ??
          false),
      [app, team.id],
    ),
  );
  const update = (change: Omit<InputOf<typeof cycleUpdate>, 'team' | 'cycle'>) => {
    const store = app.readyStore;
    if (store === null) return;
    void submitMutation(store, cycleUpdate, {
      team: team.key,
      cycle: cycle.id,
      ...change,
    }).then(toastIfFailed);
  };
  return (
    <div className={styles.header}>
      <EditableTitle
        className={styles.title}
        level={2}
        readOnly={!canEdit}
        value={cycle.name}
        editing={editing}
        onEditingChange={setEditing}
        onSave={(name) => {
          update({ name });
        }}
      />
      <div className={styles.facts}>
        <Badge>{STATE_LABELS[cycle.state]}</Badge>
        {cycle.state === 'upcoming' && canEdit ? (
          <>
            <DateButton
              label="Start date"
              value={first}
              onPick={(date) => {
                update({ startsOn: date });
              }}
            />
            <span aria-hidden="true">–</span>
            <DateButton
              label="Last day"
              value={last}
              onPick={(date) => {
                // The operation's end is exclusive.
                update({ endsOn: addCalendarDays(date, 1) });
              }}
            />
          </>
        ) : (
          <span>{`${dayLabel(first)} – ${dayLabel(last)}`}</span>
        )}
        {cycle.state !== 'completed' && <span>{timeLeft(cycle.startsAt, cycle.endsAt, now)}</span>}
      </div>
      {children}
    </div>
  );
}

function DateButton({
  label,
  value,
  onPick,
}: {
  label: string;
  value: string;
  onPick: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const today = localToday();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <Button variant="secondary" size="sm" aria-label={`${label}: ${dayLabel(value)}, change`}>
          {dayLabel(value)}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={label} align="start">
        <DatePicker
          value={value}
          today={today}
          clearable={false}
          parse={(text) => parseDueDate(text, today)}
          onChange={(date) => {
            if (date !== null) onPick(date);
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
