// Settings → Account → Security (SPEC-001 §3.5, §7; PLAN-001 S6): change your password, and the
// sessions signed in to your account, with Revoke and Revoke all others. Neither is in the
// replica: both ask the server (files/api.ts), and the flows live outside React to test.
import {
  Badge,
  Button,
  Checkbox,
  Input,
  SettingsGroup,
  SettingsPanel,
  SettingsRow,
  Spinner,
} from '@surface/ui';
import { Team } from '@surface/domain/model';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import type { ScreenProps } from '../../app/screens.js';
import { SESSIONS_PAGE, useSettingsApi } from '../files/api.js';
import { ApiKeyDialog } from './ApiKeyDialog.js';
import { KeyList, MemberKeysOffNote } from './ApiKeysSection.js';
import { useApiKeysApi, type ApiKey } from './api-keys-api.js';
import { KeysFlow, keyDialogState, keysLoading, type KeysView } from './api-keys.js';
import { deviceName, lastActiveText } from './device.js';
import {
  changedText,
  changePassword,
  PASSWORD_EDITING,
  REVOKE_KEYS_LABEL,
  type PasswordView,
} from './password.js';
import { API_KEY_REQUESTS } from './requests.js';
import styles from './security.module.css';
import { SESSIONS_LOADING, SessionsFlow, type SessionsView } from './sessions.js';

export function SecurityScreen(_props: ScreenProps) {
  const api = useSettingsApi();
  const [view, setView] = useState<SessionsView>(SESSIONS_LOADING);
  const flow = useMemo(() => new SessionsFlow(api, setView), [api]);
  useEffect(() => {
    void flow.load();
  }, [flow]);

  // A password change can revoke keys, so the keys list reloads with the sessions list.
  const [changes, setChanges] = useState(0);
  return (
    <>
      <PasswordSection
        onChanged={() => {
          void flow.load();
          setChanges((count) => count + 1);
        }}
      />
      <SessionsSection view={view} flow={flow} />
      <ApiKeysSection reloadOn={changes} />
    </>
  );
}

/** The online flag, live; a server render assumes online. */
function useOnline(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** Team id → team key, for the teams this person can see. */
export function useTeamKeys(): ReadonlyMap<string, string> {
  const app = useApp();
  const pairs = useObserved(
    useCallback(() => {
      const store = app.store;
      return store === null || store.status !== 'ready'
        ? []
        : store.pool.all(Team).map((team): [string, string] => [team.id, team.key]);
    }, [app]),
  );
  return useMemo(() => new Map(pairs), [pairs]);
}

function ApiKeysSection({ reloadOn }: { readonly reloadOn: number }) {
  const app = useApp();
  const api = useApiKeysApi();
  const isAdmin = useObserved(useCallback(() => app.isAdmin() === true, [app]));
  const online = useOnline();
  const teamKeys = useTeamKeys();
  const [view, setView] = useState<KeysView<ApiKey>>(() => keysLoading<ApiKey>());
  const flow = useMemo(
    () =>
      new KeysFlow<ApiKey>(
        {
          load: () => api.list(),
          revoke: (keyId) => api.revoke(keyId),
          settings: () => api.settings(),
        },
        setView,
      ),
    [api],
  );
  useEffect(() => {
    if (online) void flow.load();
  }, [flow, online, reloadOn]);
  // "Create API key…" in the command menu: taken when this page opens, or heard while it is open.
  const [dialogOpen, setDialogOpen] = useState(() => API_KEY_REQUESTS.take());
  useEffect(() => API_KEY_REQUESTS.listen(() => setDialogOpen(true)), []);

  // The setting never applies to Admins (SPEC-060 Q2), and a Member's existing keys stay listed.
  const canCreate = isAdmin || view.memberKeysEnabled !== false;
  // The setting loads with the list. A "Create API key…" asked for before it is known waits for
  // it, and is dropped, not shown later, when Members can't create keys or Surface is offline.
  const settled = isAdmin || !view.loading;
  const dialog = keyDialogState({
    requested: dialogOpen,
    settled,
    canCreate,
    online,
  });
  if (dialog.drop) setDialogOpen(false);
  return (
    <>
      <KeyList
        view={view}
        flow={flow}
        teamKeys={teamKeys}
        online={online}
        title="API keys"
        description={
          <p>Keys let scripts and AI clients use Surface as you. Treat them like passwords.</p>
        }
        actions={
          canCreate ? (
            <Button
              variant="ghost"
              icon={<Plus />}
              disabled={!online}
              onClick={() => setDialogOpen(true)}
            >
              New API key
            </Button>
          ) : (
            <MemberKeysOffNote />
          )
        }
      />
      <ApiKeyDialog
        open={dialog.open}
        onOpenChange={setDialogOpen}
        onCreated={() => void flow.load()}
      />
    </>
  );
}

function PasswordSection({ onChanged }: { readonly onChanged: () => void }) {
  const api = useSettingsApi();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [revokeKeys, setRevokeKeys] = useState(false);
  const [view, setView] = useState<PasswordView>(PASSWORD_EDITING);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (view.phase === 'editing' && view.busy) return;
    setView({ phase: 'editing', busy: true });
    const result = await changePassword(api, {
      current,
      next,
      again,
      revokeApiKeys: revokeKeys,
    });
    setView(result);
    if (result.phase === 'changed') {
      setCurrent('');
      setNext('');
      setAgain('');
      setRevokeKeys(false);
      onChanged();
    }
  };

  const problem = view.phase === 'editing' ? view.problem : undefined;
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    if (view.phase === 'changed' || problem !== undefined) setView(PASSWORD_EDITING);
  };

  return (
    <SettingsGroup title="Change password">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <SettingsPanel>
          {view.phase === 'changed' && (
            <p role="status" className={styles.success}>
              {changedText(view.endedSessions, view.keysRevoked === true)}
            </p>
          )}
          {problem !== undefined && problem.field === null && (
            <p role="alert" className={styles.formError}>
              {problem.message}
            </p>
          )}
          <Input
            label="Current password"
            type="password"
            autoComplete="current-password"
            value={current}
            error={problem?.field === 'currentPassword' ? problem.message : undefined}
            onChange={(event) => edit(setCurrent)(event.target.value)}
          />
          <Input
            label="New password"
            type="password"
            autoComplete="new-password"
            value={next}
            hint="At least 10 characters. Your other sessions are logged out."
            error={problem?.field === 'newPassword' ? problem.message : undefined}
            onChange={(event) => edit(setNext)(event.target.value)}
          />
          <Input
            label="New password again"
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={(event) => edit(setAgain)(event.target.value)}
          />
          <Checkbox
            label={REVOKE_KEYS_LABEL}
            checked={revokeKeys}
            onCheckedChange={(checked) => setRevokeKeys(checked === true)}
          />
          <div className={styles.actions}>
            <Button type="submit" loading={view.phase === 'editing' && view.busy}>
              Change password
            </Button>
          </div>
        </SettingsPanel>
      </form>
    </SettingsGroup>
  );
}

export function SessionsSection({
  view,
  flow,
  now = new Date(),
}: {
  readonly view: SessionsView;
  readonly flow: Pick<SessionsFlow, 'revoke' | 'revokeOthers'>;
  readonly now?: Date;
}) {
  const others = view.sessions.filter((session) => !session.current).length;
  const loading = view.loading && view.sessions.length === 0;
  return (
    <div className={styles.stack}>
      <SettingsGroup
        title="Sessions"
        description={
          <>
            <p>
              Browsers signed in to your account. Revoke one you don’t recognise; it is logged out
              at once.
            </p>
            {view.error !== null && (
              <p role="alert" className={styles.formError}>
                {view.error}
              </p>
            )}
          </>
        }
        list={!loading}
        listLabel="Sessions"
        actions={
          others > 0 ? (
            <Button
              variant="ghost"
              loading={view.revoking === 'others'}
              disabled={view.revoking !== null && view.revoking !== 'others'}
              onClick={() => void flow.revokeOthers()}
            >
              Revoke all others
            </Button>
          ) : undefined
        }
      >
        {loading ? (
          <SettingsPanel>
            <Spinner />
          </SettingsPanel>
        ) : (
          view.sessions.map((session) => {
            const device = deviceName(session.userAgent);
            const meta = [session.ip ?? 'Unknown address', lastActiveText(session.lastUsedAt, now)];
            return (
              <SettingsRow
                as="li"
                key={session.id}
                id={`setting-session-${session.id}`}
                label={
                  <span className={styles.rowTitle}>
                    {device}
                    {session.current && <Badge variant="accent">This device</Badge>}
                  </span>
                }
                hint={meta.join(' · ')}
              >
                {!session.current && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Revoke the session on ${device}`}
                    loading={view.revoking === session.id}
                    disabled={view.revoking !== null && view.revoking !== session.id}
                    onClick={() => void flow.revoke(session.id)}
                  >
                    Revoke
                  </Button>
                )}
              </SettingsRow>
            );
          })
        )}
      </SettingsGroup>
      {view.more && <p className={styles.note}>Showing the {SESSIONS_PAGE} most recent.</p>}
    </div>
  );
}
