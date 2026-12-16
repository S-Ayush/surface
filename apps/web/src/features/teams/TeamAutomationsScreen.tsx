// Team settings → Automations (SPEC-015 §3.2): auto-archive of closed issues and auto-close of
// stale ones. Each change saves at once through `team.updateAutomations` (optimistic: the control
// follows the replica). Auto-archive has no off switch, and the selects offer only 1, 3, 6, 9 and
// 12 months (D15). Auto-close is off by default; turning it on sets 6 months and the team's first
// Canceled status. The parent and sub-issue automations are SPEC-030's.
// Readers of a public team see the page read-only.
import { AUTOMATION_MONTHS, DEFAULT_AUTO_CLOSE_MONTHS } from '@surface/domain';
import { teamUpdateAutomations, type InputOf } from '@surface/operations';
import { SettingsGroup, SettingsRow, Switch, settingsHintId } from '@surface/ui';
import { useId } from 'react';
import { useApp } from '../../app/context.js';
import type { ScreenProps } from '../../app/screens.js';
import styles from './automations.module.css';
import { submitMutation, toastIfFailed } from './submit.js';
import { TeamSettingsLayout } from './TeamSettingsLayout.js';
import { useAutomations } from './useAutomations.js';
import type { TeamDetails } from './useTeams.js';

export function TeamAutomationsScreen({ params }: ScreenProps) {
  return (
    <TeamSettingsLayout teamKey={params['key'] ?? ''}>
      {(details) => <Automations key={details.team.id} details={details} />}
    </TeamSettingsLayout>
  );
}

type Change = Omit<InputOf<typeof teamUpdateAutomations>, 'team'>;

const monthsLabel = (months: number) => (months === 1 ? '1 month' : `${months} months`);

function Automations({ details }: { readonly details: TeamDetails }) {
  const app = useApp();
  const { team, access } = details;
  const settings = useAutomations(team.id);
  const readOnly = !access.edit;
  const archiveId = useId();
  const closeOnId = useId();
  const closeAfterId = useId();
  const closeStatusId = useId();

  const save = async (change: Change) => {
    const store = app.store;
    if (store === null) return;
    // A rejected change rolls back and is a toast (the shell toasts a server refusal itself);
    // `toastIfFailed` covers a change the store didn't take.
    toastIfFailed(
      await submitMutation(store, teamUpdateAutomations, { team: team.key, ...change }),
    );
  };

  if (settings === null) return null;
  const closeOn = settings.autoCloseMonths !== null;
  const closeStatus = settings.autoCloseStatusId ?? settings.canceled[0]?.id ?? '';

  const monthOptions = AUTOMATION_MONTHS.map((months) => (
    <option key={months} value={months}>
      {monthsLabel(months)}
    </option>
  ));

  return (
    <>
      {readOnly && (
        <p className={styles.note}>
          Only members of {team.key} and Admins can change these settings.
        </p>
      )}

      <SettingsGroup title="Auto-archive">
        <SettingsRow
          id="setting-auto-archive"
          label="Auto-archive closed items after"
          hint="Automatically archive closed issues (completed, canceled, or duplicate) after the selected period. Changes apply within a day."
          controlId={archiveId}
        >
          <select
            id={archiveId}
            aria-describedby={settingsHintId(archiveId)}
            className={styles.select}
            value={settings.autoArchiveMonths}
            disabled={readOnly}
            onChange={(event) => {
              const months = AUTOMATION_MONTHS.find((m) => String(m) === event.target.value);
              if (months !== undefined) void save({ autoArchiveMonths: months });
            }}
          >
            {monthOptions}
          </select>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Auto-close issues">
        <SettingsRow
          id="setting-auto-close"
          controlId={closeOnId}
          label="Auto-close stale issues"
          hint="Close issues that have had no activity for a while."
        >
          <Switch
            id={closeOnId}
            aria-describedby={settingsHintId(closeOnId)}
            aria-label="Auto-close stale issues"
            checked={closeOn}
            disabled={readOnly || (!closeOn && settings.canceled.length === 0)}
            onCheckedChange={(on) =>
              void save({ autoCloseMonths: on ? DEFAULT_AUTO_CLOSE_MONTHS : null })
            }
          />
        </SettingsRow>
        {closeOn && settings.autoCloseMonths !== null && (
          <>
            <SettingsRow
              id="setting-auto-close-after"
              label="Close after being stale for"
              controlId={closeAfterId}
            >
              <select
                id={closeAfterId}
                className={styles.select}
                value={settings.autoCloseMonths}
                disabled={readOnly}
                onChange={(event) => {
                  const months = AUTOMATION_MONTHS.find((m) => String(m) === event.target.value);
                  if (months !== undefined) void save({ autoCloseMonths: months });
                }}
              >
                {monthOptions}
              </select>
            </SettingsRow>
            <SettingsRow
              id="setting-auto-close-status"
              label="When closing stale issues, set status to"
              controlId={closeStatusId}
            >
              <select
                id={closeStatusId}
                className={styles.select}
                value={closeStatus}
                disabled={readOnly}
                onChange={(event) => void save({ autoCloseStatus: event.target.value })}
              >
                {settings.canceled.map((status) => (
                  <option key={status.id} value={status.id}>
                    {status.name}
                  </option>
                ))}
              </select>
            </SettingsRow>
          </>
        )}
      </SettingsGroup>
      <SettingsGroup title="Sub-issues">
        {(
          [
            ['parentAutoComplete', 'Complete the parent when its sub-issues are done'],
            ['autoCloseParent', 'Cancel the parent when all its sub-issues are canceled'],
            ['autoCloseSubIssues', 'Close open sub-issues when their parent is closed'],
          ] as const
        ).map(([flag, label]) => (
          <SettingsRow key={flag} id={`setting-${flag}`} controlId={`${flag}-switch`} label={label}>
            <Switch
              id={`${flag}-switch`}
              aria-label={label}
              checked={settings[flag]}
              disabled={readOnly}
              onCheckedChange={(on) => void save({ [flag]: on })}
            />
          </SettingsRow>
        ))}
      </SettingsGroup>
      {!closeOn && settings.canceled.length === 0 && (
        <p className={styles.note}>
          Auto-close needs a Canceled status. Add one in Workflow first.
        </p>
      )}
    </>
  );
}
