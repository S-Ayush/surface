// Settings → Workspace → System (SPEC-072 §7; PLAN-072 S4), Admins only: the version, database,
// email, backups and storage of this installation, each with a state in words.
import { Button, SettingsGroup, SettingsPanel, SettingsRow } from '@surface/ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import type { ScreenProps } from '../../app/screens.js';
import { formatSize } from '../attachments/model.js';
import { copyText } from '../members/reset-link.js';
import { TEST_EMAIL_REQUESTS } from './commands.js';
import {
  ago,
  backupFailed,
  backupIncomplete,
  backupState,
  backupStatus,
  copyDetails,
  databaseState,
  emailState,
  howToFix,
  INCOMPLETE_FIX,
  LEVELS,
  OFF_FIX,
  OFF_THE_MACHINE,
  OVERDUE_FIX,
  scheduleTimes,
  storageState,
  surfaceState,
  type Level,
} from './status.js';
import { systemStore } from './store.js';
import { useSystemApi, type SystemStatus } from './system-api.js';
import styles from './system.module.css';

/** The email worker takes a few seconds: the section is read again after this. */
export const EMAIL_REFRESH_MS = 5_000;

/** A dot with its word: the color never stands alone. */
function State({ level }: { level: Level }) {
  return (
    <span className={styles.state} data-level={level}>
      <span className={styles.dot} aria-hidden="true" />
      {LEVELS[level]}
    </span>
  );
}

function Section({
  title,
  level,
  children,
}: {
  title: string;
  level: Level;
  children: React.ReactNode;
}) {
  return (
    <SettingsGroup title={title} aria-label={title} actions={<State level={level} />}>
      {children}
    </SettingsGroup>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <SettingsRow label={label} {...(hint === undefined ? {} : { hint })}>
      <span className={styles.value}>{value}</span>
    </SettingsRow>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <SettingsPanel>
      <p className={styles.note}>{children}</p>
    </SettingsPanel>
  );
}

function SurfaceSection({ status }: { status: SystemStatus }) {
  const [copied, setCopied] = useState('');
  return (
    <Section title="Surface" level={surfaceState(status).level}>
      <Fact label="Version" value={status.version} />
      <Fact label="Commit" value={status.commit} />
      <Fact label="Database schema" value={status.schema ?? 'Unknown'} />
      <SettingsRow label="Details for a bug report" hint="Versions and states, no addresses.">
        <span role="status" className={styles.value}>
          {copied}
        </span>
        <Button
          onClick={() =>
            void copyText(copyDetails(status), navigator.clipboard).then((ok) =>
              setCopied(ok ? 'Copied' : 'Copy failed'),
            )
          }
        >
          Copy details
        </Button>
      </SettingsRow>
    </Section>
  );
}

function DatabaseSection({ database }: { database: SystemStatus['database'] }) {
  const state = databaseState(database);
  return (
    <Section title="Database" level={state.level}>
      {database === null ? (
        <Note>{state.summary}</Note>
      ) : (
        <>
          <Fact label="PostgreSQL" value={database.version} />
          <Fact label="Size" value={formatSize(database.bytes)} />
        </>
      )}
    </Section>
  );
}

function EmailSection({
  email,
  now,
  onSent,
}: {
  email: SystemStatus['email'];
  now: number;
  onSent: () => void;
}) {
  const api = useSystemApi();
  const app = useApp();
  const address = useObserved(useCallback(() => app.myEmail(), [app]));
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const state = emailState(email);

  const send = useCallback(async () => {
    setSending(true);
    setMessage(null);
    const answer = await api.sendTestEmail();
    setSending(false);
    setMessage(
      answer.ok
        ? { text: `Test email queued for ${address ?? 'you'}`, failed: false }
        : { text: answer.message, failed: true },
    );
    if (answer.ok) onSent();
  }, [api, address, onSent]);

  // "Send test email" from the command menu, on this page or on the way to it.
  useEffect(() => {
    const run = () => void send();
    // After the effect: sending sets state at once.
    if (TEST_EMAIL_REQUESTS.take()) queueMicrotask(run);
    return TEST_EMAIL_REQUESTS.listen(run);
  }, [send]);

  return (
    <Section title="Email" level={state.level}>
      {email === null || !email.configured ? (
        <Note>{state.summary}</Note>
      ) : (
        <>
          <Fact
            label="Server"
            value={email.host === null ? 'Unknown' : `${email.host}:${String(email.port)}`}
          />
          <Fact label="From" value={email.from ?? 'Unknown'} />
          <Fact
            label="Last sent"
            value={email.lastSuccessAt === null ? 'Never' : ago(email.lastSuccessAt, now)}
          />
          {email.lastFailureAt !== null && (
            <Fact
              label="Last failure"
              value={ago(email.lastFailureAt, now)}
              hint={`Error ${email.lastErrorCode ?? 'UNKNOWN'}. Check the server log for "email".`}
            />
          )}
        </>
      )}
      <SettingsRow label="Test email" hint="Sent to your own address.">
        <Button
          disabled={sending || email === null || !email.configured}
          onClick={() => void send()}
        >
          Send test email
        </Button>
      </SettingsRow>
      {message !== null && (
        <SettingsPanel>
          <p
            role={message.failed ? 'alert' : 'status'}
            className={message.failed ? styles.error : styles.note}
          >
            {message.text}
          </p>
        </SettingsPanel>
      )}
    </Section>
  );
}

function BackupsSection({ backup, now }: { backup: SystemStatus['backup']; now: number }) {
  const state = backupStatus(backup);
  if (backup === null) {
    return (
      <Section title="Backups" level={state.level}>
        <Note>{state.summary}</Note>
      </Section>
    );
  }
  const { lastSuccess, lastFailure } = backup;
  return (
    <Section title="Backups" level={state.level}>
      <SettingsPanel>
        <p className={styles.summary}>{state.summary}</p>
        {backup.running && backupState(backup) !== 'running' && (
          <p className={styles.note}>A backup is running.</p>
        )}
        {backupFailed(backup) && lastFailure !== null && (
          <p className={styles.error}>
            Failed {ago(lastFailure.at, now)}. {howToFix(lastFailure.errorCode)}
          </p>
        )}
        {backup.overdue && (
          <p className={styles.error}>
            {backupFailed(backup) ? 'Overdue. ' : ''}
            {OVERDUE_FIX}
          </p>
        )}
        {backupIncomplete(backup) && <p className={styles.error}>{INCOMPLETE_FIX}</p>}
        {backup.schedule === null && <p className={styles.note}>{OFF_FIX}</p>}
      </SettingsPanel>
      <Fact
        label="Last backup"
        value={
          lastSuccess === null
            ? 'Never'
            : [
                ago(lastSuccess.at, now),
                ...(lastSuccess.bytes === null ? [] : [formatSize(lastSuccess.bytes)]),
              ].join(' · ')
        }
        {...(lastSuccess?.fileName ? { hint: lastSuccess.fileName } : {})}
      />
      <Fact
        label="Schedule"
        value={backup.schedule === null ? 'Off' : scheduleTimes(backup.schedule, now)}
      />
      <Fact label="Kept" value={`The newest ${String(backup.retention)} automatic backups`} />
      <Note>{OFF_THE_MACHINE}</Note>
    </Section>
  );
}

function StorageSection({ storage }: { storage: SystemStatus['storage'] }) {
  const state = storageState(storage);
  return (
    <Section title="Storage" level={state.level}>
      {storage === null ? (
        <Note>{state.summary}</Note>
      ) : (
        <>
          <Fact
            label="Uploads"
            value={formatSize(storage.uploadsBytes)}
            hint={`${String(storage.uploadsCount)} ${storage.uploadsCount === 1 ? 'file' : 'files'}`}
          />
          <Fact label="Backups" value={formatSize(storage.backupsBytes)} />
          <Fact label="Free space" value={formatSize(storage.freeBytes)} />
        </>
      )}
    </Section>
  );
}

export function SystemScreen(_props: ScreenProps) {
  const store = systemStore(useSystemApi());
  const {
    status,
    error,
    readAt: now,
  } = useSyncExternalStore(store.subscribe, store.view, store.view);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    void store.load();
  }, [store]);
  useEffect(() => {
    if (refresh === 0) return;
    const timer = setTimeout(() => void store.load(), EMAIL_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [store, refresh]);
  const onSent = useCallback(() => setRefresh((n) => n + 1), []);

  return (
    <>
      {error !== null && (
        <SettingsPanel>
          <p role="alert" className={styles.error}>
            {error}
          </p>
          <div>
            <Button onClick={() => void store.load()}>Try again</Button>
          </div>
        </SettingsPanel>
      )}
      {status === null ? (
        error === null && <p className={styles.note}>Loading…</p>
      ) : (
        <>
          <SurfaceSection status={status} />
          <DatabaseSection database={status.database} />
          <EmailSection email={status.email} now={now} onSent={onSent} />
          <BackupsSection backup={status.backup} now={now} />
          <StorageSection storage={status.storage} />
        </>
      )}
    </>
  );
}
