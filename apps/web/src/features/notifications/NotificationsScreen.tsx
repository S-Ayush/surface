// Settings → Account → Notifications (SPEC-040 §7; PLAN-040 S8): for each kind of notification, a
// switch for the Inbox and one for the email digest, and the digest's own switch. Each change is
// `notification.updateSettings`, shown at once and synced like a preference. Without SMTP the email
// column is replaced by a line saying so (AC-13).
import type { NotificationCategory, NotificationSettingsPatch } from '@surface/domain';
import { SettingsGroup, SettingsRow, Spinner, Switch } from '@surface/ui';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import type { ScreenProps } from '../../app/screens.js';
import { saveNotificationSettings } from './save.js';
import styles from './Notifications.module.css';

const CATEGORIES: readonly {
  readonly category: NotificationCategory;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    category: 'assignments',
    label: 'Assignments',
    hint: 'An issue is assigned to you.',
  },
  { category: 'mentions', label: 'Mentions', hint: 'Someone mentions you.' },
  { category: 'comments', label: 'Comments', hint: 'New comments on issues you follow.' },
  {
    category: 'statusChanges',
    label: 'Status changes',
    hint: 'An issue you follow is closed or made urgent.',
  },
  {
    category: 'triage',
    label: 'Triage',
    hint: 'New issues to triage, and what happened to yours.',
  },
];

export function NotificationsScreen(_props: ScreenProps) {
  const app = useApp();
  const settings = useObserved(useCallback(() => app.notificationSettings(), [app]));
  if (settings === undefined) {
    return (
      <div className={styles.loading}>
        <Spinner />
      </div>
    );
  }
  const snapshot = app.auth.snapshot;
  const smtp = snapshot.status === 'ready' && snapshot.capabilities.smtp;
  const save = (patch: NotificationSettingsPatch) => {
    saveNotificationSettings(app.readyStore, patch);
  };

  return (
    <>
      <SettingsGroup title="Notify me about">
        <div className={styles.header} aria-hidden="true">
          <span className={styles.column}>Inbox</span>
          {smtp && <span className={styles.column}>Email</span>}
        </div>
        {CATEGORIES.map(({ category, label, hint }) => (
          <SettingsRow key={category} id={`setting-notify-${category}`} label={label} hint={hint}>
            <div className={styles.switches}>
              <span className={styles.column}>
                <Switch
                  aria-label={`${label} in the Inbox`}
                  checked={settings.inbox[category]}
                  onCheckedChange={(on) => {
                    save({ inbox: { [category]: on } });
                  }}
                />
              </span>
              {smtp && (
                <span className={styles.column}>
                  <Switch
                    aria-label={`${label} by email`}
                    checked={settings.email[category]}
                    // Nothing reaches the digest that the Inbox doesn't get.
                    disabled={!settings.email.enabled || !settings.inbox[category]}
                    onCheckedChange={(on) => {
                      save({ email: { [category]: on } });
                    }}
                  />
                </span>
              )}
            </div>
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title="Email">
        {smtp ? (
          <SettingsRow
            id="setting-email-digest"
            label="Email digest"
            hint="Emails what you haven’t read after an hour, or after 5 minutes if it’s urgent."
          >
            <Switch
              aria-label="Email digest"
              checked={settings.email.enabled}
              onCheckedChange={(on) => {
                save({ email: { enabled: on } });
              }}
            />
          </SettingsRow>
        ) : (
          <p className={styles.note}>Email isn’t set up on this server.</p>
        )}
      </SettingsGroup>
    </>
  );
}
