// Team settings → Cycles (SPEC-032 §7). Each change saves at once through
// `team.updateCycleSettings`; the server creates and removes the cycles.
import { Team } from '@surface/domain/model';
import { teamUpdateCycleSettings, type InputOf } from '@surface/operations';
import { SettingsGroup, SettingsRow, Switch } from '@surface/ui';
import { useCallback, useId } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import type { ScreenProps } from '../../app/screens.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { TeamSettingsLayout } from '../teams/TeamSettingsLayout.js';
import type { TeamDetails } from '../teams/useTeams.js';
import styles from './planning.module.css';

export function TeamCyclesScreen({ params }: ScreenProps) {
  return (
    <TeamSettingsLayout teamKey={params['key'] ?? ''}>
      {(details) => <CycleSettings key={details.team.id} details={details} />}
    </TeamSettingsLayout>
  );
}

type Change = Omit<InputOf<typeof teamUpdateCycleSettings>, 'team'>;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const weeks = (n: number) => (n === 0 ? 'No cooldown' : n === 1 ? '1 week' : `${String(n)} weeks`);

function CycleSettings({ details }: { readonly details: TeamDetails }) {
  const app = useApp();
  const { team: target, access } = details;
  const readOnly = !access.edit;
  const settings = useObserved(
    useCallback(() => {
      const team = app.readyStore?.pool.get(Team, target.id);
      if (team === undefined) return null;
      return {
        enabled: team.cyclesEnabled,
        durationWeeks: team.cycleDurationWeeks,
        cooldownWeeks: team.cycleCooldownWeeks,
        startWeekday: team.cycleStartWeekday,
        upcomingCount: team.cycleUpcomingCount,
        autoAddStarted: team.cycleAutoAddStarted,
        autoAddCompleted: team.cycleAutoAddCompleted,
      };
    }, [app, target.id]),
  );
  const enabledId = useId();
  if (settings === null) return null;
  const save = async (change: Change) => {
    const store = app.store;
    if (store === null) return;
    toastIfFailed(
      await submitMutation(store, teamUpdateCycleSettings, { team: target.key, ...change }),
    );
  };
  return (
    <>
      {readOnly && (
        <p className={styles.muted}>
          Only members of {target.key} and Admins can change these settings.
        </p>
      )}
      <SettingsGroup title="Cycles">
        <SettingsRow
          id="setting-cycles-enabled"
          controlId={enabledId}
          label="Enable cycles"
          hint="Turning cycles off ends the current cycle, removes open issues from it and deletes the upcoming cycles."
        >
          <Switch
            id={enabledId}
            aria-label="Enable cycles"
            checked={settings.enabled}
            disabled={readOnly}
            onCheckedChange={(enabled) => void save({ enabled })}
          />
        </SettingsRow>
        {settings.enabled && (
          <>
            <Choice
              label="Each cycle lasts"
              value={settings.durationWeeks}
              options={range(1, 8).map((n) => [n, weeks(n)])}
              disabled={readOnly}
              onChange={(durationWeeks) => void save({ durationWeeks })}
            />
            <Choice
              label="Cooldown after each cycle"
              value={settings.cooldownWeeks}
              options={range(0, 2).map((n) => [n, weeks(n)])}
              disabled={readOnly}
              onChange={(cooldownWeeks) => void save({ cooldownWeeks })}
            />
            <Choice
              label="Cycles start on"
              value={settings.startWeekday}
              options={WEEKDAYS.map((day, n) => [n, day])}
              disabled={readOnly}
              onChange={(startWeekday) => void save({ startWeekday })}
            />
            <Choice
              label="Upcoming cycles to create"
              value={settings.upcomingCount}
              options={range(1, 15).map((n) => [n, String(n)])}
              disabled={readOnly}
              onChange={(upcomingCount) => void save({ upcomingCount })}
            />
            <Toggle
              label="Add started issues to the current cycle"
              checked={settings.autoAddStarted}
              disabled={readOnly}
              onChange={(autoAddStarted) => void save({ autoAddStarted })}
            />
            <Toggle
              label="Add completed issues to the current cycle"
              checked={settings.autoAddCompleted}
              disabled={readOnly}
              onChange={(autoAddCompleted) => void save({ autoAddCompleted })}
            />
          </>
        )}
      </SettingsGroup>
    </>
  );
}

function Choice({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  options: readonly (readonly [number, string])[];
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <SettingsRow id={`${id}-row`} label={label} controlId={id}>
      <select
        id={id}
        className={styles.control}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      >
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </SettingsRow>
  );
}

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <SettingsRow id={`${id}-row`} label={label} controlId={id}>
      <Switch
        id={id}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </SettingsRow>
  );
}
